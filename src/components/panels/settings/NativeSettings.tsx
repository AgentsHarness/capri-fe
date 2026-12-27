import { usePane } from '../../../hooks/usePane'
import { useCallback, useEffect, useState } from 'react'
import {
  type SettingsPatch,
  type SettingsPayload,
} from '../../../api/transport'
import {
  loadDefaultSelectedPermission,
  saveDefaultSelectedPermission,
  type DefaultSelectedPermission,
} from '../../../lib/defaultSelectedPermission'
import { currentFeature, extensionScope, feature, settingsView } from '../../../store/chat/extensions'
import { modesFor, effectivePermissionLabelFromUi, type PermissionModeLabel } from '../../../store/chat/modePersist'
import { currentRuntime, extensionGranted } from '../../../store/chat/runtimes'
import { settingsFor } from '../../../store/settings'
import { ChoiceTabs, SettingRow, SettingsGroup, ToggleTabs } from './SettingsRows'

/** 审批弹窗默认选中行四选一（canonical 与 TUI 一致；顺序对齐设置面板与
 *  审批弹窗的渲染顺序 YOLO → allow-always → allow-once → reject）。 */
const DEFAULT_SELECTED_PERMISSION_UI: {
  id: DefaultSelectedPermission
  label: string
}[] = [
  { id: 'always_allow_all_sessions', label: '始终允许（所有会话）' },
  { id: 'allow_command_always', label: '始终允许本命令' },
  { id: 'allow_once', label: '仅允许一次' },
  { id: 'reject', label: '拒绝' },
]

const PERM_CHOICES: { id: PermissionModeLabel; label: string }[] = [
  { id: 'ask', label: '询问' },
  { id: 'auto', label: '自动' },
  { id: 'always-approve', label: '始终允许' },
]

const TRACKING_CHOICES = [
  { id: 'agent_only', label: 'Agent 改动' },
  { id: 'all_dirty', label: '全部改动' },
  { id: 'off', label: '关闭' },
] as const

export function NativeSettings({ runtimeId, scope }: { runtimeId: string; scope: string }) {
  const { paneScope, pushToast, useChatStore } = usePane()
  const { applyUiSettings } = settingsFor(paneScope)
  const { applyLivePermission, syncDefaultModeFlagsFromUi } = modesFor(paneScope)
  const [defaultSelectedPermission, setDefaultSelectedPermission] = useState<DefaultSelectedPermission>(() => loadDefaultSelectedPermission())
  const get = useCallback(() => settingsView(useChatStore.getState(), runtimeId), [useChatStore, runtimeId])
  const [data, setData] = useState<SettingsPayload>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(true)
  const [savingKey, setSavingKey] = useState<string>()
  const liveSession = useChatStore(s => currentRuntime(s)?.id === runtimeId && !!s.sessionId && !s.historyLoading && !s.newSessionPending)

  useEffect(() => {
    if (!loading) return
    const read = currentFeature(get, 'settings', scope)
    const source = read()
    if (!source) return
    let alive = true
    setError(undefined)
    void source.read().then(payload => {
      if (alive && read()) setData(payload)
    }).catch((e: unknown) => {
      if (!alive || !read()) return
      setData(undefined)
      setError(e instanceof Error ? e.message : String(e))
    }).finally(() => {
      if (alive) setLoading(false)
    })
    return () => { alive = false }
  }, [get, loading, scope])

  if (error) {
    return (
      <div className="px-4 py-5 text-center">
        <div className="text-[12px] text-gn-red">{error}</div>
        <button
          type="button"
          onClick={() => setLoading(true)}
          className="mt-2 inline-flex min-h-9 items-center gap-1.5 rounded px-3 py-1 text-[12px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg sm:min-h-0 sm:text-[11px]"
        >
          重试
        </button>
      </div>
    )
  }
  if (!data) return <div className="px-4 py-6 text-center text-[12px] text-gn-muted">加载设置…</div>

  const onPatch = async (patch: SettingsPatch) => {
    const write = currentFeature(get, 'updateSettings', scope)
    const target = write()
    if (loading || savingKey || !target || (patch.permission_mode && !feature(get(), 'mode'))) return
    const live = useChatStore.getState()
    const liveScope = currentRuntime(live)?.id === runtimeId ? extensionScope(live) : undefined
    setSavingKey(Object.keys(patch)[0])
    try {
      const next = await target.write(patch)
      if (!write()) return
      setData(next)
      // The global UI and permission caches belong to the open conversation.
      const current = useChatStore.getState()
      if (liveScope !== extensionScope(current)) return
      const ui = next.ui ?? {}
      applyUiSettings(ui)
      syncDefaultModeFlagsFromUi(ui)
      if (patch.permission_mode && liveSession && !current.historyLoading && !current.newSessionPending) {
        await applyLivePermission(useChatStore.setState, useChatStore.getState, patch.permission_mode)
      }
    } catch (e) {
      if (!write()) return
      // 回读期间保留上次确认的值，避免面板跳动，也防止旧应答覆盖下一次写入。
      setLoading(true)
      pushToast(e instanceof Error ? e.message : String(e))
    } finally {
      setSavingKey(undefined)
    }
  }

  const view = get()
  const disabled = !feature(view, 'updateSettings') || loading || !!savingKey
  const ui = data.ui
  const perm = effectivePermissionLabelFromUi(ui)
  const remember = ui?.remember_tool_approvals === true
  const tracking = ui?.hunk_tracker_mode
  const mode = tracking === 'all_dirty' || tracking === 'off' ? tracking : tracking === 'disabled' ? 'off' : 'agent_only'
  return (
    <>
      {feature(view, 'mode') && <SettingsGroup title="权限与审批">
        <SettingRow
          label="权限默认"
          code="permission_mode"
          hint={liveSession ? '新会话的默认权限，改动同时应用到当前会话。' : '新会话的默认权限。'}
          stackOnMobile
        >
          <ChoiceTabs
            ariaLabel="权限默认"
            choices={PERM_CHOICES}
            value={perm}
            disabled={disabled}
            busyId={savingKey === 'permission_mode' ? perm : undefined}
            onPick={(id) => void onPatch({ permission_mode: id })}
          />
        </SettingRow>
        <SettingRow label="记住工具审批" code="remember_tool_approvals" hint="审批条显示「始终允许」选项">
          <ToggleTabs
            on={remember}
            busy={savingKey === 'remember_tool_approvals'}
            disabled={disabled}
            title="审批条显示「始终允许」选项"
            onClick={() => void onPatch({ remember_tool_approvals: !remember })}
          />
        </SettingRow>
        <SettingRow
          label="审批默认选项"
          code="default_selected_permission"
          hint="仅控制审批条的初始选中项，仍需手动确认。"
          stackOnMobile
        >
          <ChoiceTabs
            ariaLabel="审批默认选项"
            choices={DEFAULT_SELECTED_PERMISSION_UI}
            value={defaultSelectedPermission}
            onPick={(id) => {
              saveDefaultSelectedPermission(id)
              setDefaultSelectedPermission(id)
            }}
          />
        </SettingRow>
      </SettingsGroup>}
      {extensionGranted(currentRuntime(view), 'catalog.changes') && <SettingsGroup title="代码审查">
        <SettingRow label="补丁跟踪" code="hunk_tracker_mode" hint="重启 Grok 后生效。可在 Git 变更中查看本会话的改动。" stackOnMobile>
          <ChoiceTabs ariaLabel="补丁跟踪" choices={TRACKING_CHOICES} value={mode} disabled={disabled}
            busyId={savingKey === 'hunk_tracker_mode' ? mode : undefined}
            onPick={id => void onPatch({ hunk_tracker_mode: id })} />
        </SettingRow>
      </SettingsGroup>}
    </>
  )
}
