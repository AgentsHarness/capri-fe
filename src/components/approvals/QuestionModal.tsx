import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, Circle, CircleDot, Diamond, Timer, X } from 'lucide-react'
import { useChatStore } from '../../store/chat'
import { questionCard, sameInteraction } from '../../api/interaction'
import type { AskQuestion, PendingReq } from '../../api/types'
import { Markdown } from '../ui/Markdown'
import { hasOpenLightbox } from '../../lib/lightboxState'
import { Spinner } from '../ui/Spinner'
import {
  ensureToolsetSettings,
  onToolsetSettingsChange,
  refreshToolsetSettings,
  toolsetSettings,
} from '../../store/settings'

/**
 * Questions, choices, approvals and text input use the same card above the composer input
 * (portaled into Composer's anchor), one question per step:
 *
 *   Tab / Shift+Tab   next / previous question (clamped)
 *   j/k or ↑/↓        move the option cursor
 *   1-9               jump to that option (single: select + next question;
 *                     multi: toggle)
 *   Enter             select the focused option (single: select + next
 *                     question, submit on the last; multi: toggle) — no-op
 *                     while typing in the freeform input
 *   Space             toggle (multi-select only)
 *   Esc               freeform input state → back to option navigation;
 *                     a second Esc closes (dismissXai → cancelled)
 *
 * Answer wire shapes (AskUserQuestionExtResponse):
 *   accepted          { outcome:"accepted", answers:{qText:[labels]},
 *                       annotations?:{qText:{preview?,notes?}} }
 *   chat_about_this   { outcome:"chat_about_this", partial_answers:{qText:label} }  (plan mode)
 *   skip_interview    { outcome:"skip_interview", partial_answers:{qText:label} }   (plan mode)
 *   cancelled         { outcome:"cancelled" }
 *
 * Timeout presentation (live countdown):
 * - Typed requests use the Host deadline (Unix ms). An absent deadline
 *   disables the timer. The Host owns timeout delivery.
 * - Legacy requests without a wire deadline derive their deadline from
 *   `[toolset.ask_user_question]` (defaults enabled / 1800s — the agent's
 *   own RESPONSE_TIMEOUT default): the request's arrival anchor +
 *   timeout_secs, ticking once per second. The cache is cold on the first
 *   render (and can go stale after a hand edit of config.toml), so every new
 *   request re-reads the section and the deadline re-resolves when it lands.
 * - The anchor is keyed per ask tool call (sessionStorage-backed): a
 *   reconnect replays the same pending request into `xaiRequests`, and a
 *   fresh arrival there would silently re-arm the full budget the agent has
 *   already partly spent. Same zero behavior: label switches to 「已超时」 and
 *   the agent's own timeout closes the request.
 */
const ANCHOR_ID = 'capri-xai-question-anchor'

/** Agent-side default budget: ask_user_question RESPONSE_TIMEOUT (30 min). */
const DEFAULT_ASK_TIMEOUT_SECS = 1800

/**
 * Arrival anchors: anchor key → first-seen unix ms. sessionStorage keeps them
 * across a reload in the same tab; the in-process Map is the hot path (and
 * the only source when storage is unavailable). Anchors older than the TTL
 * are dropped on every write.
 */
const ARRIVALS_KEY = 'capri-ask-question-arrivals'
const ARRIVALS_TTL_MS = 24 * 60 * 60 * 1000
const arrivals = new Map<string, number>()
let arrivalsHydrated = false

/**
 * Anchor key for a request: the wire `toolCallId` (unique per ask tool call)
 * when the host/agent ships one, else the host's request id. The host
 * restarts its `acp_cr_N` counter with the process, so requestId alone can be
 * re-used by a later question and would drag along a stale anchor.
 */
function arrivalKey(req: PendingReq): string {
  const tc = req.params?.toolCallId
  return typeof tc === 'string' && tc ? `tc:${tc}` : `id:${req.requestId}`
}

function hydrateArrivals(): void {
  if (arrivalsHydrated) return
  arrivalsHydrated = true
  try {
    const raw = window.sessionStorage.getItem(ARRIVALS_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (parsed && typeof parsed === 'object') {
      for (const [id, t] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof t === 'number' && Number.isFinite(t)) arrivals.set(id, t)
      }
    }
  } catch {
    // 读不到就当没有锚点：本标签页内重新计时。
  }
}

/** First-seen time of a request — recorded once, then stable. */
function arrivalOf(key: string): number {
  hydrateArrivals()
  const hit = arrivals.get(key)
  if (hit != null) return hit
  const now = Date.now()
  arrivals.set(key, now)
  for (const [id, t] of arrivals) {
    if (now - t > ARRIVALS_TTL_MS) arrivals.delete(id)
  }
  try {
    window.sessionStorage.setItem(ARRIVALS_KEY, JSON.stringify(Object.fromEntries(arrivals)))
  } catch {
    // 写失败只影响刷新后的锚点，进程内 Map 仍然有效。
  }
  return now
}

/**
 * Resolve the card's deadline. Priority:
 *  1. wire `deadlineAt` (unix ms). Past values are
 *     kept (not treated as absent) so a card that opened near the wire
 *     deadline still shows 「已超时」 instead of silently switching to the
 *     config-derived budget.
 *  2. Config budget: timing origin + [toolset.ask_user_question]
 *     timeout_secs × 1000 (default enabled / 1800s — the agent's own
 *     RESPONSE_TIMEOUT). timeout_enabled=false → no deadline (never
 *     expires, no countdown rendered).
 *     - Timing origin: host-authoritative `req.receivedAt` (unix ms stamped
 *       when the host took the request off the agent pipe, shared across all
 *       tabs and devices via broadcast and snapshot). Falls back to tab-local
 *       `arrivalOf(arrivalKey(req))` when running against an older host.
 */
function resolveDeadlineMs(req: PendingReq | undefined): number | undefined {
  if (req?.interactionKind) return req.deadlineAt || undefined
  const v = req?.params?.deadlineAt
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (!req) return undefined
  const aq = toolsetSettings()?.ask_user_question
  if (aq?.timeout_enabled === false) return undefined
  const secs = aq?.timeout_secs
  const secsOk = typeof secs === 'number' && Number.isInteger(secs) && secs > 0
  const budgetMs = (secsOk ? secs : DEFAULT_ASK_TIMEOUT_SECS) * 1000
  const origin =
    typeof req.receivedAt === 'number' && Number.isFinite(req.receivedAt) && req.receivedAt > 0
      ? req.receivedAt
      : arrivalOf(arrivalKey(req))
  return origin + budgetMs
}

/** Remaining-time label: h:mm:ss ≥ 1h, else mm:ss. */
function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = String(m).padStart(h > 0 ? 2 : 1, '0')
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

export function QuestionModal() {
  const xaiRequests = useChatStore((s) => s.xaiRequests)
  const respondXai = useChatStore((s) => s.respondXai)
  const dismissXai = useChatStore((s) => s.dismissXai)

  const req = xaiRequests.find(questionCard)
  const questions = (req?.params?.questions as AskQuestion[] | undefined) ?? []
  const planMode = (req?.params?.mode as string | undefined) === 'plan'
  const interaction = req?.interactionKind ?? req?.params?.interactionKind
  const allowInput = interaction !== 'permission' && req?.params?.allowInput !== false
  const multiline = interaction === 'editor' || interaction === 'input' && req?.params?.multiline === true
  const textInput = multiline || interaction === 'input'
  const prefill = multiline && typeof req?.params?.prefill === 'string' ? req.params.prefill : ''

  // Per-question selection: question idx -> set of option idxs (multi) / single idx.
  const [selected, setSelected] = useState<Record<number, Set<number>>>({})
  // Free-form "Other" input per question.
  const [freeform, setFreeform] = useState<Record<number, string>>({})
  // One question per step (TUI active_tab).
  const [activeTab, setActiveTab] = useState(0)
  // Focused option index per question (TUI per_question_cursor).
  const [cursor, setCursor] = useState<Record<number, number>>({})
  // Whether the freeform input owns the keyboard (TUI QuestionFocus::InputMode).
  const [inputActive, setInputActive] = useState(false)
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null)
  /**
   * 已发出、等 host 回执的出口（`submit` / `discuss` / `skip` / `cancel`）。
   *
   * 应答是同步往返：点下去到 200 之前界面没有任何变化，用户会再点一次，
   * 第二个请求撞上「已过期」，把一次成功变成红色失败。这里同时给按钮
   * 转圈并锁住所有出口；失败后 store 保留卡片并 toast，清掉后即可重试。
   */
  const [submitting, setSubmitting] = useState<string | null>(null)
  /**
   * 同一把锁的同步副本：键盘处理器注册在 window 上，effect 依赖不含
   * submitting，闭包会一直读到初始的 null。拦截必须走 ref。
   */
  const submittingRef = useRef(false)

  // Toolset config for the countdown ([toolset.ask_user_question] —
  // host-safe subset). ensure = 冷缓存时补一次 GET；refresh = 每条新提问都
  // 重读真值（config.toml 可能在页面加载后被手改）。两者都是 fire-and-forget，
  // 拉取失败时保持现状，deadline 回落到 agent 默认预算（enabled / 1800s）。
  const requestId = req?.requestId
  useEffect(() => {
    if (!requestId || interaction) return
    void ensureToolsetSettings()
    void refreshToolsetSettings()
  }, [requestId, interaction])

  // Deadline, per request: the wire `deadlineAt` when present, else the
  // arrival anchor + configured timeout_secs (agent default 1800s).
  // timeout_enabled=false → no deadline at all (never expires).
  const [deadlineMs, setDeadlineMs] = useState<number | undefined>(() =>
    resolveDeadlineMs(req),
  )
  useEffect(() => {
    setDeadlineMs(resolveDeadlineMs(req))
    // 新请求行（requestId 变化）→ 重新评估 deadline；同请求 params 更新
    // 只在 wire deadline 变化时生效（锚点稳定，结果不随重渲染漂移）。
  }, [req])
  // 配置迟到（冷缓存）或刷新回来 → 用同一锚点重算：只会把倒计时收敛到真值，
  // 不会重新计时（锚点按 toolCallId/requestId 固定）。
  useEffect(() => onToolsetSettingsChange(() => setDeadlineMs(resolveDeadlineMs(req))), [req])

  // Live remaining time (ticks once per second while a deadline exists).
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (deadlineMs == null) return
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [deadlineMs])

  // Portaled anchor: the App-level mount stays put, the card DOM lands in
  // the Composer's anchor so it reads as an inline card above the input.
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  useEffect(() => {
    setAnchor(document.getElementById(ANCHOR_ID))
  }, [])

  // Reset local state when a new request arrives.
  useEffect(() => {
    setSelected({})
    setFreeform(prefill ? { 0: prefill } : {})
    setActiveTab(0)
    setCursor({})
    setInputActive(false)
    setSubmitting(null)
    submittingRef.current = false
  }, [req?.requestId, req?.receivedAt, req?.sessionId, prefill])

  /** Toggle (multi) / set (single) an option — pure, stable. */
  const toggleOption = useCallback((qi: number, oi: number, multi?: boolean) => {
    setSelected((prev) => {
      const cur = prev[qi] ?? new Set<number>()
      const next = new Set(cur)
      if (multi) {
        if (next.has(oi)) next.delete(oi)
        else next.add(oi)
      } else {
        next.clear()
        next.add(oi)
      }
      return { ...prev, [qi]: next }
    })
  }, [])

  /** Clamp a tab step (no wrap, TUI next/prev_question). */
  const clampTab = (t: number) => Math.min(Math.max(0, t), Math.max(0, questions.length - 1))

  /** Labels chosen per question (free-form becomes "Other" + notes). */
  const buildAnswers = (sel: Record<number, Set<number>> = selected) => {
    const answers: Record<string, string[]> = Object.create(null)
    const annotations: Record<string, { preview?: string; notes?: string }> = Object.create(null)
    questions.forEach((q, qi) => {
      const set = sel[qi] ?? new Set<number>()
      const labels = [...set].map((oi) => q.options[oi]?.label).filter(Boolean)
      const notes = textInput ? freeform[qi] ?? '' : (freeform[qi] ?? '').trim()
      if (textInput || notes && (q.multiSelect || !labels.length)) {
        labels.push('Other')
        annotations[q.question] = { notes }
      }
      if (labels.length === 0) return
      answers[q.question] = labels
      // Single-select preview annotation (TUI: verbatim Option.preview).
      if (!q.multiSelect && set.size === 1) {
        const oi = [...set][0]
        const preview = q.options[oi]?.preview
        if (preview) annotations[q.question] = { ...annotations[q.question], preview }
      }
    })
    return { answers, annotations }
  }

  /**
   * `nextSelected` carries the choice made in this very key event: React
   * state updates land on the next render, so buildAnswers() would otherwise
   * read the pre-keystroke selection (the last question then submits the
   * previous pick — or nothing at all).
   */
  const submitAccepted = (nextSelected?: Record<number, Set<number>>) => {
    const choices = nextSelected ?? selected
    const { answers, annotations } = buildAnswers(choices)
    if (!questions.length || Object.keys(answers).length !== questions.length) {
      setActiveTab(Math.max(0, questions.findIndex(q => !answers[q.question])))
      return
    }
    const pick = choices[0]?.values().next().value
    const optionId = interaction && questions.length === 1 && pick != null ? questions[0]?.options[pick]?.id : undefined
    void submit('submit', {
      outcome: 'accepted',
      answers,
      ...(optionId ? { optionId } : {}),
      ...(Object.keys(annotations).length ? { annotations } : {}),
    })
  }

  /**
   * 发出一个应答出口并进入等待态。成功时 store 清掉请求、卡片消失；
   * 失败时 store 保留卡片并 toast，这里必须清掉等待态让用户能重试。
   */
  const submit = async (key: string, result: Record<string, unknown>) => {
    if (submittingRef.current || !req || (deadlineMs ?? Infinity) <= Date.now()) return
    if (!sameInteraction(useChatStore.getState().xaiRequests.find(questionCard), req)) return
    submittingRef.current = true
    setSubmitting(key)
    try {
      await respondXai(req.requestId, result)
    } catch {
      // store 正常路径不 reject（失败时自己 toast 并保留卡片）；这里兜住
      // 传输层的意外抛出，别让它变成未处理 rejection。
    } finally {
      submittingRef.current = false
      setSubmitting(null)
    }
  }

  /** Escape / 关闭按钮：同样是往返请求，走同一把锁。 */
  const cancel = async () => {
    if (submittingRef.current || !req || (deadlineMs ?? Infinity) <= Date.now()) return
    if (!sameInteraction(useChatStore.getState().xaiRequests.find(questionCard), req)) return
    submittingRef.current = true
    setSubmitting('cancel')
    try {
      await dismissXai(req.requestId)
    } catch {
      // 同上：失败由 store 呈现，这里只负责收锁。
    } finally {
      submittingRef.current = false
      setSubmitting(null)
    }
  }

  /** Plan-mode paths: partial answers keyed by question text (label only). */
  const partialAnswers = () => {
    const out: Record<string, string> = {}
    questions.forEach((q, qi) => {
      const set = selected[qi] ?? new Set<number>()
      const labels = [...set].map((oi) => q.options[oi]?.label).filter(Boolean)
      const notes = (freeform[qi] ?? '').trim()
      const pick = labels[0] ?? (notes ? 'Other' : undefined)
      if (pick) out[q.question] = pick
    })
    return out
  }

  // Keyboard ownership while a question is open (window capture, same
  // pattern as the permission strip). Navigation keys apply when focus is
  // NOT in a text field; the freeform input owns its keys while focused.
  useEffect(() => {
    if (!req) return
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.metaKey || e.altKey) return
      const t = e.target as HTMLElement | null
      const typing =
        !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)

      // Esc ladder: freeform input state → option navigation → close.
      if (e.key === 'Escape') {
        if (hasOpenLightbox()) return
        e.preventDefault()
        e.stopImmediatePropagation()
        if (inputActive) {
          inputRef.current?.blur()
          setInputActive(false)
        } else {
          void cancel()
        }
        return
      }

      // Freeform input owns its keys while focused; Tab moves to the next
      // question and leaves the input (Enter stays a no-op there).
      if (inputActive) {
        if (e.key === 'Tab') {
          e.preventDefault()
          e.stopImmediatePropagation()
          setInputActive(false)
          setActiveTab((t2) => clampTab(t2 + (e.shiftKey ? -1 : 1)))
        }
        return
      }

      // Composer draft / other text fields: only Esc is claimed.
      if (typing) return

      const qi = activeTab
      const q = questions[qi]
      const max = q ? Math.max(0, q.options.length - 1) : 0
      const cur = Math.min(cursor[qi] ?? 0, max)
      let handled = true
      switch (e.key) {
        case 'ArrowDown':
          setCursor((prev) => ({ ...prev, [qi]: Math.min(max, cur + 1) }))
          break
        case 'ArrowUp':
          setCursor((prev) => ({ ...prev, [qi]: Math.max(0, cur - 1) }))
          break
        case 'Tab':
          setActiveTab((t2) => clampTab(t2 + (e.shiftKey ? -1 : 1)))
          break
        case 'Enter':
          if (q && cur < q.options.length) {
            if (q.multiSelect) {
              toggleOption(qi, cur, true)
            } else {
              // Single: select + advance; the last question submits.
              const nextSelected = { ...selected, [qi]: new Set([cur]) }
              setSelected(nextSelected)
              if (qi < questions.length - 1) {
                setActiveTab(qi + 1)
              } else {
                submitAccepted(nextSelected)
              }
            }
          }
          break
        case ' ':
          // Space toggles in multi-select only; swallowed otherwise so the
          // native button activation never fires.
          if (q?.multiSelect && cur < q.options.length) toggleOption(qi, cur, true)
          break
        default:
          handled = false
      }
      if (handled) {
        e.preventDefault()
        e.stopImmediatePropagation()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [req, dismissXai, inputActive, activeTab, cursor, selected, freeform, deadlineMs])

  if (!req) return null
  // Fallback lookup: if the anchor effect hasn't run yet (theoretical
  // first-render race), read the DOM directly so the card still shows.
  const anchorEl =
    anchor ?? (typeof document !== 'undefined' ? document.getElementById(ANCHOR_ID) : null)
  if (!anchorEl) return null

  const q = questions[activeTab]
  const max = q ? Math.max(0, q.options.length - 1) : 0
  const cur = Math.min(cursor[activeTab] ?? 0, max)
  const multi = !!q?.multiSelect
  const isLast = activeTab >= questions.length - 1
  const hasAnyPreview = !!q?.options.some((o) => !!o.preview?.trim())
  const focusedOpt = q?.options[cur]
  const previewText = focusedOpt?.preview?.trim() ? focusedOpt.preview : undefined

  // 超时呈现：resolveDeadlineMs 解析出的 deadline 实时倒数；到点不自动
  // 应答，等待 agent 侧超时收尾（FE 从不代答）。
  const remainingMs = deadlineMs != null ? deadlineMs - now : undefined
  const expired = remainingMs !== undefined && remainingMs <= 0
  const timeoutLine =
    deadlineMs != null
      ? expired
        ? '提问已超时，等待 agent 收尾…'
        : `提问倒计时 ${formatRemaining(remainingMs as number)}`
      : undefined

  return createPortal(
    <div
      className="gn-card-rise mx-auto mb-2 w-full max-w-[640px] overflow-hidden rounded-lg border border-gn-magenta/50 bg-gn-bg-base shadow-xl"
      role="dialog"
      aria-label="ask user question"
    >
      <header className="flex min-h-[38px] items-center gap-2 border-b border-gn-prompt-border/70 bg-gn-bg-dark/60 px-3.5 py-1.5">
        <Diamond size={12} strokeWidth={2.5} className="shrink-0 text-gn-magenta" aria-hidden />
        <span className="text-[13px] font-bold text-gn-fg">{interaction === 'permission' ? '操作审批' : planMode ? '设计问题' : '提问'}</span>
        {multi ? (
          <span className="rounded border border-gn-magenta/30 bg-gn-magenta/10 px-1.5 py-0.5 text-[10.5px] font-medium text-gn-magenta">
            可多选
          </span>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {timeoutLine ? (
            <span
              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[11px] ${
                expired
                  ? 'border-gn-red/40 bg-gn-red/10 text-gn-red font-medium'
                  : 'border-gn-prompt-border/60 bg-gn-bg-code text-gn-muted tabular-nums'
              }`}
              role="status"
            >
              <Timer size={11} strokeWidth={2.5} className="shrink-0" aria-hidden />
              <span>{timeoutLine}</span>
            </span>
          ) : null}
          {questions.length > 0 ? (
            <span className="font-mono text-[11px] text-gn-muted">
              第 {activeTab + 1}/{questions.length} 题
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => void cancel()}
            disabled={submitting !== null}
            className="rounded p-1 text-gn-muted transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="关闭"
            title="关闭 (Esc)"
          >
            {submitting === 'cancel' ? <Spinner /> : <X size={14} aria-hidden />}
          </button>
        </div>
      </header>

      <div className="bg-gn-bg-base p-3.5">
        {q ? (
          <fieldset>
            <legend className="mb-2.5 text-[13.5px] font-semibold leading-snug text-gn-fg">
              {q.question}
            </legend>
            {/* 选项区（含自由输入行）内部滚动；当存在预览时限制高度以容纳预览窗 */}
            <div
              className={`gn-no-scrollbar flex flex-col gap-1.5 overflow-y-auto ${
                hasAnyPreview ? 'max-h-[36vh]' : 'max-h-[48vh]'
              }`}
            >
              {q.options.map((opt, oi) => {
                const set = selected[activeTab] ?? new Set<number>()
                const active = set.has(oi)
                const focused = cur === oi
                return (
                  <button
                    key={oi}
                    type="button"
                    onMouseEnter={() => setCursor((prev) => ({ ...prev, [activeTab]: oi }))}
                    onClick={() => {
                      setCursor((prev) => ({ ...prev, [activeTab]: oi }))
                      toggleOption(activeTab, oi, multi)
                    }}
                    className={`flex min-h-9 items-start gap-2.5 rounded-md border px-3 py-2 text-left text-[12.5px] leading-snug transition-all outline-none ${
                      active
                        ? focused
                          ? 'border-gn-magenta bg-gn-magenta/15 text-gn-fg ring-1 ring-inset ring-gn-magenta/50'
                          : 'border-gn-magenta/50 bg-gn-magenta/10 text-gn-fg'
                        : focused
                          ? 'border-gn-prompt-border bg-gn-bg-highlight text-gn-fg ring-1 ring-inset ring-gn-prompt-border'
                          : 'border-gn-prompt-border/60 bg-gn-bg-base text-gn-fg2 hover:border-gn-prompt-border hover:bg-gn-bg-highlight/60'
                    }`}
                  >
                    <span
                      className={`mt-[2px] flex w-4 shrink-0 items-center justify-center ${
                        active ? 'text-gn-magenta' : 'text-gn-gutter'
                      }`}
                      aria-hidden
                    >
                      {active ? (
                        multi ? (
                          <Check size={13} strokeWidth={2.5} />
                        ) : (
                          <CircleDot size={13} strokeWidth={2} />
                        )
                      ) : (
                        <Circle size={13} strokeWidth={2} />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-gn-fg">{opt.label}</span>
                      {opt.description ? (
                        <span className="mt-0.5 block text-[11.5px] leading-relaxed text-gn-muted">
                          {opt.description}
                        </span>
                      ) : null}
                    </span>
                  </button>
                )
              })}
              {allowInput && <div
                className={`flex items-center gap-2.5 rounded-md border px-3 py-1.5 transition-all ${
                  inputActive
                    ? 'border-gn-magenta bg-gn-bg-dark ring-1 ring-inset ring-gn-magenta/50'
                    : 'border-gn-prompt-border/60 bg-gn-bg-base hover:border-gn-prompt-border'
                }`}
              >
                <span className="w-4 shrink-0 text-center font-mono text-[10.5px] text-gn-gutter">
                  +
                </span>
                <span className="flex w-4 shrink-0 items-center justify-center text-gn-gutter">
                  <Circle size={12} strokeWidth={2} />
                </span>
                {multiline ? (
                  <textarea
                    ref={(el) => { inputRef.current = el }}
                    rows={5}
                    aria-label={q.question}
                    value={freeform[activeTab] ?? ''}
                    onChange={(e) => setFreeform((prev) => ({ ...prev, [activeTab]: e.target.value }))}
                    onFocus={() => setInputActive(true)}
                    onBlur={() => setInputActive(false)}
                    className="min-w-0 flex-1 resize-y bg-transparent font-mono text-[12.5px] text-gn-fg outline-none"
                  />
                ) : <input
                  ref={(el) => { inputRef.current = el }}
                  type="text"
                  value={freeform[activeTab] ?? ''}
                  onChange={(e) =>
                    setFreeform((prev) => ({ ...prev, [activeTab]: e.target.value }))
                  }
                  onFocus={() => {
                    setInputActive(true)
                    // TUI activate_freeform_input: single-select exclusivity —
                    // focusing "Other" clears the option selection.
                    if (!multi) setSelected((prev) => ({ ...prev, [activeTab]: new Set() }))
                  }}
                  onBlur={() => setInputActive(false)}
                  placeholder={typeof req.params?.placeholder === 'string' ? req.params.placeholder : '其他…（自由输入）'}
                  className="min-w-0 flex-1 bg-transparent text-[12.5px] text-gn-fg outline-none placeholder:text-gn-gray"
                />}
              </div>}
            </div>
          </fieldset>
        ) : null}

        {/* 选项预览区域：题目只要存在带 preview 的选项，就预留固定高度（h-28），
            在不同选项间切换时卡片高度恒定不动，彻底杜绝跳变抖动。 */}
        {hasAnyPreview ? (
          <div className="mt-2.5 flex h-28 flex-col rounded-md border border-gn-prompt-border/70 bg-gn-bg-dark p-2.5 transition-colors">
            <div className="mb-1 flex shrink-0 items-center justify-between text-[10.5px] font-semibold uppercase tracking-wider text-gn-muted">
              <span className="flex min-w-0 items-center gap-1.5">
                <span>选项说明</span>
                {focusedOpt?.label && (
                  <span className="max-w-[360px] truncate font-normal normal-case text-gn-fg2">
                    · {focusedOpt.label}
                  </span>
                )}
              </span>
              <span className="shrink-0 font-mono text-[10px] lowercase text-gn-gray">
                preview
              </span>
            </div>
            <div className="gn-no-scrollbar min-h-0 flex-1 overflow-y-auto text-[12px] leading-relaxed text-gn-fg2">
              {previewText ? (
                <Markdown source={previewText} />
              ) : (
                <div className="flex h-full select-none items-center justify-center text-[11.5px] italic text-gn-muted/50">
                  该选项无详细说明
                </div>
              )}
            </div>
          </div>
        ) : null}
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-gn-prompt-border/70 bg-gn-bg-dark/60 px-3.5 py-2">
        <div className="flex items-center gap-1.5">
          {planMode ? (
            <>
              <button
                type="button"
                disabled={submitting !== null}
                onClick={() =>
                  void submit('discuss', {
                    outcome: 'chat_about_this',
                    partial_answers: partialAnswers(),
                  })
                }
                className="inline-flex min-h-8 items-center gap-1.5 rounded px-2.5 py-1 text-[12px] text-gn-fg2 transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg disabled:cursor-not-allowed disabled:opacity-40"
              >
                {submitting === 'discuss' ? <Spinner /> : null}
                与 Agent 继续讨论
              </button>
              <button
                type="button"
                disabled={submitting !== null}
                onClick={() =>
                  void submit('skip', {
                    outcome: 'skip_interview',
                    partial_answers: partialAnswers(),
                  })
                }
                className="inline-flex min-h-8 items-center gap-1.5 rounded px-2.5 py-1 text-[12px] text-gn-fg2 transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg disabled:cursor-not-allowed disabled:opacity-40"
              >
                {submitting === 'skip' ? <Spinner /> : null}
                跳过提问，直接规划
              </button>
            </>
          ) : null}
          <button
            type="button"
            onClick={() => void cancel()}
            disabled={submitting !== null}
            className="inline-flex min-h-8 items-center gap-1.5 rounded px-2.5 py-1 text-[12px] text-gn-red transition-colors hover:bg-gn-diff-del-bg disabled:cursor-not-allowed disabled:opacity-40"
          >
            {submitting === 'cancel' ? <Spinner /> : null}
            取消
          </button>
        </div>

        <div className="ml-auto flex items-center gap-2">
          {isLast ? (
            <button
              type="button"
              onClick={() => submitAccepted()}
              disabled={submitting !== null}
              className="inline-flex min-h-8 items-center gap-1.5 rounded bg-gn-bg-highlight px-4 py-1 text-[12.5px] font-semibold text-gn-fg transition-colors hover:bg-gn-bg-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              {submitting === 'submit' ? <Spinner /> : null}
              提交
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setActiveTab((t) => clampTab(t + 1))}
              className="min-h-8 rounded border border-gn-prompt-border/80 bg-gn-bg-base px-3 py-1 text-[12.5px] text-gn-fg2 transition-colors hover:bg-gn-bg-highlight"
            >
              下一题 →
            </button>
          )}
        </div>
      </footer>
    </div>,
    anchorEl,
  )
}
