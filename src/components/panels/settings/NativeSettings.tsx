import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  TOOL_CALL_DENSITY_CHOICES,
  TOOL_CALL_DENSITY_DEFAULT,
  type SettingsPatch,
  type SettingsPayload,
} from '../../../api/transport'
import { useChatStore } from '../../../store/chat'
import { currentFeature, extensionScope, feature, settingsView } from '../../../store/chat/extensions'
import {
  applyToolDensityFromCache,
  applyLivePermission,
  effectivePermissionLabelFromUi,
  syncDefaultModeFlagsFromUi,
  type PermissionModeLabel,
} from '../../../store/chat/modePersist'
import { currentRuntime, queueCapabilities } from '../../../store/chat/runtimes'
import { applyUiSettings } from '../../../store/settings'
import { pushToast } from '../../../store/toast'
import { ChoiceTabs, FollowUpRow, SettingRow, SettingsGroup, ToggleTabs } from './SettingsRows'

/** 已知 config.toml 表的中文名；其余表按 TOML 路径原样展示。 */
const SECTION_LABELS: Record<string, string> = {
  ui: '界面',
  session: '会话',
  models: '模型',
  cli: 'CLI',
  features: '功能',
  privacy: '隐私',
  subagents: '子代理',
  toolset: '工具',
  compaction: '压缩',
  marketplace: '插件市场',
  mcp_servers: 'MCP',
}

/** 已知表先按 TUI 顺序，其余按路径字母序。 */
const SECTION_ORDER = ['ui', 'session', 'models', 'cli']

type DumpSection = {
  key: string
  label?: string
  rows: [string, unknown][]
}

/** FE-consumed [ui] scalars — edited above, not dumped as raw keys.
 *  `collapsed_edit_blocks` 已退役（编辑行折叠由 tool_call_density 决定），
 *  保留在这里只是为了不把它当只读键重复列出来。 */
const CONSUMED_UI_KEYS = new Set([
  'permission_mode',
  'approval_mode',
  'yolo',
  'collapsed_edit_blocks',
  'page_flip_on_send',
  'remember_tool_approvals',
  'follow_up_behavior',
  'tool_call_density',
])

const PERM_CHOICES: { id: PermissionModeLabel; label: string }[] = [
  { id: 'ask', label: '询问' },
  { id: 'auto', label: '自动' },
  { id: 'always-approve', label: '始终允许' },
]

/** TUI `/density` 五档（`[ui] tool_call_density`）。 */
const DENSITY_CHOICES = TOOL_CALL_DENSITY_CHOICES.map((c) => ({
  id: c.id,
  label: c.label,
}))

const PAGE_FLIP_ROW = {
  key: 'page_flip_on_send',
  label: '发送后翻页',
  hint: '发出 prompt 后把它钉到视口顶部',
} as const

export function NativeSettings({ runtimeId, scope }: { runtimeId: string; scope: string }) {
  const get = useCallback(() => settingsView(useChatStore.getState(), runtimeId), [runtimeId])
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
      applyToolDensityFromCache(useChatStore.setState)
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
  const queue = queueCapabilities(view)
  const disabled = !feature(view, 'updateSettings') || loading || !!savingKey
  const ui = data.ui
  const perm = effectivePermissionLabelFromUi(ui)
  const remember = ui?.remember_tool_approvals === true
  const pageFlipOnSend = ui?.page_flip_on_send !== false
  const density =
    TOOL_CALL_DENSITY_CHOICES.find((c) => c.id === ui?.tool_call_density)?.id ??
    TOOL_CALL_DENSITY_DEFAULT
  const densityDesc =
    TOOL_CALL_DENSITY_CHOICES.find((c) => c.id === density)?.desc ?? ''
  return (
    <>
      {queue.toggle && queue.nativePreference && (
        <FollowUpRow
          value={ui?.follow_up_behavior === 'steer' ? 'steer' : 'queue'}
          disabled={disabled}
          busy={savingKey === 'follow_up_behavior'}
          onPick={id => void onPatch({ follow_up_behavior: id })}
        />
      )}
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
      </SettingsGroup>}
      <SettingsGroup title="提问卡片">
        <AskTimeoutRows
          toolset={data.toolset}
          savingKey={savingKey}
          disabled={disabled}
          onPatch={onPatch}
        />
      </SettingsGroup>
      <SettingsGroup title="外观与显示">
        <SettingRow
          label="工具调用密度"
          code="tool_call_density"
          hint={`滚动区里每条工具调用显示多少、怎么分组。${densityDesc}`}
          stackOnMobile
        >
          <ChoiceTabs
            ariaLabel="工具调用密度"
            choices={DENSITY_CHOICES}
            value={density}
            disabled={disabled}
            busyId={savingKey === 'tool_call_density' ? density : undefined}
            onPick={(id) => void onPatch({ tool_call_density: id })}
          />
        </SettingRow>
        <SettingRow
          label={PAGE_FLIP_ROW.label}
          code={PAGE_FLIP_ROW.key}
          hint={PAGE_FLIP_ROW.hint}
        >
          <ToggleTabs
            on={pageFlipOnSend}
            busy={savingKey === PAGE_FLIP_ROW.key}
            disabled={disabled}
            title={PAGE_FLIP_ROW.hint}
            onClick={() => void onPatch({ page_flip_on_send: !pageFlipOnSend })}
          />
        </SettingRow>
      </SettingsGroup>
      <ConfigDump data={data} />
    </>
  )
}

/** `[toolset.ask_user_question]` timeout pair — TUI「Ask-Question timeout」。
 *  提示如实标注：agent 只在会话启动（agent build）时解析这两个键，改
 *  动只影响新会话。secs 缺省 = agent 默认 1800（30 分钟）。 */
const ASK_TIMEOUT_SECS_MAX = 86400

function AskTimeoutRows({
  toolset,
  savingKey,
  disabled,
  onPatch,
}: {
  toolset?: SettingsPayload['toolset']
  savingKey?: string
  disabled: boolean
  onPatch: (patch: SettingsPatch) => Promise<void>
}) {
  const aq = toolset?.ask_user_question
  // 缺省与 agent 侧 DEFAULT_ASK_USER_QUESTION_TIMEOUT_ENABLED 一致。
  const on = aq?.timeout_enabled !== false
  const secs = aq?.timeout_secs
  const busy = savingKey === 'toolset'
  const [draft, setDraft] = useState('')

  const commitSecs = () => {
    const n = Number(draft)
    if (!Number.isInteger(n) || n < 1 || n > ASK_TIMEOUT_SECS_MAX) {
      setDraft('') // 非法输入不提交，回退显示当前值
      return
    }
    setDraft('')
    void onPatch({ toolset: { ask_user_question: { timeout_secs: n } } })
  }

  return (
    <>
      <SettingRow
        label="提问超时"
        code="toolset.ask_user_question.timeout_enabled"
        hint="开：提问超时自动放弃，agent 继续（默认开）· 只影响新会话。"
      >
        <ToggleTabs
          on={on}
          busy={busy}
          disabled={disabled}
          title="提问卡片超时是否武装；关 = 一直等答案"
          onClick={() =>
            void onPatch({
              toolset: { ask_user_question: { timeout_enabled: !on } },
            })
          }
        />
      </SettingRow>
      <SettingRow
        label="超时秒数"
        code="toolset.ask_user_question.timeout_secs"
        hint={`超时秒数（1–${ASK_TIMEOUT_SECS_MAX}，Enter / 失焦生效）· 只影响新会话。`}
      >
        <input
          type="number"
          min={1}
          max={ASK_TIMEOUT_SECS_MAX}
          inputMode="numeric"
          disabled={disabled}
          value={draft || (secs !== undefined ? String(secs) : '')}
          placeholder="1800"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitSecs}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commitSecs()
            }
          }}
          className="w-28 rounded border border-gn-prompt-border bg-gn-bg-dark px-2 py-1 text-[12px] text-gn-fg outline-none placeholder:text-gn-gray focus:border-gn-magenta/50 sm:w-32"
        />
      </SettingRow>
    </>
  )
}

function ConfigDump({ data }: { data: SettingsPayload }) {
  const dumpSections = useMemo((): DumpSection[] => {
    const out: DumpSection[] = []
    for (const [key, group] of Object.entries(data)) {
      if (group == null || typeof group !== 'object' || Array.isArray(group)) continue
      const rows = Object.entries(group as Record<string, unknown>)
        .filter(
          ([k]) =>
            (key !== 'ui' || !CONSUMED_UI_KEYS.has(k)) &&
            !(key === 'toolset' && k === 'ask_user_question'),
        )
        .sort(([a], [b]) => a.localeCompare(b))
      if (rows.length > 0) out.push({ key, label: SECTION_LABELS[key], rows })
    }
    const rank = (k: string) => {
      const i = SECTION_ORDER.indexOf(k)
      return i === -1 ? SECTION_ORDER.length : i
    }
    out.sort((a, b) => rank(a.key) - rank(b.key) || a.key.localeCompare(b.key))
    return out
  }, [data])

  if (!dumpSections.length) return null
  return (
    <details className="border-t border-gn-prompt-border/50 pb-1">
      <summary className="cursor-pointer px-3 py-3 text-[13px] text-gn-fg hover:bg-gn-bg-highlight sm:px-4 sm:py-2.5 sm:text-[12px]">
        Host 配置（只读）<span className="ml-1 text-[10.5px] text-gn-gutter">config.toml</span>
      </summary>
      {dumpSections.map((g) => (
        <div
          key={g.key}
          className="border-b border-gn-prompt-border/40 py-1 last:border-b-0"
        >
          <div className="px-4 pt-1 pb-0.5 font-mono text-[10.5px] tracking-wide text-gn-fg2">
            [{g.key}]
            {g.label ? (
              <span className="ml-1.5 font-ui text-gn-fg2">{g.label}</span>
            ) : null}
            <span className="ml-1.5 tabular-nums text-gn-muted">{g.rows.length}</span>
          </div>
          {g.rows.map(([k, v]) => (
            <SettingRow key={k} label={k}>
              <SettingValue value={v} />
            </SettingRow>
          ))}
        </div>
      ))}
    </details>
  )
}

/**
 * One setting value: booleans render as a switch-style read-only badge
 * (on = green, off = gray); objects/arrays collapse to JSON; scalars as
 * plain text. Remaining dump rows stay read-only.
 */
function SettingValue({ value }: { value: unknown }) {
  if (typeof value === 'boolean') {
    return (
      <span
        className={`inline-flex items-center gap-1.5 rounded px-2 py-px text-[10.5px] ${
          value ? 'bg-gn-bg-highlight text-gn-green' : 'text-gn-muted'
        }`}
        title={value ? 'on（只读）' : 'off（只读）'}
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${value ? 'bg-gn-green' : 'bg-gn-gutter'}`}
        />
        {value ? 'on' : 'off'}
      </span>
    )
  }
  if (typeof value === 'string' || typeof value === 'number') {
    return (
      <span className="break-all text-right font-mono text-[11.5px] text-gn-fg">
        {String(value)}
      </span>
    )
  }
  if (value == null) {
    return <span className="text-[11.5px] text-gn-gutter">—</span>
  }
  let text: string
  try {
    text = JSON.stringify(value)
  } catch {
    text = String(value)
  }
  return (
    <span
      className="break-all text-right font-mono text-[11px] text-gn-fg2"
      title={text}
    >
      {text}
    </span>
  )
}
