import { usePane } from '../../hooks/usePane'
import { useMemo, useRef } from 'react'
import { LockKeyhole } from 'lucide-react'
import { useCodexTheme } from '../../store/theme'
import { currentRuntime, hostDisconnected, viewRuntime } from '../../store/chat/runtimes'
import { branchAccess, canCycleMode, commandAccess } from '../../store/chat/commandAccess'
import { workspaceScope } from '../../store/chat/workspace'
import { RuntimeControls } from './RuntimeControls'
import { isMultilineEnabled } from '../../commands/registry'
import { Glyphs } from '../../theme/glyphs'
import { useFittedModeLabel } from './useFittedModeLabel'
import { useMinWidth } from '../../hooks/useMinWidth'
import { hostDisplayScope, useHostDisplay } from '../../hooks/useHostDisplay'
import { ModeMenu } from './ModeMenu'
import { AgentModeMenu } from './AgentModeMenu'
import type { AnchoredMenuPos } from '../../hooks/useAnchoredMenu'

export function SessionInUseNotice() {
  const { useChatStore } = usePane()
  const scope = useChatStore(workspaceScope)
  const cloning = useChatStore(s => s.historyWriteScope === scope)
  const canRetry = useChatStore(s => commandAccess(s).status === 'occupied' && !!s.cwd &&
    !s.historyLoading && !s.historyLoadingMore && !s.newSessionPending && !s.hostUpgradeRequired)
  const supportsClone = useChatStore(s => currentRuntime(s)?.capabilities.clone)
  const canClone = useChatStore(s => branchAccess(s).clone && s.pendingBranch?.scope !== scope)
  const retry = () => {
    const state = useChatStore.getState()
    if (state.sessionId && state.cwd && workspaceScope(state) === scope && state.historyWriteScope !== scope) {
      void state.continueSession(state.sessionId, state.cwd)
    }
  }
  const clone = () => {
    const state = useChatStore.getState()
    if (workspaceScope(state) === scope) void state.forkSession()
  }
  const button = 'min-h-9 rounded-xl px-3 font-medium transition-colors enabled:hover:bg-gn-bg-highlight disabled:opacity-50'
  return (
    <div className="@container">
      <div className="flex flex-col gap-3 rounded-[22px] border border-gn-prompt-border bg-gn-bg-base px-4 pt-4 pb-2
        text-[14px] leading-[22px] text-gn-fg shadow-[0_2px_8px_rgb(0_0_0/0.04)]
        @min-[520px]:flex-row @min-[520px]:items-center @min-[520px]:justify-between @min-[520px]:py-4 @min-[520px]:pl-6 @min-[520px]:pr-3">
        <div role="status" className="flex items-center gap-3">
          <LockKeyhole size={17} strokeWidth={1.8} className="shrink-0" aria-hidden />
          <div>
            <div className="font-semibold">已在另一个应用中打开</div>
            <div className="mt-0.5 text-gn-muted">请先在那边关闭会话，才能在这里继续。</div>
          </div>
        </div>
        <div className="-mr-1 flex shrink-0 items-center justify-end gap-1 whitespace-nowrap border-t border-gn-prompt-border pt-1.5
          @min-[520px]:mr-0 @min-[520px]:border-t-0 @min-[520px]:pt-0 @min-[520px]:before:mr-2
          @min-[520px]:before:h-7 @min-[520px]:before:border-l @min-[520px]:before:border-gn-prompt-border">
          <button type="button" className={button} onClick={retry} disabled={!canRetry || cloning}>重试</button>
          {supportsClone && (
            <button type="button" className={button} onClick={clone} disabled={!canRetry || !canClone} aria-busy={cloning}>
              {cloning ? '正在创建…' : '创建聊天分支'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

type ComposerFooterProps = {
  guest: boolean
  promptFocused: boolean
  modeMenu: ReturnType<typeof import('./useModeMenu').useModeMenu>
  modeOpen: boolean
  setModeOpen: (updater: boolean | ((open: boolean) => boolean)) => void
  modeMenuPos: AnchoredMenuPos | null
  modeRef: React.RefObject<HTMLSpanElement | null>
  modeBtnRef: React.RefObject<HTMLButtonElement | null>
  currentModeLabel: string
  currentModeShortLabel: string
  inPlan: boolean
}

/** Composer 底栏（模型 · 模式 · flags），浮在 prompt 边框下沿。 */
export function ComposerFooter({
  guest,
  promptFocused,
  modeMenu,
  modeOpen,
  setModeOpen,
  modeMenuPos,
  modeRef,
  modeBtnRef,
  currentModeLabel: fullLabel,
  currentModeShortLabel: shortLabel,
  inPlan: plan,
}: ComposerFooterProps) {
  const { useChatStore } = usePane()
  const codex = useCodexTheme()
  const conn = useChatStore((s) => s.conn)
  const runtimeId = useChatStore(viewRuntime)
  const disabled = useChatStore(hostDisconnected) || guest
  const modeLoading = useChatStore((s) => s.historyLoading || s.newSessionPending)
  const {
    showModes, currentModeLabel, currentModeShortLabel, inPlan, native,
    showAgentMode, currentAgentLabel, currentAgentColor, agentIsPlan, isDefaultAgent,
  } = useHostDisplay({
    showModes: useChatStore(canCycleMode) || (modeMenu.native && !modeLoading),
    currentModeLabel: fullLabel, currentModeShortLabel: shortLabel, inPlan: plan, native: modeMenu.native,
    showAgentMode: modeMenu.showAgentMode,
    currentAgentLabel: modeMenu.currentAgentLabel,
    currentAgentColor: modeMenu.currentAgentColor,
    agentIsPlan: modeMenu.agentIsPlan,
    isDefaultAgent: modeMenu.isDefaultAgent,
  })
  const sessionId = useChatStore((state) => state.sessionId)
  const scope = useChatStore(hostDisplayScope)
  const modelName = useChatStore((s) => s.modelName)
  const reasoningEffort = useChatStore((s) => s.reasoningEffort)
  const statusText = useChatStore((s) => s.idleStatusLine())

  // Caption opacity: focused 0.6 / unfocused 0.4 of text_secondary (chrome_caption_style)
  const captionColor = codex
    ? 'var(--color-gn-fg2)'
    : promptFocused
      ? 'color-mix(in srgb, var(--color-gn-fg2) 60%, var(--color-gn-bg-base))'
      : 'color-mix(in srgb, var(--color-gn-fg2) 40%, var(--color-gn-bg-base))'
  const sepColor = promptFocused
    ? 'var(--color-gn-gray-dim)'
    : 'color-mix(in srgb, var(--color-gn-gray-dim) 60%, var(--color-gn-bg-base))'
  const flagColor = promptFocused
    ? 'var(--color-gn-gray)'
    : 'color-mix(in srgb, var(--color-gn-gray) 50%, var(--color-gn-bg-base))'

  // Mode button color: orange for plan, cyan for active non-default perms, captionColor for normal/default
  const modeColor = inPlan
    ? 'var(--color-gn-orange)'
    : currentModeLabel !== 'normal' && currentModeLabel !== 'default'
      ? 'var(--color-gn-cyan)'
      : captionColor
  const agentModeColor = agentIsPlan
    ? 'var(--color-gn-orange)'
    : isDefaultAgent
      ? captionColor
      : currentAgentColor
        ? 'var(--color-gn-fg)'
        : 'var(--color-gn-cyan)'

  /**
   * 模型槽拆成「名字」与「思考强度」两段渲染：槽宽有上限时只截断名字，
   * 强度后缀 shrink-0 原样保留，避免 `grok-4.5 (xhigh)` 被整体截成
   * `grok-4.5 (x…`。
   */
  const modelCaption = useMemo(() => {
    // Offline / error: surface connection state in the model slot
    if (conn === 'offline' || conn === 'error')
      return { base: 'disconnected', effort: '' }
    if (conn === 'connecting') return { base: 'connecting…', effort: '' }
    const base = modelName?.trim() || ''
    return { base, effort: reasoningEffort || '' }
  }, [conn, modelName, reasoningEffort])
  const modelLabel = modelCaption.effort
    ? `${modelCaption.base} (${modelCaption.effort})`
    : modelCaption.base

  const otherFlags = useMemo(() => {
    const out: { text: string; color?: string }[] = []
    if (isMultilineEnabled()) {
      out.push({ text: 'multiline', color: 'var(--color-gn-cyan)' })
    }
    return out
    // statusText 是 /multiline 命令的变更信号（命令只写 localStorage +
    // statusText，多行 chip 靠这个 dep 重算）——非多余依赖。
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [statusText])

  // 底栏（模型名 · 模式 · 其它 flag）由外层定位框 + 内层可收缩 flex 组成。
  // 窄屏（< lg）定位框左边界放在 ❯ 图标右侧（14px 内边距 + 1.25em 图标
  // ≈ 30px，取 32px），模型名不进入左侧图标列；lg 起定位框从 0 开始，
  // 内层仍靠右对齐，桌面底栏行为不变。
  // 模型名不再有固定像素上限：整行放得下就用完整名，只在整个行宽不够时
  // 由 flex 收缩并截断。模式名继续按实测宽度在完整名与短名之间选
  // （composer/useFittedModeLabel.ts）。探针只在行内量文本宽度，不参与布局。
  const footerRowRef = useRef<HTMLDivElement | null>(null)
  const modeFullProbeRef = useRef<HTMLSpanElement | null>(null)
  const modeShortProbeRef = useRef<HTMLSpanElement | null>(null)
  const modelNameRef = useRef<HTMLSpanElement | null>(null)
  const footerContentKey = [showModes, showAgentMode, currentAgentLabel, runtimeId, modelLabel, ...otherFlags.map((f) => f.text)].join(
    '\u0001',
  )
  const fittedModeLabel = useFittedModeLabel({
    rowRef: footerRowRef,
    modeRef,
    fullProbeRef: modeFullProbeRef,
    shortProbeRef: modeShortProbeRef,
    modelNameRef,
    full: currentModeLabel,
    short: currentModeShortLabel,
    contentKey: footerContentKey,
  })
  // 桌面（≥ lg）固定用完整模式名：模型名再长也只截模型名，不把
  // always-approve 降成 always；只有窄屏空间不足时才用实测短名兜底。
  const modeLabel = useMinWidth(1024) ? currentModeLabel : fittedModeLabel

  if (!showModes) {
    return <RuntimeControls key={scope} runtimeId={runtimeId} sessionId={sessionId} guest={guest} />
  }

  return (
          <div className="@container/footer pointer-events-none absolute -bottom-[5px] left-8 right-2 flex justify-end lg:left-0">
            <div
              ref={footerRowRef}
              className="gn-composer-footer flex min-w-0 max-w-full items-center gap-0 bg-gn-bg-base text-[11px] leading-none"
              title={[modelLabel, currentModeLabel, ...otherFlags.map((f) => f.text)].filter(Boolean).join(' · ')}
            >
            {/* 模式名宽度探针：量完整名/短名各自占多少 px（绝对定位，不
                参与布局；data-probe 让内容宽度测量跳过它们）。 */}
            <span
              ref={modeFullProbeRef}
              data-probe
              aria-hidden
              className="pointer-events-none absolute left-0 top-0 whitespace-nowrap opacity-0"
            >
              {currentModeLabel}
            </span>
            <span
              ref={modeShortProbeRef}
              data-probe
              aria-hidden
              className="pointer-events-none absolute left-0 top-0 whitespace-nowrap opacity-0"
            >
              {currentModeShortLabel}
            </span>
            {/* 模型槽不再设固定上限：让它按行内剩余空间展开，只有整行真的
                放不下时才由 flex 收缩、名字 span 才截断。effort 后缀保持
                shrink-0，永远完整显示。 */}
            <RuntimeControls key={scope} runtimeId={runtimeId} sessionId={sessionId} guest={guest}
              inline={{
                nameRef: modelNameRef, color: captionColor, caption: native ? '' : modelCaption.base,
                closeMode: () => { setModeOpen(false); modeMenu.setAgentOpen(false) },
              }} />

            {/* 上下文用量读数（used/size）已移除：TUI 只在顶栏 context_bar 显示，
                composer 这行只留模型名与模式名，避免与顶栏芯片重复。 */}

            {showAgentMode && (
              <span ref={modeMenu.agentRef} className="gn-agent-mode relative z-30 inline-flex shrink-0 items-center max-sm:order-first">
                {!codex && (
                  <span style={{ color: sepColor }} className="px-1 max-sm:hidden">
                    {Glyphs.middleDot}
                  </span>
                )}
                <button
                  ref={modeMenu.agentBtnRef}
                  type="button"
                  disabled={disabled}
                  aria-haspopup="dialog"
                  aria-expanded={modeMenu.agentOpen}
                  onClick={() => {
                    if (disabled) return
                    if (!modeMenu.agentOpen && modeMenu.error) return modeMenu.retryAgent()
                    modeMenu.setAgentOpen((v) => !v)
                  }}
                  className="pointer-events-auto inline-flex max-w-[140px] cursor-pointer items-center gap-1 rounded px-0.5 transition-colors hover:bg-gn-bg-highlight disabled:cursor-default disabled:hover:bg-transparent"
                  style={{ color: agentModeColor }}
                  title={modeMenu.error || (
                    guest
                      ? `当前模式: ${currentAgentLabel} · 访客只读`
                      : modeMenu.agentReadOnly
                        ? `当前模式: ${currentAgentLabel} · 仅新建会话时可切换`
                        : `当前模式: ${currentAgentLabel} · 点击切换模式`
                  )}
                >
                  {currentAgentColor && (
                    <span
                      aria-hidden
                      className="size-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: currentAgentColor }}
                    />
                  )}
                  <span className="truncate">{currentAgentLabel}</span>
                </button>
                {!disabled && modeMenu.agentOpen && modeMenu.agentMenuPos && (
                  <AgentModeMenu pos={modeMenu.agentMenuPos} menu={modeMenu} />
                )}
              </span>
            )}

            {/* 模式按钮（点击弹出弹窗，在弹窗内提供 Plan 独立开关与权限模式切换） */}
            <span ref={modeRef} className={`gn-mode relative z-30 inline-flex shrink-0 items-center max-sm:mr-auto ${showAgentMode ? 'max-sm:order-first' : 'max-sm:order-first'}`}>
              {!codex && (
                <span style={{ color: sepColor }} className={showAgentMode ? 'px-1' : 'px-1 max-sm:hidden'}>
                  {Glyphs.middleDot}
                </span>
              )}
              <button
                ref={modeBtnRef}
                type="button"
                disabled={disabled}
                aria-haspopup="dialog"
                aria-expanded={modeOpen}
                onClick={() => {
                  if (disabled) return
                  if (modeMenu.error) return modeMenu.retry()
                  setModeOpen((v) => !v)
                }}
                className="pointer-events-auto max-w-[160px] cursor-pointer truncate rounded px-0.5 transition-colors hover:bg-gn-bg-highlight disabled:cursor-default disabled:hover:bg-transparent"
                style={{ color: modeColor }}
                title={modeMenu.error || (
                  guest
                    ? `当前模式: ${currentModeLabel} · 访客只读`
                    : `当前模式: ${currentModeLabel} · 点击切换模式`
                )}
              >
                {modeLabel}
              </button>
              {!disabled && modeOpen && modeMenuPos && (
                <ModeMenu pos={modeMenuPos} menu={modeMenu} />
              )}
            </span>

            <span className="flex min-w-0 items-center truncate">
              {otherFlags.map((f, i) => (
                <span key={i} className="inline-flex items-center">
                  <span style={{ color: sepColor }} className="px-1">
                    {Glyphs.middleDot}
                  </span>
                  <span
                    className="truncate"
                    style={{ color: f.color || flagColor }}
                  >
                    {f.text}
                  </span>
                </span>
              ))}
            </span>
          </div>
          </div>
  )
}
