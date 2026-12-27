import { usePane } from '../../hooks/usePane'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentPresetOption } from '../../api/types/session.payloads.generated'
import { useWorkspaceMenu } from './useWorkspaceMenu'
import { useRuntimeModes } from './useRuntimeModes'
import { draftPermissionControl } from '../../store/chat/commandAccess'
import { feature } from '../../store/chat/extensions'
import { canChooseAgentPreset, canSwitchAgentPreset, selectAgentPreset } from '../../store/chat/runtimeModes'
import { currentRuntime } from '../../store/chat/runtimes'
import { workspaceCwd, workspaceScope } from '../../store/chat/workspace'
import { useCodexTheme } from '../../store/theme'
import { useAnchoredMenu } from '../../hooks/useAnchoredMenu'
import {
  agentPresetLabel,
  inPlan,
  permissionModeId,
  permissionOf,
  permissionPresetLabel,
  type PermissionModeId,
} from '../../store/chat/modeView'

export type PermId = PermissionModeId

/**
 * 底栏模式标签的两种写法：TUI 全名（'always-approve'）与窄屏短名（'always'）。
 * 底栏是 right-2、max-w-[calc(100%-0.5rem)] 的绝对定位 flex，模型名一长、
 * 再叠上全名就会顶出 prompt 边框，所以由 composer/useFittedModeLabel.ts
 * 按实测宽度挑一个。
 * 模式菜单的 PERMISSION 列表始终用全名 'Always-Approve'。
 */
const PERM_LABEL: Record<PermId, { full: string; short: string }> = {
  normal: { full: 'normal', short: 'normal' },
  auto: { full: '帮我审批', short: '帮我审批' },
  'always-approve': { full: 'always-approve', short: 'always' },
}

function modeLabel(
  id: PermId,
  inPlan: boolean,
  form: 'full' | 'short',
): string {
  if (!inPlan) return PERM_LABEL[id][form]
  return id === 'normal' ? 'plan' : `plan·${PERM_LABEL[id][form]}`
}

export type PermOption = {
  id: string
  disabled?: boolean
  unrestricted?: boolean
  label: string
  desc: string
}

export const PERMISSION_OPTIONS: PermOption[] = [
  {
    id: 'normal',
    label: 'Normal',
    desc: '标准模式，敏感操作按需审批',
  },
  {
    id: 'auto',
    label: '帮我审批',
    desc: '自动模式，自动执行常用安全工具',
  },
  {
    id: 'always-approve',
    label: 'Always-Approve',
    desc: '始终允许，完全自主执行所有操作',
  },
]

/**
 * 运行模式与权限菜单 hook（composer 底部右下角）。
 * Plan 模式作为独立开关（可与任意权限叠加），权限模式为单选项。
 */
export function useModeMenu() {
  const { pushToast, useChatStore } = usePane()
  const codex = useCodexTheme()
  const [modeOpen, setModeOpenRaw] = useWorkspaceMenu()
  const [agentOpen, setAgentOpenRaw] = useWorkspaceMenu()
  const setModeOpen = useCallback((updater: boolean | ((open: boolean) => boolean)) => {
    setModeOpenRaw(prev => {
      const next = typeof updater === 'function' ? updater(prev) : updater
      if (next) setAgentOpenRaw(false)
      return next
    })
  }, [setModeOpenRaw, setAgentOpenRaw])
  const setAgentOpen = useCallback((updater: boolean | ((open: boolean) => boolean)) => {
    setAgentOpenRaw(prev => {
      const next = typeof updater === 'function' ? updater(prev) : updater
      if (next) setModeOpenRaw(false)
      return next
    })
  }, [setModeOpenRaw, setAgentOpenRaw])
  const scope = useChatStore(workspaceScope)
  const runtime = useRuntimeModes(modeOpen || agentOpen)
  const planMode = useChatStore((s) => s.planMode)
  const permissionMode = useChatStore((s) => s.permissionMode)
  const selectMode = useChatStore((s) => s.selectMode)
  const togglePlanMode = useChatStore((s) => s.togglePlanMode)

  const modeRef = useRef<HTMLSpanElement>(null)
  const modeBtnRef = useRef<HTMLButtonElement>(null)
  const agentRef = useRef<HTMLSpanElement>(null)
  const agentBtnRef = useRef<HTMLButtonElement>(null)

  const grokDraft = useChatStore(s => !!draftPermissionControl(s))
  const processSharedMode = useChatStore(s => currentRuntime(s)?.capabilities.processSharedMode === true)
  const grokAgentDraft = useChatStore(s => !s.sessionId && !s.guestIdentity && !canChooseAgentPreset(s) && !canSwitchAgentPreset(s) && !!feature(s, 'agents') && !!feature(s, 'manageAgents'))
  const grokAgentsFeature = useChatStore(s => feature(s, 'agents'))
  const grokManageAgents = useChatStore(s => feature(s, 'manageAgents'))
  const grokCwd = useChatStore(workspaceCwd)
  const [grokState, setGrokState] = useState<{ scope: string; presets: AgentPresetOption[]; active: string; error?: string; loading?: boolean }>()
  const [grokWriting, setGrokWriting] = useState(false)
  const [grokRetry, setGrokRetry] = useState(0)

  useEffect(() => {
    if (!grokAgentDraft || !grokAgentsFeature || !agentOpen) return
    let alive = true
    setGrokState(prev => prev?.scope === scope ? { ...prev, loading: true, error: undefined } : { scope, presets: [], active: 'grok-build', loading: true })
    grokAgentsFeature.list(grokCwd).then(rows => {
      if (!alive) return
      const presets = rows
        .filter(r => r.enabled && r.scope !== 'plugin')
        .map(r => ({ id: r.name, name: r.name, description: r.description || undefined, supportsPlan: true }))
      const active = rows.find(r => r.isDefault)?.name || 'grok-build'
      setGrokState({ scope, presets, active })
    }).catch(err => {
      if (!alive) return
      setGrokState({ scope, presets: [], active: 'grok-build', error: err instanceof Error ? err.message : String(err) })
    })
    return () => { alive = false }
  }, [grokAgentDraft, grokAgentsFeature, grokCwd, scope, agentOpen, grokRetry])
  const mode = { planMode: runtime.selection?.plan ?? planMode, permissionMode: runtime.draftPermission ?? permissionMode }
  const planOn = inPlan(mode)
  const currentPermId = permissionModeId(permissionOf(mode))

  const currentPermLabel = PERM_LABEL[currentPermId].short

  const currentModeLabel = modeLabel(currentPermId, planOn, 'full')

  const currentModeShortLabel = modeLabel(currentPermId, planOn, 'short')

  const modeMenuPos = useAnchoredMenu({
    open: modeOpen,
    anchorRef: modeBtnRef,
    menuRef: modeRef,
    setOpen: setModeOpen,
    minHeight: 140,
    maxHeight: codex ? 480 : 360,
    maxWidth: 280,
    gap: 6,
    pad: 8,
  })

  const agentMenuPos = useAnchoredMenu({
    open: agentOpen,
    anchorRef: agentBtnRef,
    menuRef: agentRef,
    setOpen: setAgentOpen,
    minHeight: 100,
    maxHeight: codex ? 420 : 320,
    maxWidth: 280,
    gap: 6,
    pad: 8,
  })

  const switchPerm = (target: string) => {
    setModeOpen(false)
    if (runtime.enabled) void runtime.apply({ permission: target })
    else if (target === 'normal' || target === 'auto' || target === 'always-approve') void selectMode(target)
  }

  const togglePlan = () => {
    if (runtime.enabled) void runtime.apply({ plan: !(runtime.selection?.plan ?? runtime.state?.plan) })
    else void togglePlanMode()
  }

  const grokCurrent = grokAgentDraft && grokState?.scope === scope ? grokState : undefined
  const agentReadOnly = runtime.agentView && !runtime.agentSwitch && !runtime.agentDraft
  const showAgentMode = runtime.agentSwitch || runtime.agentDraft || runtime.agentView || grokAgentDraft
  const agentPresets = grokAgentDraft ? (grokCurrent?.presets ?? []) : (runtime.state?.agentPresets ?? [])
  const draftPreset = runtime.draft?.agentPreset
  const currentAgentId = grokAgentDraft
    ? (grokCurrent?.active ?? 'grok-build')
    : runtime.agentDraft
      ? (draftPreset?.id ?? runtime.state?.agentPreset)
      : (runtime.selection?.agentPreset ?? runtime.state?.agentPreset)
  const matchedPreset = agentPresets.find(preset => preset.id === currentAgentId)
    ?? (draftPreset?.id === currentAgentId ? draftPreset : undefined)
  const currentAgentLabel = agentPresetLabel(currentAgentId, matchedPreset)
    || ((grokAgentDraft ? grokCurrent?.error : runtime.error) ? '模式 · 重试' : runtime.deferred ? (agentReadOnly ? '查看模式' : '选择模式') : '读取模式…')
  const currentAgentColor = matchedPreset?.color && /^#[0-9a-fA-F]{6}$/.test(matchedPreset.color)
    ? matchedPreset.color
    : undefined
  const isDefaultAgent = !currentAgentId || currentAgentId === 'build' || currentAgentId === 'standard' || currentAgentId === 'grok-build'
  const agentIsPlan = runtime.agentSwitch && currentAgentId === 'plan'
  const draftPlanOn = runtime.agentDraft && !!runtime.draft?.patch?.plan
  const agentDisabled = grokAgentDraft
    ? grokWriting
    : agentReadOnly || runtime.writing || (runtime.enabled && (!runtime.agentWrite || (agentOpen && !runtime.state)))
  const agentEmpty = grokAgentDraft
    ? (!grokCurrent?.loading && !grokCurrent?.error && !!grokCurrent && agentPresets.length === 0)
    : (!runtime.error && !!runtime.state && agentPresets.length === 0)
  const agentNotice = grokAgentDraft
    ? (grokCurrent?.loading && !agentPresets.length ? '读取模式…' : undefined)
    : agentReadOnly
      ? (!runtime.state ? '读取模式…' : '仅新建会话时可切换')
      : runtime.enabled
        ? runtime.agentReason ?? (!runtime.state ? '读取模式…' : undefined)
        : undefined

  const switchAgent = (option: AgentPresetOption) => {
    setAgentOpen(false)
    if (agentReadOnly) return
    if (grokAgentDraft) {
      if (!grokManageAgents || option.id === currentAgentId || grokWriting) return
      const nextDefault = option.id === 'grok-build' ? '' : option.id
      setGrokWriting(true)
      setGrokState(prev => prev?.scope === scope ? { ...prev, active: option.id } : prev)
      void grokManageAgents.setDefault(nextDefault).then(() => {
        setGrokRetry(n => n + 1)
      }).catch(err => {
        setGrokRetry(n => n + 1)
        pushToast(err instanceof Error ? err.message : '切换模式失败')
      }).finally(() => {
        setGrokWriting(false)
      })
      return
    }
    if (runtime.agentSwitch) {
      if (option.id !== currentAgentId) void runtime.apply({ agentPreset: option.id })
    } else if (runtime.agentDraft) {
      useChatStore.setState(current => selectAgentPreset(current, scope, option))
    }
  }

  const cycleAgent = () => {
    if (!runtime.agentSwitch || agentDisabled || agentPresets.length < 2) return
    const candidates = runtime.live ? agentPresets.filter(preset => preset.duringTurn) : agentPresets
    if (candidates.length < 2) return
    const idx = candidates.findIndex(preset => preset.id === currentAgentId)
    const next = candidates[(idx + 1) % candidates.length]
    if (next) void runtime.apply({ agentPreset: next.id })
  }

  const selected = runtime.selection?.permission
  const plan = !!runtime.selection?.plan
  const preset = selected && (codex || selected === 'auto') ? permissionPresetLabel(selected) : selected
  const caption = preset ? (plan ? 'plan·' + preset : preset)
    : runtime.error ? '权限 · 重试' : runtime.deferred ? '查看权限' : '读取权限…'
  const options = runtime.state?.options.map(option => ({
    id: option.value,
    disabled: runtime.live && !option.duringTurn,
    label: codex ? permissionPresetLabel(option.value, option.name) : option.name,
    desc: option.description || '',
    unrestricted: option.unrestricted,
  }))
  return {
    modeOpen,
    setModeOpen,
    modeRef,
    modeBtnRef,
    modeMenuPos,
    agentSwitch: runtime.agentSwitch,
    agentReadOnly,
    showAgentMode,
    isDefaultAgent,
    draftPlanOn,
    agentEmpty,
    agentOpen,
    setAgentOpen,
    agentRef,
    agentBtnRef,
    agentMenuPos,
    agentPresets,
    currentAgentId,
    currentAgentLabel,
    currentAgentColor,
    agentIsPlan,
    agentDisabled,
    agentNotice,
    live: runtime.live,
    switchAgent,
    cycleAgent,
    retryAgent: () => {
      setAgentOpen(true)
      if (grokAgentDraft) setGrokRetry(n => n + 1)
      else runtime.retry()
    },
    agentError: grokAgentDraft ? grokCurrent?.error : runtime.error,
    native: runtime.enabled || grokDraft,
    restoredLabel: selected ? caption : undefined,
    error: runtime.error,
    retry: () => { setModeOpen(true); runtime.retry() },
    disabled: runtime.writing || (runtime.enabled && (!!runtime.reason || (modeOpen && !runtime.state))),
    notice: runtime.enabled ? runtime.reason ?? (!runtime.state ? '读取权限…' : undefined)
      : grokDraft ? '所选权限将在发送时应用。' : processSharedMode ? '切换权限会影响同一进程中的所有对话。' : undefined,
    hasPlan: !grokDraft && (!runtime.enabled || runtime.state?.plan !== undefined),
    planDisabled: runtime.enabled && runtime.live,
    options: runtime.enabled ? options ?? [] : PERMISSION_OPTIONS,
    inPlan: runtime.enabled ? plan : planOn,
    currentModeLabel: runtime.enabled ? caption : currentModeLabel,
    currentModeShortLabel: runtime.enabled ? caption : currentModeShortLabel,
    currentPermId: runtime.enabled ? selected : currentPermId,
    currentPermLabel: runtime.enabled ? selected : currentPermLabel,
    switchPerm,
    togglePlan,
  }
}
