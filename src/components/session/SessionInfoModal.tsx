import { usePane } from '../../hooks/usePane'
import { useCodexTheme } from '../../store/theme'
import { currentRuntime } from '../../store/chat/runtimes'
import { formatModelIdDetail } from '../../store/chat/model'
import { useSessionDetails, useMetricScope } from './useMetricRead'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import type { SessionInfoDetail, SessionInfoExt } from '../../api/types'
import { fmtTok, shortCwd } from '../../format'
import { contextUrgencyColor } from '../../theme/contextColor'
import { native } from '../../api/rpc/native'
import { nativeScope } from '../../store/chat/native'
import { ExistingShares } from '../scrollback/ExistingTasks'
import { ThreadMemory } from './ThreadMemory'
import { SessionActions } from './SessionBranches'
import { AgentIcon } from '../ui/AgentIcon'
import { InfoModalFrame, InfoModalState } from './InfoModalShell'

/** agent 快照的按需抽取字段（x.ai/session/info，context 只取两个兜底数）。 */
type AgentExt = Omit<SessionInfoExt, 'context'> & {
  contextUsed?: number
  usagePending?: boolean
  contextTotal?: number
}

/** The roster and hello supply the summary. Load agent details on demand. */
export function SessionInfoModal() {
  const { surface, transport, useChatStore, useUiStore } = usePane()
  const codex = useCodexTheme()
  const scope = useMetricScope('sessionInfo')
  const requested = useUiStore((s) => s.overlay?.kind === 'session-info')
  const memory = useUiStore(s => s.overlay?.kind === 'session-info' && !!s.overlay.memory)
  const memoryScope = useChatStore(s => requested ? nativeScope(s, native.threadMemory) : undefined)
  const open = requested && !!scope
  const close = useUiStore((s) => s.closeOverlay)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const [data, setData] = useState<Omit<SessionInfoDetail, 'busy'>>()
  // ── agent 全量快照（弱依赖：失败只降级少行，不整弹窗报错）───────
  const [ext, setExt] = useState<AgentExt>()
  const [extError, setExtError] = useState<string>()
  // Shell version 行 + model_display_name 的 show_resolved 开关（均取自
  // hello 设备快照）。
  const [shellVersion, setShellVersion] = useState<string>()
  const [showResolved, setShowResolved] = useState(true)
  const [copied, setCopied] = useState(false)
  const liveTitle = useChatStore((s) =>
    open && s.sessionId && s.sessionId === data?.sessionId ? s.sessionTitle : undefined,
  )
  const panelRef = useRef<HTMLDivElement>(null)
  const reqSeq = useRef(0)
  const sessionDetails = useSessionDetails()

  const [hasDetails, setHasDetails] = useState(false)
  const fetchInfo = useCallback(async (details = false) => {
    const seq = ++reqSeq.current
    const state = useChatStore.getState()
    const sid = state.sessionId
    const row = state.sessions.find(item => item.sessionId === sid)
    setError(undefined)
    setLoading(false)
    if (!sid) return
    const device = currentRuntime(state)?.capabilities.deviceAgentDisplay === true ? state.deviceAgent : undefined
    setShellVersion(device?.version)
    setShowResolved(device?.showResolvedModel ?? true)
    if (row && state.hostId) {
      const title = state.sessionTitle?.trim() || row.title
      setData({ sessionId: sid, runtimeId: row.runtimeId, cwd: state.cwd ?? row.cwd, title,
        hostId: state.hostId, hostName: state.hostName ?? '', homeDir: state.homeDir,
        gitBranch: state.gitInfo?.branch ?? undefined, gitIsWorktree: state.gitInfo?.isWorktree,
        contextUsed: state.usage?.used, contextSize: state.usage?.size,
        model: state.currentModelId ? { modelId: state.currentModelId, name: state.modelName, reasoningEffort: state.reasoningEffort } : undefined })
      if (!details) return
    } else {
      setLoading(true)
      try {
        const info = await transport.sessionInfo(sid)
        if (seq !== reqSeq.current) return
        setData(info)
      } catch (error) {
        if (seq === reqSeq.current) setError(errMsg(error))
        return
      } finally {
        if (seq === reqSeq.current) setLoading(false)
      }
    }
    setHasDetails(true)
    try {
      const info = await sessionDetails(sid)
      if (seq === reqSeq.current) setExt(parseAgentExt(info))
    } catch (error) {
      if (seq === reqSeq.current) setExtError(errMsg(error))
    }
  }, [useChatStore, transport, sessionDetails])

  useEffect(() => {
    if (!open) return
    setData(undefined)
    setHasDetails(false)
    setCopied(false)
    setExt(undefined)
    setExtError(undefined)
    setShellVersion(undefined)
    setShowResolved(true)
    void fetchInfo()
    const onKey = (e: KeyboardEvent) => {
      if (!surface.ownsKeys(e)) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', onKey, true)
    panelRef.current?.focus()
    const invalidate = () => {
      reqSeq.current++
    }
    return () => {
      invalidate()
      window.removeEventListener('keydown', onKey, true)
    }
  }, [surface, open, scope, fetchInfo, close])

  if (!open) return null

  // session id：host 薄记录为主，agent 快照兜底。
  const sid = data?.sessionId || ext?.sessionId

  const copyId = async () => {
    if (!sid) return
    try {
      await navigator.clipboard.writeText(sid)
      setCopied(true)
      setTimeout(() => setCopied(false), 1200)
    } catch {
      /* clipboard unavailable */
    }
  }

  // Context window: the agent snapshot's live estimate first (same number
  // the TUI context bar reads), then the host-tracked usage, then the
  // model's totalContextTokens. The host cache is only a fallback because
  // it also absorbs `available_commands_update` broadcasts, whose
  // `_meta.totalTokens` never reaches updates.jsonl — see the note in
  // acp-host handleSessionUpdate. pct is clamped to 100 like the TUI (used
  // can transiently exceed the window); the color follows the same urgency
  // gradient as the context chip.
  const ctxSize =
    ext?.contextTotal || data?.contextSize || data?.model?.contextWindow || 0
  const ctxUsed = ext?.usagePending ? undefined : ext?.contextUsed ?? data?.contextUsed
  const pct =
    ctxSize > 0 && ctxUsed != null ? Math.min(100, Math.round((ctxUsed / ctxSize) * 100)) : undefined

  // Model 行显示规则对齐 TUI model_display_name()（xai-grok-shell
  // acp_types.rs）：catalog 有 name 用 name；否则 show_resolved 时显示
  // `model (resolved)`；否则显示 model。agent 快照缺失时退回 host model
  // 行；reasoningEffort 是 host 侧数据，两种来源都照常追加。
  const mBase = ext?.model
    ? ext.modelDisplayName ||
      (showResolved && ext.resolvedModelId && ext.resolvedModelId !== ext.model
        ? `${formatModelIdDetail(ext.model)} (${formatModelIdDetail(ext.resolvedModelId)})`
        : formatModelIdDetail(ext.model))
    : data?.model
      ? data.model.name || formatModelIdDetail(data.model.modelId)
      : undefined
  const effort = ext?.reasoningEffort || data?.model?.reasoningEffort
  const modelText = mBase
    ? `${mBase}${effort ? ` · ${effort}` : ''}`
    : undefined
  const cwd = data?.cwd || ext?.cwd
  const title = liveTitle?.trim() || data?.title

  // 行序/标签对齐 TUI session_info_fields（xai-grok-pager effects/mod.rs）：
  // Title · Shell version · Session ID · Conversation ID · Working directory ·
  // Model · Model Hash · API Backend · Turn · Context；usage/host/git 为 FE
  // 特有行置尾。TUI 的 Sandbox 行取自 agent 进程本地的
  // xai_grok_sandbox::profile_name()，host 端点与 x.ai 快照均不暴露 → Web
  // 端无数据源，不渲染该行。
  const rows: Array<{ label: string; value: React.ReactNode; mono?: boolean }> = [
    ...(title ? [{ label: codex ? '标题' : 'title', value: title }] : []),
    ...(data?.runtimeId ? [{ label: codex ? '运行时' : 'runtime', value: <><AgentIcon id={data.runtimeId} /> {data.runtimeId}</> }] : []),
    ...(shellVersion ? [{ label: codex ? 'Shell 版本' : 'shell version', value: shellVersion, mono: true }] : []),
    ...(sid
      ? [
          {
            label: codex ? '会话 ID' : 'session id',
            value: (
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate">{sid}</span>
                <button
                  type="button"
                  onClick={() => void copyId()}
                  className="shrink-0 rounded p-1 text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
                  title="复制 session id"
                  aria-label="复制 session id"
                >
                  {copied ? (
                    <Check size={11} className="text-gn-green" aria-hidden />
                  ) : (
                    <Copy size={11} aria-hidden />
                  )}
                </button>
              </span>
            ),
            mono: true,
          },
        ]
      : []),
    ...(ext?.conversationId
      ? [{ label: codex ? '对话 ID' : 'conversation id', value: ext.conversationId, mono: true }]
      : []),
    ...(cwd
      ? [
          {
            label: codex ? '工作目录' : 'working directory',
            value: (
              <span className="block truncate" title={cwd}>
                {shortCwd(cwd, data?.homeDir)}
              </span>
            ),
            mono: true,
          },
        ]
      : []),
    ...(modelText ? [{ label: codex ? '模型' : 'model', value: modelText }] : []),
    ...(ext && ext.showModelFingerprint && ext.modelFingerprint
      ? [{ label: codex ? '模型哈希' : 'model hash', value: ext.modelFingerprint, mono: true }]
      : []),
    ...(ext?.apiBackend ? [{ label: codex ? 'API 后端' : 'api backend', value: ext.apiBackend }] : []),
    ...(ext && (ext.turnIndex ?? ext.turns) != null
      ? [{ label: codex ? '回合' : 'turn', value: String(ext.turnIndex ?? ext.turns), mono: true }]
      : []),
    ...(ctxSize > 0 || ctxUsed != null
      ? [
          {
            label: codex ? '上下文' : 'context',
            value: (
              <span style={pct != null ? { color: contextUrgencyColor(pct) } : undefined}>
                {ctxUsed != null ? fmtTok(ctxUsed) : '—'} / {ctxSize > 0 ? fmtTok(ctxSize) : '—'}
                {pct != null ? ` (${pct}%)` : ''}
              </span>
            ),
            mono: true,
          },
        ]
      : []),
    ...(data?.hostName || data?.hostId
      ? [{ label: codex ? '主机' : 'host', value: [data.hostName, data.hostId].filter(Boolean).join(' · ') }]
      : []),
    ...(data?.gitBranch
      ? [
          {
            label: codex ? 'Git 分支' : 'git branch',
            value: data.gitIsWorktree ? `${data.gitBranch} (worktree)` : data.gitBranch,
            mono: true,
          },
        ]
      : []),
  ]

  return (
    <InfoModalFrame
      open={open}
      ariaLabel="session info"
      title="/session-info"
      maxWidth={460}
      panelRef={panelRef}
      tab="session-info"
      onClose={close}
    >
      <InfoModalState
        loading={loading}
        error={error}
        empty={!data || rows.length === 0}
        emptyText="暂无活动会话"
        onRetry={() => void fetchInfo()}
      >
        <SessionActions sessionId={sid} />
        {open && <ExistingShares />}
        {memoryScope && <ThreadMemory key={memoryScope} initialOpen={memory} />}
        {!hasDetails && sid && <button className="px-4 py-2 text-xs text-gn-cyan" onClick={() => void fetchInfo(true)}>查看运行时明细</button>}
        {rows.map((r, i) => (
          <div
            key={r.label}
            className={`flex items-start gap-3 px-4 py-2 ${i < rows.length - 1 ? 'border-b border-gn-prompt-border/50' : ''}`}
          >
            <span className="w-24 shrink-0 pt-px text-[10px] uppercase tracking-wider text-gn-gutter">
              {r.label}
            </span>
            <span
              className={`min-w-0 flex-1 break-words text-[12px] leading-snug ${r.mono ? 'font-mono text-gn-fg' : 'text-gn-fg2'}`}
            >
              {r.value}
            </span>
          </div>
        ))}
        {extError && (
          <div className="px-4 py-1.5 text-[10.5px] leading-snug text-gn-warning">
            agent 快照获取失败，部分会话信息暂不可用。{extError}
          </div>
        )}
      </InfoModalState>
    </InfoModalFrame>
  )
}

/** Finite non-negative number helper (usage fields are optional). */
function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined
}

function obj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/**
 * x.ai/session/info 响应的防御性抽取（字段名/类型不可全信，缺啥不显示
 * 啥）：只取本弹窗要用的行 + context 两个兜底数。
 */
function parseAgentExt(raw: unknown): AgentExt {
  const o = obj(raw)
  const ctx = obj(o?.context)
  return {
    sessionId: str(o?.sessionId),
    cwd: str(o?.cwd),
    model: str(o?.model),
    reasoningEffort: str(o?.reasoningEffort),
    modelDisplayName: str(o?.modelDisplayName),
    resolvedModelId: str(o?.resolvedModelId),
    modelFingerprint: str(o?.modelFingerprint),
    showModelFingerprint: o?.showModelFingerprint === true,
    apiBackend: str(o?.apiBackend),
    conversationId: str(o?.conversationId),
    agentName: str(o?.agentName),
    turns: num(o?.turns),
    turnIndex: num(o?.turnIndex),
    contextUsed: num(ctx?.used),
    usagePending: ctx?.used === null,
    contextTotal: num(ctx?.total),
  }
}
