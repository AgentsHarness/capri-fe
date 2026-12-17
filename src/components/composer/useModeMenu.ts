import { useRef } from 'react'
import { useWorkspaceMenu } from './useWorkspaceMenu'
import { useRuntimeModes } from './useRuntimeModes'
import { useChatStore } from '../../store/chat'
import { useCodexTheme } from '../../store/theme'
import { useAnchoredMenu } from '../../hooks/useAnchoredMenu'
import {
  inPlan,
  permissionModeId,
  permissionOf,
  type PermissionModeId,
} from '../../store/chat/modeView'

export type PermId = PermissionModeId

function presetLabel(id: string) {
  switch (id) {
    case 'read-only': return '只读'
    case 'workspace-write': return '工作区可写'
    case 'danger-full-access': return '完全访问'
    default: return id
  }
}

/**
 * 底栏模式标签的两种写法：TUI 全名（'always-approve'）与窄屏短名（'always'）。
 * 底栏是 right-2、max-w-[calc(100%-0.5rem)] 的绝对定位 flex，模型名一长、
 * 再叠上全名就会顶出 prompt 边框，所以由 composer/useFittedModeLabel.ts
 * 按实测宽度挑一个。
 * 模式菜单的 PERMISSION 列表始终用全名 'Always-Approve'。
 */
const PERM_LABEL: Record<PermId, { full: string; short: string }> = {
  normal: { full: 'normal', short: 'normal' },
  auto: { full: 'auto', short: 'auto' },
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
    label: 'Auto',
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
  const codex = useCodexTheme()
  const [modeOpen, setModeOpen] = useWorkspaceMenu()
  const runtime = useRuntimeModes(modeOpen)
  const planMode = useChatStore((s) => s.planMode)
  const permissionMode = useChatStore((s) => s.permissionMode)
  const selectMode = useChatStore((s) => s.selectMode)
  const togglePlanMode = useChatStore((s) => s.togglePlanMode)

  const modeRef = useRef<HTMLSpanElement>(null)
  const modeBtnRef = useRef<HTMLButtonElement>(null)

  const mode = { planMode, permissionMode }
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
    maxHeight: 360,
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

  const selected = runtime.selection?.permission
  const plan = !!runtime.selection?.plan
  const preset = codex && selected ? presetLabel(selected) : selected
  const caption = preset ? (plan ? 'plan·' + preset : preset)
    : runtime.error ? '权限 · 重试' : runtime.deferred ? '查看权限' : '读取权限…'
  const options = runtime.state?.options.map(o => ({ id: o.value, label: o.name, desc: o.description || '', unrestricted: o.unrestricted }))
  return {
    modeOpen,
    setModeOpen,
    modeRef,
    modeBtnRef,
    modeMenuPos,
    native: runtime.enabled,
    error: runtime.error,
    retry: () => { setModeOpen(true); runtime.retry() },
    disabled: runtime.enabled && (!!runtime.reason || (modeOpen && !runtime.state)),
    notice: runtime.enabled ? runtime.reason ?? (!runtime.state ? '读取权限…' : undefined) : undefined,
    hasPlan: !runtime.enabled || runtime.state?.plan !== undefined,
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
