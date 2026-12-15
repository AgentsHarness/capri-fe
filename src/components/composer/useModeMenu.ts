import { useEffect, useRef, useState } from 'react'
import { workspaceScope } from '../../store/chat/workspace'
import { useRuntimeModes } from './useRuntimeModes'
import { useChatStore } from '../../store/chat'
import { useAnchoredMenu } from '../../hooks/useAnchoredMenu'
import {
  inPlan,
  permissionModeId,
  permissionOf,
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
  const runtime = useRuntimeModes()
  const scope = useChatStore(workspaceScope)
  const planMode = useChatStore((s) => s.planMode)
  const permissionMode = useChatStore((s) => s.permissionMode)
  const selectMode = useChatStore((s) => s.selectMode)
  const togglePlanMode = useChatStore((s) => s.togglePlanMode)

  const [modeOpen, setModeOpen] = useState(false)
  const modeRef = useRef<HTMLSpanElement>(null)
  const modeBtnRef = useRef<HTMLButtonElement>(null)

  useEffect(() => { setModeOpen(false) }, [scope])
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

  const selected = runtime.state?.permission
  const caption = selected ? (runtime.state?.plan ? 'plan·' + selected : selected) : runtime.error ? '权限 · 重试' : '读取权限…'
  const options = runtime.state?.options.map(o => ({ id: o.value, label: o.name, desc: o.description || '', unrestricted: o.unrestricted }))
  return {
    modeOpen,
    setModeOpen,
    modeRef,
    modeBtnRef,
    modeMenuPos,
    native: runtime.enabled,
    error: runtime.error,
    retry: runtime.retry,
    disabled: runtime.enabled && (!runtime.write || !runtime.state && !runtime.error),
    hasPlan: !runtime.enabled || runtime.state?.plan !== undefined,
    options: runtime.enabled ? options ?? [] : PERMISSION_OPTIONS,
    inPlan: runtime.enabled ? !!runtime.state?.plan : planOn,
    currentModeLabel: runtime.enabled ? caption : currentModeLabel,
    currentModeShortLabel: runtime.enabled ? caption : currentModeShortLabel,
    currentPermId: runtime.enabled ? selected : currentPermId,
    currentPermLabel: runtime.enabled ? selected : currentPermLabel,
    switchPerm,
    togglePlan,
  }
}
