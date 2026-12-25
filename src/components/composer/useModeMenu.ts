import { usePane } from '../../hooks/usePane'
import { useCallback, useRef } from 'react'
import type { AgentPresetOption } from '../../api/types/session.payloads.generated'
import { useWorkspaceMenu } from './useWorkspaceMenu'
import { useRuntimeModes } from './useRuntimeModes'
import { draftPermissionControl } from '../../store/chat/commandAccess'
import { selectAgentPreset } from '../../store/chat/runtimeModes'
import { workspaceScope } from '../../store/chat/workspace'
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
  const { useChatStore } = usePane()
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
    if (runtime.enabled) void runtime.apply({ plan: !runtime.state?.plan })
    else void togglePlanMode()
  }

  const showAgentMode = runtime.agentSwitch || runtime.agentDraft
  const agentPresets = runtime.state?.agentPresets ?? []
  const draftPreset = runtime.draft?.agentPreset
  const currentAgentId = runtime.agentSwitch
    ? runtime.selection?.agentPreset
    : (draftPreset?.id ?? runtime.state?.agentPreset)
  const matchedPreset = agentPresets.find(preset => preset.id === currentAgentId)
    ?? (draftPreset?.id === currentAgentId ? draftPreset : undefined)
  const currentAgentLabel = agentPresetLabel(currentAgentId, matchedPreset)
    || (runtime.error ? '模式 · 重试' : runtime.deferred ? '选择模式' : '读取模式…')
  const currentAgentColor = matchedPreset?.color && /^#[0-9a-fA-F]{6}$/.test(matchedPreset.color)
    ? matchedPreset.color
    : undefined
  const isDefaultAgent = !currentAgentId || currentAgentId === 'build' || currentAgentId === 'standard'
  const agentIsPlan = runtime.agentSwitch && currentAgentId === 'plan'
  const draftPlanOn = runtime.agentDraft && !!runtime.draft?.patch?.plan
  const agentDisabled = runtime.writing || (runtime.enabled && (!runtime.agentWrite || (agentOpen && !runtime.state)))
  const agentEmpty = !runtime.error && !!runtime.state && agentPresets.length === 0
  const agentNotice = runtime.enabled
    ? runtime.agentReason ?? (!runtime.state ? '读取模式…' : undefined)
    : undefined

  const switchAgent = (option: AgentPresetOption) => {
    setAgentOpen(false)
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
    label: codex && runtime.runtimeId === 'codex' ? permissionPresetLabel(option.value, option.name) : option.name,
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
    retryAgent: () => { setAgentOpen(true); runtime.retry() },
    native: runtime.enabled || grokDraft,
    restoredLabel: selected ? caption : undefined,
    error: runtime.error,
    retry: () => { setModeOpen(true); runtime.retry() },
    disabled: runtime.writing || (runtime.enabled && (!!runtime.reason || (modeOpen && !runtime.state))),
    notice: runtime.enabled ? runtime.reason ?? (!runtime.state ? '读取权限…' : undefined)
      : grokDraft ? '所选权限将在发送时应用。' : runtime.runtimeId === 'grok' ? '切换权限会影响同一 Grok 进程中的所有对话。' : undefined,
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
