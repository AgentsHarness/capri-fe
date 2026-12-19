import { usePane } from '../../hooks/usePane'
import { useCodexTheme } from '../../store/theme'
import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { InteractionCountdown } from './InteractionCountdown'
import { sameInteraction } from '../../api/interaction'
import { Glyphs } from '../../theme/glyphs'
import { IconGlyph } from '../ui/IconGlyph'
import { CONTENT_COLUMN_CLASS, COLUMN_PAD_X_CLASS } from '../../theme/layout'
import { settingsFor } from '../../store/settings'
import type { PendingReq, PermissionScope, ScrollEntry } from '../../api/types'
import { loadDefaultSelectedPermission, resolveInitialSelection } from '../../lib/defaultSelectedPermission'

/** One permission option from the request params. `meta` is the ACP
 *  PermissionOption `meta` map (camelCase wire) — the TUI reads
 *  McpToolPermission / BashCommandPermission off it. */
type Option = {
  optionId: string
  name?: string
  kind?: string
  label?: string
  meta?: unknown
}

/**
 * Permission strip — maps to TUI PermissionView sitting above the prompt.
 * Keyboard model (card owns the keyboard while open, TUI PermissionView):
 *   ↑/↓ or j/k      move the selection (clamped)
 *   Tab/Shift+Tab   walk the options, wrapping
 *   1–9             pick that option directly
 *   Enter           confirm the focused option
 *   ←/→             cycle the "always allow" scope preset — bash:
 *                   精确 → 目录 → 通配 (TUI arrow word-scope); MCP
 *                   prompts: 精确工具 → 整个 server (TUI McpScope
 *                   Tool/Server toggle, hidden without a `server__`
 *                   prefix)
 *   e               open the free-form bash pattern editor (TUI e key;
 *                   pre-filled with the command, Enter persists)
 *   Ctrl+F          expand/collapse the bash command body (TUI Ctrl-F)
 *   Esc             "park": hand the keyboard back to the scrollback (the
 *                   card stays on screen; Tab/Space returns; parked Esc is
 *                   a swallowed no-op — it never answers or dismisses)
 *   Ctrl+C          cancel the request (respond cancelled)
 * Mouse: click an option, the ✗ reject button (opens the inline followup
 * input — Enter confirms, Esc closes), or the reset button — all kept
 * from the previous mouse-only version.
 */
export function ApprovalStrip() {
  const { paneScope, surface, useChatStore } = usePane()
  const { onUiSettingsChange, onUiSettingsReady, uiBool } = settingsFor(paneScope)
  const codex = useCodexTheme()
  const pending = useChatStore((s) => s.pending)
  const respond = useChatStore((s) => s.respondPermission)
  const resetPermissions = useChatStore((s) => s.resetPermissions)
  const [sel, setSel] = useState(0)
  const [parked, setParked] = useState(false)
  const [scopeIdx, setScopeIdx] = useState(0)
  /** Bash command body Ctrl+F expand/collapse (TUI args_expanded). */
  const [expanded, setExpanded] = useState(false)
  /** Reject-with-followup inline input (TUI RejectOnce followup row). */
  const [followupOpen, setFollowupOpen] = useState(false)
  const [followupText, setFollowupText] = useState('')
  /** optionId of the reject option awaiting followup confirmation (TUI
   *  RejectOnce: picking the reject row opens the followup input first —
   *  the reply is only sent once the feedback is confirmed). */
  const [rejectOption, setRejectOption] = useState<string | undefined>(undefined)
  /** Free-form bash pattern editor (TUI e key → PatternEdit focus): the
   *  current buffer, or null when closed. Enter persists the pattern as a
   *  glob grant (scope {commandParts: [pattern], isGlob: true}); Esc
   *  discards and returns to the option rows. */
  const [patternEdit, setPatternEdit] = useState<string | null>(null)
  /**
   * 已发出、等 host 回执的 optionId（转圈态）。
   *
   * 审批的应答是同步往返：点下去到拿到 200 之前，界面上什么都没变，
   * 用户不知道点没点中，很容易再点一次（第二个请求会撞上「已过期」，
   * 把一个成功的应答变成一次红色失败）。这个值同时提供转圈和重复点击
   * 抑制；失败时清空，卡片保留可重试。
   */
  const [submitting, setSubmitting] = useState<string | null>(null)
  /**
   * 同一把锁的同步副本。键盘处理器注册在 window 上、依赖里没有
   * submitting，闭包会读到旧的 null；重复提交的拦截必须走 ref。
   */
  const submittingRef = useRef(false)

  const req = pending[0]
  const rawOptions = (req?.params?.options as Option[] | undefined) || []
  // TUI [ui] remember_tool_approvals (default false): per-command
  // "Always allow" rows only appear on prompts when enabled. Filtering is
  // display-side only — host-side grants are untouched.
  const [, forceRender] = useReducer((x: number) => x + 1, 0)
  useEffect(() => {
    onUiSettingsReady(() => forceRender())
    return onUiSettingsChange(() => forceRender())
  }, [onUiSettingsChange, onUiSettingsReady])
  const rememberApprovals = uiBool('remember_tool_approvals', false)
  let options = rememberApprovals
    ? rawOptions
    : visiblePermissionOptions(rawOptions)
  const toolCall = req?.params?.toolCall as
    | { title?: string; kind?: string; rawInput?: unknown; raw_input?: unknown }
    | undefined
  /** Bash command text — toolCall.title is already the command (TUI
   *  build_permission_display's raw-command source). */
  const command = typeof toolCall?.title === 'string' ? toolCall.title : ''
  // Collapsed budget for the command body (TUI PERMISSION_COLLAPSED_ROWS).
  // Independent of `expanded` so Ctrl+F can collapse an expanded view again.
  const commandLines = command ? command.split('\n') : []
  const collapsible = commandLines.length > PERMISSION_COLLAPSED_ROWS
  // TUI 1.0.9 "no memorable authorization → no Always-allow row": the
  // agent computes this exactly (always_allow_row_is_effective) for fancy
  // clients, but the generic option set the host receives is ungated —
  // the display layer suppresses the row for the two documented shapes
  // (env-wrapped dangerous verbs, multi-step chains). Bash only: MCP
  // grants are exact by construction and always memorable.
  const rawInputRec = (toolCall?.rawInput ??
    toolCall?.raw_input) as { variant?: string } | undefined
  const mcpish =
    rawInputRec?.variant === 'UseTool' ||
    rawInputRec?.variant === 'MCPTool' ||
    parseMcpQualifiedName(command)?.server != null
  if (!!command && !mcpish && !bashAlwaysAllowEffective(command)) {
    const kept = options.filter((o) => !isAlwaysOption(o))
    if (kept.length > 0) options = kept // never an empty card
  }
  const hasAlways = options.some(o => o.optionId === 'allow-always-command' || o.optionId === 'allow-always-mcp')
  /** 卡上实际渲染的这组选项（过滤后）。用 ref 持有一份，供下面的重置
   *  effect 在 requestId 变化时解析初始游标（TUI [ui].
   *  default_selected_permission，FE 侧副本见 src/lib/
   *  defaultSelectedPermission.ts）——ref 不参与 effect 依赖，设置/选项
   * 变动不会重排已显示的卡，只有下一条请求生效。 */
  const displayedRef = useRef(options)
  displayedRef.current = options

  // ── MCP scope (TUI McpScopeState) ─────────────────────────────────
  // Detection mirrors the TUI (acp_handler/permissions.rs
  // enqueue_permission): the `allow-always-mcp` option carrying
  // McpToolPermission meta {prompt_prefix, tool_name, server_prefix} is
  // the source of truth; the tool_call rawInput variant
  // (UseTool/MCPTool — mcp_args_lines) and a `server__tool` title are
  // defensive fallbacks for hosts that strip option meta.
  const mcp = deriveMcp(options, toolCall)
  // Scope presets: Tool ↔ Server only when the tool name has a `__`
  // server segment (TUI has_adjustable_scope; no prefix → tool-only).
  const mcpScopes: ReadonlyArray<'tool' | 'server'> = mcp.serverPrefix
    ? ['tool', 'server']
    : ['tool']
  const mcpScope = mcpScopes[scopeIdx % mcpScopes.length] ?? 'tool'
  /** TUI dynamic_option_label scope text: "(Server) Action" for tool
   *  scope, "all tools from <Server>" (title-cased) for server scope. */
  const mcpScopeText =
    mcpScope === 'server' && mcp.serverPrefix
      ? `all tools from ${mcpTitleizeSegment(mcp.serverPrefix)}`
      : mcpToolDisplayName(mcp.toolName, mcp.serverPrefix)
  /** ←/→ meaningful: always option present; MCP additionally needs the
   *  `__` server segment (TUI has_adjustable_scope). */
  const arrowsEnabled = hasAlways && (!mcp.isMcp || !!mcp.serverPrefix)

  // TUI ←/→ presets for the scope an "always" answer would remember. The
  // structured scope rides along in the permission response as `scope`.
  const scopeText = mcp.isMcp
    ? mcpScopeText
    : SCOPE_PRESETS[scopeIdx % SCOPE_PRESETS.length]

  /** Structured scope for the current ←/→ preset, or undefined when there
   *  is no command to scope. Bash mirrors TUI BashCommandSelectedTerms
   *  construction (dispatch/permissions.rs build_selection_meta):
   *  arrow word-scope is a literal command-prefix word list (is_glob
   *  false), the pattern editor's confirmed pattern is a single text
   *  (is_glob true). MCP mirrors TUI McpScopeSelection (kind-tagged).
   *  useCallback: the keydown effect depends on it — a fresh function
   *  every render would re-attach the listener. */
  const scopeForPreset = useCallback((): PermissionScope | undefined => {
    if (mcp.isMcp) {
      if (!mcp.toolName) return undefined
      if (mcpScope === 'server' && mcp.serverPrefix) {
        return { kind: 'server', server: mcp.serverPrefix }
      }
      return { kind: 'tool', tool_name: mcp.toolName }
    }
    const words = command.trim().split(/\s+/).filter(Boolean)
    if (words.length === 0) return undefined
    const rawInput =
      (toolCall?.rawInput as Record<string, unknown> | undefined) ??
      (toolCall?.raw_input as Record<string, unknown> | undefined)
    // '目录' carries the command's first word + its working directory
    // (raw_input cwd/workdir, falling back to the session cwd).
    const cmdCwd =
      (typeof rawInput?.cwd === 'string' && rawInput.cwd) ||
      (typeof rawInput?.workdir === 'string' && rawInput.workdir) ||
      useChatStore.getState().cwd
    switch (SCOPE_PRESETS[scopeIdx % SCOPE_PRESETS.length]) {
      case '目录':
        return {
          commandParts: [words[0], cmdCwd].filter(
            (p): p is string => !!p && p.length > 0,
          ),
          isGlob: false,
        }
      case '通配':
        // The pattern editor's confirmed pattern (pre-filled with the
        // command) as a single glob (TUI pattern editor, e key).
        return { commandParts: [patternEdit ?? command], isGlob: true }
      default: // '精确' — every word, literal prefix.
        return { commandParts: words, isGlob: false }
    }
  }, [useChatStore, mcp, mcpScope, command, toolCall, scopeIdx, patternEdit])

  /** Subagent provenance line above the title (TUI resolve_subagent_label,
   *  acp_handler/permissions.rs L207-237): direct source/subagent fields in
   *  the request params when the host ships them, else the request's
   *  session_id looked up in the tracked subagent registry (tier 1), else
   *  a plain "Child session (untracked)" marker for non-root sessions
   *  (tier 2). Root session → no provenance. */
  function subagentProvenance(req: PendingReq | undefined): string | undefined {
    if (!req) return undefined
    const params = req.params ?? {}
    const src = params.source ?? params.subagent
    if (typeof src === 'string' && src) return `Subagent "${src}":`
    if (src && typeof src === 'object') {
      const o = src as Record<string, unknown>
      const name =
        (typeof o.description === 'string' && o.description) ||
        (typeof o.name === 'string' && o.name) ||
        (typeof o.subagent_type === 'string' && o.subagent_type) ||
        ''
      const type =
        typeof o.subagent_type === 'string' && o.subagent_type !== name
          ? o.subagent_type
          : undefined
      if (name) return type ? `Subagent "${name}" (${type}):` : `Subagent "${name}":`
    }
    const st = useChatStore.getState()
    const sid =
      (typeof params.session_id === 'string' && params.session_id) ||
      (typeof params.sessionId === 'string' && params.sessionId) ||
      ''
    if (!sid || sid === st.sessionId) return undefined
    // Tier 1: tracked subagent (subagentIndex keyed by subagent/child id).
    const entryId = st.subagentIndex[sid]
    const entry = entryId
      ? st.entries.find(
          (e): e is Extract<ScrollEntry, { kind: 'subagent' }> =>
            e.id === entryId && e.kind === 'subagent',
        )
      : undefined
    if (entry) return `Subagent "${entry.title}":`
    // Tier 2: non-root session with no tracked info.
    return 'Child session (untracked):'
  }

  // Reset per-request local state.
  useEffect(() => {
    setSel(resolveInitialSelection(displayedRef.current, loadDefaultSelectedPermission()))
    setParked(false)
    setScopeIdx(0)
    setExpanded(false)
    setFollowupOpen(false)
    setFollowupText('')
    setRejectOption(undefined)
    setPatternEdit(null)
    setSubmitting(null)
    submittingRef.current = false
  }, [req?.requestId, req?.receivedAt, req?.sessionId])

  /**
   * 提交一次审批应答（带转圈与重复点击抑制）。
   *
   * 成功路径由 store 的 respondPermission 清掉 pending（卡片随之消失），
   * 所以这里正常不用清 submitting；失败时 store 已 toast 且卡片保留，
   * 必须清掉转圈否则按钮永久卡在等待态。
   */
  const submit = useCallback(
    async (
      requestId: string,
      optionId: string | undefined,
      cancelled: boolean,
      scope?: PermissionScope,
      followupMessage?: string,
      shape: 'cancel' | 'option' = 'option',
    ) => {
      if (submittingRef.current || !req || !sameInteraction(useChatStore.getState().pending[0], req)) return
      submittingRef.current = true
      setSubmitting(optionId ?? (cancelled ? '__cancel__' : '__respond__'))
      try {
        if (followupMessage !== undefined) {
          await respond(requestId, optionId, cancelled, scope, followupMessage)
        } else if (shape === 'cancel') {
          await respond(requestId, optionId, cancelled)
        } else {
          await respond(requestId, optionId, cancelled, optionId === 'allow-always-command' || optionId === 'allow-always-mcp' || !req?.interactionKind ? scope : undefined)
        }
      } finally {
        if (sameInteraction(useChatStore.getState().pending[0], req)) {
          submittingRef.current = false
          setSubmitting(null)
        }
      }
    },
    [useChatStore, respond, req],
  )

  // Keyboard ownership while a permission request is open. Capture phase +
  // stopImmediatePropagation so this card wins over the global scrollback
  // keys (and over the cancel panel / question modal, which register after).
  useEffect(() => {
    if (!req) return
    const onKey = (e: KeyboardEvent) => {
      if (!surface.ownsKeys(e)) return
      if (e.isComposing) return
      const st = useChatStore.getState()
      // Fullscreen block viewer owns keys while open (TUI viewer layer).
      if (st.viewerEntryId || st.viewerTask) return
      // The request was resolved while this listener was live.
      if (!sameInteraction(st.pending[0], req)) return
      const opts = displayedRef.current
      // Fresh MCP facts (allow-always-mcp option meta / toolCall variant).
      const tc = st.pending[0].params?.toolCall as
        | { title?: string; rawInput?: unknown; raw_input?: unknown }
        | undefined
      const mcpNow = deriveMcp(opts, tc)
      const commandNow = typeof tc?.title === 'string' ? tc.title : ''
      // Browser chords (Cmd/Ctrl/Alt) pass through untouched.
      if (e.metaKey || e.altKey) return

      // Typing a message draft in the prompt: the card only keeps Tab
      // (walk options) / Esc (park) / Ctrl+C (cancel) so the draft can be
      // edited and Enter can still send/queue it.
      const typingDraft = (() => {
        const t = e.target as HTMLElement | null
        if (!t) return false
        if (
          t.tagName === 'TEXTAREA' ||
          t.tagName === 'INPUT' ||
          t.isContentEditable
        ) {
          return (t as HTMLTextAreaElement).value.trim() !== ''
        }
        return false
      })()

      if (e.ctrlKey) {
        if (e.key === 'c' || e.key === 'C') {
          e.preventDefault()
          e.stopImmediatePropagation()
          void submit(req.requestId, undefined, true, undefined, undefined, 'cancel')
        } else if ((e.key === 'f' || e.key === 'F') && collapsible) {
          // TUI Ctrl-F: expand/collapse the bash command body. When the
          // body fits the collapsed budget, the chord falls through to the
          // browser (find) / scrollback (block viewer).
          e.preventDefault()
          e.stopImmediatePropagation()
          setExpanded((x) => !x)
        } else {
          // Other Ctrl chords: keep them from reaching the scrollback keys,
          // but don't preventDefault (browser copy/paste still works).
          e.stopImmediatePropagation()
        }
        return
      }

      if (patternEdit !== null) {
        // Free-form pattern editor owns the row (TUI PatternEdit focus):
        // Enter persists the pattern as a glob grant, Esc discards it;
        // every other key edits the buffer (no preventDefault — the
        // focused input receives it) and must never reach the option keys.
        if (e.key === 'Enter') {
          e.preventDefault()
          e.stopImmediatePropagation()
          const text = patternEdit.trim()
          if (!text) return // blank → stay in the editor (TUI trimmed gate)
          // The editor authors an ALLOW pattern: dispatch through the
          // scoped allow-always row (TUI selects the allow-always-command
          // row on Enter).
          const target = opts.find((o) => o.optionId === 'allow-always-command')
          setPatternEdit(null)
          if (target) {
            void submit(req.requestId, target.optionId, false, {
              commandParts: [text],
              isGlob: true,
            })
          }
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopImmediatePropagation()
          setPatternEdit(null)
        }
        return
      }

      if (followupOpen) {
        // Reject-followup inline input owns the row (TUI FollowupInput):
        // Enter confirms, Esc closes; every other key edits the input and
        // must NOT reach the option keys below.
        if (e.key === 'Enter') {
          e.preventDefault()
          e.stopImmediatePropagation()
          const text = followupText.trim()
          const ro = rejectOption
          setFollowupOpen(false)
          setFollowupText('')
          setRejectOption(undefined)
          // Empty text = plain reject; non-empty rides along as
          // followupMessage (host contract, TUI dispatch_permission_followup).
          void submit(req.requestId, ro, true, undefined, text || undefined)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopImmediatePropagation()
          setFollowupOpen(false)
          setFollowupText('')
          setRejectOption(undefined)
          setParked(false)
        }
        return
      }

      if (parked) {
        // Parked: Tab / Space hand the keyboard back to the card. Esc is a
        // swallowed no-op (TUI Escape table: pending needs-input overlay).
        if (e.key === 'Tab' || (e.key === ' ' && !typingDraft)) {
          e.preventDefault()
          e.stopImmediatePropagation()
          setParked(false)
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopImmediatePropagation()
        }
        return
      }

      if (typingDraft) {
        if (e.key === 'Tab') {
          e.preventDefault()
          e.stopImmediatePropagation()
          const dir = e.shiftKey ? -1 : 1
          if (opts.length > 0) {
            setSel((s) => (s + dir + opts.length) % opts.length)
          }
        } else if (e.key === 'Escape') {
          e.preventDefault()
          e.stopImmediatePropagation()
          setParked(true)
        }
        return
      }

      // ── card keyboard (active) ──
      const n = opts.length
      if (n === 0) {
        // No options: only Esc (park) and Ctrl+C (above) make sense; every
        // other key is swallowed so it can't act on the scrollback/prompt.
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopImmediatePropagation()
          setParked(true)
        } else {
          e.preventDefault()
          e.stopImmediatePropagation()
        }
        return
      }
      let handled = true
      switch (e.key) {
        case 'ArrowUp':
        case 'k':
          setSel((s) => Math.max(0, s - 1))
          break
        case 'ArrowDown':
        case 'j':
          setSel((s) => Math.min(n - 1, s + 1))
          break
        case 'Tab': {
          const dir = e.shiftKey ? -1 : 1
          setSel((s) => (s + dir + n) % n)
          break
        }
        case 'ArrowLeft':
        case 'h':
        case 'ArrowRight':
        case 'l':
          // ←/→ widen/narrow the scope an "always" answer remembers —
          // bash: 精确/目录/通配; MCP: 精确工具/整个 server (only when
          // the tool name has a `__` server segment). Without an
          // adjustable scope they are swallowed no-ops (never fold keys).
          if (hasAlways && (!mcpNow.isMcp || !!mcpNow.serverPrefix)) {
            const dir = e.key === 'ArrowLeft' || e.key === 'h' ? -1 : 1
            const count = mcpNow.isMcp
              ? mcpNow.serverPrefix
                ? 2
                : 1
              : SCOPE_PRESETS.length
            const next = (scopeIdx + dir + count) % count
            setScopeIdx(next)
            // Bash: landing on 通配 opens the pattern editor (TUI e-key
            // flow, pre-filled with the command); leaving it closes the
            // editor. MCP prompts have no pattern editor.
            if (!mcpNow.isMcp) {
              if (next === SCOPE_PRESETS.length - 1 && patternEdit === null) {
                setPatternEdit(commandNow)
              } else if (next !== SCOPE_PRESETS.length - 1 && patternEdit !== null) {
                setPatternEdit(null)
              }
            }
          }
          break
        case 'Enter': {
          const opt = opts[sel]
          // TUI RejectOnce: a reject row never answers directly — it opens
          // the followup input first; the reply fires on confirmation.
          if (isRejectOption(opt)) {
            setRejectOption(opt.optionId)
            setFollowupOpen(true)
            setFollowupText('')
            break
          }
          void submit(
            req.requestId,
            opt?.optionId,
            false,
            isAlwaysOption(opt) ? scopeForPreset() : undefined,
          )
          break
        }
        case 'e':
          // TUI e key: open the free-form pattern editor on a bash prompt
          // (has_editable_bash_pattern — pre-filled with the command;
          // Enter persists, Esc discards). MCP prompts have no editor.
          if (
            !mcpNow.isMcp &&
            commandNow.trim() &&
            opts.some(o => o.optionId === 'allow-always-command') &&
            patternEdit === null
          ) {
            setScopeIdx(SCOPE_PRESETS.length - 1)
            setPatternEdit(commandNow)
            break
          }
          handled = false
          break
        case 'Escape':
          setParked(true)
          break
        default:
          if (/^[1-9]$/.test(e.key)) {
            const idx = Number(e.key) - 1
            if (idx < n) {
              const opt = opts[idx]
              if (isRejectOption(opt)) {
                setRejectOption(opt.optionId)
                setFollowupOpen(true)
                setFollowupText('')
                break
              }
              void submit(
                req.requestId,
                opt.optionId,
                false,
                isAlwaysOption(opt) ? scopeForPreset() : undefined,
              )
              break
            }
          }
          handled = false
      }
      if (handled) {
        e.preventDefault()
        e.stopImmediatePropagation()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [surface, useChatStore, req, respond, submit, sel, parked, scopeIdx, followupOpen, followupText, rejectOption, patternEdit, expanded, collapsible, scopeForPreset, hasAlways])

  if (pending.length === 0) return null

  const provenance = subagentProvenance(req)

  return (
    <div
      className={`${CONTENT_COLUMN_CLASS} ${COLUMN_PAD_X_CLASS} py-1.5`}
      data-parked={parked || undefined}
    >
      <div
        className={`gn-card-rise mx-auto w-full max-w-[640px] overflow-hidden rounded-lg border bg-gn-bg-base shadow-xl transition-all ${
          parked
            ? "border-gn-yellow/30 opacity-85 ring-1 ring-gn-yellow/20"
            : "border-gn-yellow/50 ring-1 ring-gn-yellow/30"
        }`}
      >
          {provenance && (
            <div className="border-b border-gn-prompt-border/50 bg-gn-bg-dark/80 px-3.5 py-1 font-mono text-[11px] text-gn-cyan">
              {provenance}
            </div>
          )}
          <header className="flex min-h-[38px] items-center gap-1.5 border-b border-gn-prompt-border/70 bg-gn-bg-dark/60 px-3 py-1.5 sm:gap-2 sm:px-3.5">
            <span className={`shrink-0 text-gn-yellow ${parked ? "" : "animate-pulse"}`} aria-hidden>
              <IconGlyph glyph={Glyphs.diamondFilled} color="currentColor" />
            </span>
            <span className="min-w-0 truncate text-[13px] font-bold text-gn-yellow">{codex ? '等待审批' : 'waiting on you'}</span>
            <InteractionCountdown request={req} />
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                aria-label="重置权限规则"
                onClick={() => void resetPermissions()}
                className="rounded px-2 py-0.5 text-[11px] text-gn-muted transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg"
                title="x.ai/permissions/reset — 忘记已记忆的权限规则（始终允许模式等）"
              >
                <span className="hidden sm:inline">重置权限规则</span>
                <span className="sm:hidden">重置规则</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  // Opens the followup input INSIDE the reject option row
                  // (TUI RejectOnce followup — no separate input line); a
                  // second click closes it. Without a reject option the
                  // button rejects directly (nothing to attach feedback to).
                  if (followupOpen) {
                    setFollowupOpen(false)
                    setFollowupText("")
                    setRejectOption(undefined)
                    return
                  }
                  const firstReject = options.find(isRejectOption)
                  if (firstReject) {
                    setRejectOption(firstReject.optionId)
                    setFollowupOpen(true)
                    setFollowupText("")
                  } else {
                    void submit(req.requestId, undefined, true, undefined, undefined, 'cancel')
                  }
                }}
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  followupOpen
                    ? "border border-gn-red/40 bg-gn-diff-del-bg text-gn-red"
                    : "text-gn-red hover:bg-gn-diff-del-bg"
                }`}
                title="拒绝并取消该请求（可附带给 agent 的反馈）"
              >
                <IconGlyph glyph={Glyphs.ballotX} color="currentColor" />
                <span>{codex ? '拒绝' : 'reject'}</span>
              </button>
            </div>
          </header>

          <div className="p-3.5 space-y-2.5">
            {command && (
              <div
                className={`rounded-md border border-gn-prompt-border/70 bg-gn-bg-code p-2.5 transition-colors ${
                  collapsible ? "cursor-pointer hover:border-gn-yellow/40 hover:bg-gn-bg-highlight/40" : ""
                }`}
                onClick={collapsible ? () => setExpanded((x) => !x) : undefined}
                title={
                  collapsible
                    ? expanded
                      ? "点击收起（Ctrl-F）"
                      : "点击展开完整命令（Ctrl-F）"
                    : undefined
                }
              >
                <div className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-gn-fg2">
                  {commandLines
                    .slice(0, expanded || !collapsible ? commandLines.length : PERMISSION_COLLAPSED_ROWS - 1)
                    .join("\n")}
                </div>
                {collapsible && !expanded && (
                  <div className="mt-1.5 flex items-center justify-between border-t border-gn-prompt-border/40 pt-1 text-[11px] text-gn-muted">
                    <span>… <span className="gn-kbd hidden sm:inline-flex">Ctrl-F</span><span className="hidden sm:inline">{codex ? ' 展开' : ' to expand'}</span></span>
                    <span className="font-mono text-[10px] text-gn-gutter">
                      +{commandLines.length - (PERMISSION_COLLAPSED_ROWS - 1)} 行
                    </span>
                  </div>
                )}
              </div>
            )}

            {hasAlways && (!mcp.isMcp || !!mcp.serverPrefix) && (
              <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-md border border-gn-cyan/30 bg-gn-cyan/5 px-2.5 py-1.5 text-[11.5px] text-gn-cyan">
                <span>
                  <span className="hidden sm:inline"><span className="gn-kbd">←</span>/<span className="gn-kbd">→</span> </span>{mcp.isMcp ? "切换允许范围" : "调整始终允许范围"}
                </span>
                <div className="flex items-center gap-1.5">
                  <span
                    className="rounded border border-gn-cyan/40 bg-gn-bg-base px-2 py-0.5 font-mono text-[11px] font-semibold text-gn-cyan"
                    title={
                      mcp.isMcp && mcp.serverPrefix
                        ? "精确工具: 仅该工具 · 整个 server: 该服务器的全部工具"
                        : undefined
                    }
                  >
                    {scopeText}
                  </span>
                  {!mcp.isMcp && patternEdit === null && (
                    <button
                      type="button"
                      onClick={() => {
                        setScopeIdx(SCOPE_PRESETS.length - 1)
                        setPatternEdit(command)
                      }}
                      className="rounded border border-gn-cyan/30 bg-gn-bg-base px-2 py-0.5 text-[10.5px] font-medium text-gn-cyan transition-colors hover:bg-gn-cyan/20"
                      title="打开自由模式 glob 编辑器（TUI e 键）"
                    >
                      e 编辑
                    </button>
                  )}
                </div>
              </div>
            )}

            {!mcp.isMcp && patternEdit !== null && (
              <div className="flex items-center gap-1.5 rounded-md border border-gn-cyan/40 bg-gn-bg-base p-1.5">
                <input
                  autoFocus
                  value={patternEdit}
                  onChange={(e) => setPatternEdit(e.target.value)}
                  onFocus={(e) => {
                    const v = e.target.value
                    e.target.setSelectionRange(v.length, v.length)
                  }}
                  placeholder="glob 模式，如 gh api repos/*"
                  className="min-w-0 flex-1 bg-transparent px-2 py-0.5 font-mono text-[12px] text-gn-fg outline-none placeholder:text-gn-muted"
                />
                <button
                  type="button"
                  onClick={() => {
                    const text = patternEdit.trim()
                    const target = options.find((o) => o.optionId === "allow-always-command")
                    setPatternEdit(null)
                    if (!text || !target) return
                    void submit(
                      req.requestId,
                      target.optionId,
                      false,
                      { commandParts: [text], isGlob: true },
                    )
                  }}
                  className="shrink-0 rounded bg-gn-cyan/20 border border-gn-cyan/40 px-2.5 py-0.5 text-[11px] font-medium text-gn-cyan transition-colors hover:bg-gn-cyan/30"
                  title="Enter 确认 · 以 glob 模式保存"
                >
                  保存
                </button>
                <button
                  type="button"
                  onClick={() => setPatternEdit(null)}
                  className="shrink-0 rounded px-2 py-0.5 text-[11px] text-gn-muted transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg"
                  title="Esc 取消"
                >
                  取消
                </button>
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              {options.map((opt, i) =>
                isRejectOption(opt) && followupOpen && rejectOption === opt.optionId ? (
                  <div
                    key={opt.optionId}
                    className="flex min-h-10 w-full items-center gap-2 rounded-md border border-gn-red/60 bg-gn-red/10 px-3 py-1.5 ring-1 ring-inset ring-gn-red/30 transition-all"
                  >
                    <span className="w-5 shrink-0 text-center font-mono text-[11px] font-medium text-gn-red">
                      {i + 1}
                    </span>
                    <input
                      autoFocus
                      value={followupText}
                      onChange={(e) => setFollowupText(e.target.value)}
                      placeholder="给 agent 的反馈（可选，Enter 拒绝）…"
                      className="min-w-0 flex-1 bg-transparent text-[12.5px] text-gn-fg outline-none placeholder:text-gn-muted"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const text = followupText.trim()
                        const ro = rejectOption
                        setFollowupOpen(false)
                        setFollowupText("")
                        setRejectOption(undefined)
                        void submit(req.requestId, ro, true, undefined, text || undefined)
                      }}
                      className="shrink-0 rounded bg-gn-red/20 border border-gn-red/40 px-2.5 py-1 text-[11.5px] font-medium text-gn-red transition-colors hover:bg-gn-red/30"
                      title="Enter 确认 · Esc 关闭"
                    >
                      确认拒绝
                    </button>
                  </div>
                ) : (
                  <button
                    key={opt.optionId}
                    type="button"
                    // 有应答在飞时全部选项禁用：第二次点击会撞上「已过期」，
                    // 把一次成功的应答变成红色失败提示。
                    disabled={submitting !== null}
                    onMouseEnter={() => setSel(i)}
                    onClick={() => {
                      // TUI RejectOnce: clicking a reject row opens the followup
                      // input inside the row instead of answering directly.
                      if (isRejectOption(opt)) {
                        setRejectOption(opt.optionId)
                        setFollowupOpen(true)
                        setFollowupText("")
                        return
                      }
                      void submit(
                        req.requestId,
                        opt.optionId,
                        false,
                        isAlwaysOption(opt) ? scopeForPreset() : undefined,
                      )
                    }}
                    className={`flex min-h-10 w-full items-center gap-2.5 rounded-md border px-3 py-1.5 text-left text-[12.5px] transition-all outline-none ${
                      i === sel
                        ? "gn-permission-current bg-gn-bg-highlight border-gn-yellow/50 text-gn-fg ring-1 ring-inset ring-gn-yellow/30 shadow-sm"
                        : "bg-gn-bg-base border-gn-prompt-border/60 text-gn-fg2 hover:bg-gn-bg-highlight/60 hover:border-gn-prompt-border"
                    }`}
                  >
                    <span className="w-5 shrink-0 text-center font-mono text-[11px] text-gn-gutter">
                      {submitting === opt.optionId ? "⠋" : i + 1}
                    </span>
                    {/* Radio marker: solid for always-allow rows AND the
                        selected row (TUI `1 (●) …` rows), hollow otherwise. */}
                    <span
                      className={`flex w-4 shrink-0 items-center justify-center ${
                        isAlwaysOption(opt)
                          ? "text-gn-cyan"
                          : i === sel
                            ? "text-gn-yellow"
                            : "text-gn-muted"
                      }`}
                      aria-hidden
                    >
                      {isAlwaysOption(opt) || i === sel ? "●" : "○"}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">
                      {opt.name || opt.label || opt.optionId}
                    </span>
                    {isAlwaysOption(opt) && (
                      <span className="shrink-0 rounded bg-gn-cyan/15 border border-gn-cyan/30 px-1.5 py-0.5 font-mono text-[10.5px] text-gn-cyan">
                        {codex ? '始终允许' : 'always'}
                      </span>
                    )}
                    {i === sel && (
                      <span className="shrink-0 font-mono text-[11px] text-gn-yellow opacity-75">
                        ↵
                      </span>
                    )}
                  </button>
                ),
              )}
            </div>
          </div>

          <div className="hidden border-t border-gn-prompt-border/50 bg-gn-bg-dark/80 px-3.5 py-1.5 text-[11px] text-gn-muted sm:block">
            {parked ? (
              <div className="flex items-center gap-1.5 text-gn-yellow">
                <span className="shrink-0 text-gn-yellow" aria-hidden>
                  <IconGlyph glyph={Glyphs.diamondFilled} color="currentColor" />
                </span>
                <span>
                  键盘已暂停 — <span className="gn-kbd">Tab</span> / <span className="gn-kbd">Space</span> 返回权限卡 · <span className="gn-kbd">Ctrl+C</span> 取消请求
                </span>
              </div>
            ) : (
              <div className="text-gn-muted leading-relaxed">
                <span className="gn-kbd">↑</span>/<span className="gn-kbd">↓</span> 或 <span className="gn-kbd">j</span>/<span className="gn-kbd">k</span> 选择 · <span className="gn-kbd">1-9</span> 直接选 · <span className="gn-kbd">Enter</span> 确认 · <span className="gn-kbd">Esc</span> 暂停键盘
                {arrowsEnabled ? (
                  <> · <span className="gn-kbd">←</span>/<span className="gn-kbd">→</span> {mcp.isMcp ? "切换允许范围" : "调整始终允许范围"}</>
                ) : null}
                {!mcp.isMcp && hasAlways && patternEdit === null ? (
                  <> · <span className="gn-kbd">e</span> 编辑模式</>
                ) : null}
                {collapsible && !expanded ? (
                  <> · <span className="gn-kbd">Ctrl+F</span> 展开命令</>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </div>
  )
}

/** TUI ←/→ scope presets for an "always allow" answer. Each maps to a
 *  structured BashCommandSelectedTerms (see scopeForPreset): 精确 = every
 *  command word, 目录 = first word + working directory, 通配 = the whole
 *  command as a glob (editable via the e-key pattern editor). MCP prompts
 *  replace this with the Tool/Server pair (McpScopeSelection). */
const SCOPE_PRESETS = ['精确', '目录', '通配']

/** TUI mcp_titleize_segment (xai-grok-workspace permission/prompter.rs):
 *  split on '_', capitalize each word's first char, join with spaces —
 *  "list_issues" → "List Issues"; camelCase/hyphens pass through. */
function mcpTitleizeSegment(name: string): string {
  return name
    .split('_')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ')
}

/** TUI mcp_tool_display_name — "(Server) Action" with both segments
 *  title-cased when a server prefix exists, else the title-cased tool
 *  name. The scope badge shows exactly this for tool-scope. */
function mcpToolDisplayName(toolName: string, serverPrefix?: string): string {
  if (serverPrefix && toolName.startsWith(`${serverPrefix}__`)) {
    const action = toolName.slice(serverPrefix.length + 2)
    return `(${mcpTitleizeSegment(serverPrefix)}) ${mcpTitleizeSegment(action)}`
  }
  return mcpTitleizeSegment(toolName)
}

/** TUI parse_mcp_qualified_name (xai-grok-mcp servers.rs): exactly one
 *  `__` delimiter with non-empty segments → {server, tool}, else
 *  undefined (zero or 2+ delimiters are not qualified MCP ids). */
function parseMcpQualifiedName(
  name: string,
): { server: string; tool: string } | undefined {
  const idx = name.indexOf('__')
  if (idx <= 0) return undefined
  if (name.indexOf('__', idx + 2) !== -1) return undefined
  const server = name.slice(0, idx)
  const tool = name.slice(idx + 2)
  if (!server || !tool) return undefined
  return { server, tool }
}

/** McpToolPermission meta (TUI prompter.rs) — attached to the
 *  `allow-always-mcp` option: {prompt_prefix, tool_name, server_prefix}. */
type McpPermMeta = {
  prompt_prefix?: string
  tool_name?: string
  server_prefix?: string | null
}

/** Read McpToolPermission off the `allow-always-mcp` option's meta —
 *  the TUI's source of truth for MCP scope state (acp_handler/
 *  permissions.rs enqueue_permission). Undefined = not an MCP prompt. */
function mcpOptionMeta(opts: Option[]): McpPermMeta | undefined {
  const opt = opts.find((o) => o.optionId === 'allow-always-mcp')
  const meta = opt?.meta
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return undefined
  return meta as McpPermMeta
}

/**
 * MCP permission derivation shared by the render and the key handler.
 * Primary detection: the `allow-always-mcp` option carrying McpToolPermission
 * meta (TUI enqueue_permission). Defensive fallbacks for hosts that strip
 * option meta: the tool_call rawInput variant UseTool/MCPTool (TUI
 * mcp_args_lines) and a qualified `server__tool` title.
 */
function deriveMcp(
  opts: Option[],
  toolCall: { title?: string; rawInput?: unknown; raw_input?: unknown } | undefined,
): { isMcp: boolean; toolName: string; serverPrefix?: string } {
  const meta = mcpOptionMeta(opts)
  const ri = (toolCall?.rawInput ?? toolCall?.raw_input) as
    | Record<string, unknown>
    | undefined
  const variant = ri?.variant
  const qualified =
    typeof toolCall?.title === 'string'
      ? parseMcpQualifiedName(toolCall.title)
      : undefined
  const toolName =
    (typeof meta?.tool_name === 'string' && meta.tool_name) ||
    (typeof ri?.tool_name === 'string' && ri.tool_name) ||
    (qualified?.tool ?? '') ||
    (typeof toolCall?.title === 'string' ? toolCall.title : '')
  const serverPrefix =
    (typeof meta?.server_prefix === 'string' && meta.server_prefix) ||
    parseMcpQualifiedName(toolName)?.server
  return {
    isMcp: !!meta || variant === 'UseTool' || variant === 'MCPTool' || !!qualified,
    toolName,
    serverPrefix,
  }
}

/** TUI PERMISSION_COLLAPSED_ROWS (permission_view.rs) — bash body rows
 *  shown before folding with "… Ctrl-F to expand". */
const PERMISSION_COLLAPSED_ROWS = 5

const ALWAYS_RE = /always|always_allow|alwaysAllow|始终|总是/i

/** remember_tool_approvals=false: drop always-allow rows from display,
 *  unless that would leave no options at all (never show an empty card). */
function visiblePermissionOptions(raw: Option[]): Option[] {
  const kept = raw.filter((o) => !isAlwaysOption(o))
  return kept.length > 0 ? kept : raw
}

/** Verbs for which the agent pins an always-allow grant to the whole
 *  command (bash_grants.rs is_dangerous_command_words; `git push` is the
 *  two-word special case). */
const ALWAYS_DANGEROUS = new Set([
  'rm',
  'chmod',
  'chown',
  'chgrp',
  'chattr',
  'pkill',
  'kill',
  'killall',
])

/** Wrapper prefixes the agent strips before matching grants
 *  (bash_command_splitting.rs primary_command_from_script). */
const BASH_WRAPPERS = new Set([
  'env',
  'timeout',
  'nice',
  'ionice',
  'chrt',
  'stdbuf',
])

function isWrapperAssignment(word: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)
}

/** Split on top-level chain operators (&& || ; |) — quote-aware, so pipes
 *  inside quotes don't count. */
function splitTopLevelSegments(script: string): string[] {
  const segs: string[] = []
  let cur = ''
  let quote: string | null = null
  for (let i = 0; i < script.length; i++) {
    const ch = script[i]!
    if (quote) {
      if (ch === quote) quote = null
      cur += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      cur += ch
      continue
    }
    if (
      (ch === '&' && script[i + 1] === '&') ||
      (ch === '|' && script[i + 1] === '|')
    ) {
      segs.push(cur)
      cur = ''
      i++
      continue
    }
    if (ch === '|' || ch === ';') {
      segs.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  segs.push(cur)
  return segs.map((s) => s.trim()).filter((s) => s.length > 0)
}

/**
 * Conservative client-side mirror of the agent's "memorable
 * authorization" gate (bash_grants.rs always_allow_row_is_effective):
 * an always-allow answer is only offered when the grant it would save
 * can actually stop the script from prompting again. Suppresses the row
 * for the two documented shapes (docs 22-permissions-and-safety.md):
 *  1. multi-step chains — the grant binds the primary command only, the
 *     remaining steps would still need approval;
 *  2. dangerous verbs behind wrapper prefixes (env/timeout/nice/…) —
 *     the agent matches grants against the stripped script, so a grant
 *     saved for the wrapped text never matches.
 * Everything else stays eligible (erring toward the row appearing —
 * the pre-1.0.9 behavior — rather than hiding a usable one).
 */
function bashAlwaysAllowEffective(script: string): boolean {
  const trimmed = script.trim()
  if (!trimmed) return false
  const segs = splitTopLevelSegments(trimmed)
  if (segs.length > 1) return false
  const words = (segs[0] ?? '').split(/\s+/).filter(Boolean)
  let i = 0
  let wrapped = false
  while (i < words.length) {
    const w = words[i]!
    if (!BASH_WRAPPERS.has(w)) break
    wrapped = true
    i++
    // Wrapper arguments: flags, env assignments; a bare value right
    // after a flag or after `timeout` (duration) is eaten conservatively.
    while (i < words.length) {
      const a = words[i]!
      if (a.startsWith('-') || isWrapperAssignment(a)) {
        i++
        if (
          (w === 'timeout' || a === '-n' || a === '-o' || a === '-i') &&
          i < words.length &&
          !/^-/.test(words[i]!) &&
          !isWrapperAssignment(words[i]!)
        ) {
          i++
        }
        continue
      }
      break
    }
  }
  if (!wrapped) return true
  const verb = (words[i] ?? '').split('/').pop() ?? ''
  if (ALWAYS_DANGEROUS.has(verb)) return false
  if (verb === 'git' && words[i + 1] === 'push') return false
  return true
}

/** An option carrying "always allow" semantics (optionId or label). */
function isAlwaysOption(opt: Option | undefined): boolean {
  if (!opt) return false
  return (
    ALWAYS_RE.test(opt.optionId || '') ||
    ALWAYS_RE.test(opt.label || '') ||
    ALWAYS_RE.test(opt.name || '')
  )
}

const REJECT_RE = /reject|拒绝/i

/** An option carrying reject semantics — selecting it opens the followup
 *  input first (TUI RejectOnce) instead of answering immediately. */
function isRejectOption(opt: Option | undefined): boolean {
  if (!opt) return false
  return (
    REJECT_RE.test(opt.optionId || '') ||
    REJECT_RE.test(opt.label || '') ||
    REJECT_RE.test(opt.name || '')
  )
}
