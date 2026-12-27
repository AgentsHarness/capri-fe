import { usePane } from '../../../hooks/usePane'
import { useEffect, useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { RuntimeInfo } from '../../../api/rpc/runtimes'
import type { RuntimeSettingsData } from '../../../api/types/extensions'
import { extensionScope, feature, settingsView } from '../../../store/chat/extensions'
import { currentRuntime } from '../../../store/chat/runtimes'
import { useFePrefs } from '../../../store/historyPins'
import { CustomModelsPanel } from '../models/CustomModelsPanel'
import { AgentIcon } from '../../ui/AgentIcon'
import { ModelSettingsTarget } from '../models/useModelAccess'
import { NativeSettings } from './NativeSettings'
import { SettingRow, SettingsGroup, settingSelectClass, ToggleTabs } from './SettingsRows'

export function AgentSettings({ agents, selectedId, onSelect }: {
  agents: RuntimeInfo[]
  selectedId?: string
  onSelect: (id: string) => void
}) {
  const { useChatStore } = usePane()
  const active = useChatStore(currentRuntime)
  const agent = agents.find(item => item.id === selectedId) ?? active ?? agents[0]
  const scope = useChatStore(s => extensionScope(settingsView(s, agent.id)))
  return (
    <section>
      <SettingRow label="设置对象">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <AgentIcon id={agent.id} />
          <select
            aria-label="选择 Agent"
            className={settingSelectClass + ' min-w-0'}
            value={agent.id}
            onChange={event => onSelect(event.target.value)}
          >
            {agents.map(item => <option key={item.id} value={item.id}>{item.name || item.id}</option>)}
          </select>
        </span>
      </SettingRow>
      <AgentPreferences key={scope} scope={scope} runtimeId={agent.id} />
    </section>
  )
}

type Target = { scope: string; runtimeId: string }

function AgentPreferences({ scope, runtimeId }: Target) {
  const { useChatStore } = usePane()
  const view = settingsView(useChatStore.getState(), runtimeId)
  const customModels = !!feature(view, 'models')
  const native = !!feature(view, 'settings')
  const runtimeSettings = !!feature(view, 'runtimeSettings')
  const supportsPrediction = currentRuntime(view)?.capabilities.inputPrediction === true
  const prediction = useFePrefs(s => s.fePrefs.codexPrediction !== false)
  const setFePrefs = useFePrefs(s => s.setFePrefs)
  const [customOpen, setCustomOpen] = useState(false)
  const modelTarget = useMemo(() => ({ runtimeId }), [runtimeId])

  if (!supportsPrediction && !native && !runtimeSettings && !customModels) {
    return <div className="px-4 py-5 text-center text-[12px] text-gn-muted">此 Agent 暂无可配置的选项</div>
  }
  return (
    <>
      {supportsPrediction && (
        <SettingRow label="Codex 输入预测" hint="每次预测会额外请求一次模型。按 Tab、→ 或 Enter 填入草稿。">
          <ToggleTabs on={prediction} title="Codex 输入预测" onClick={() => setFePrefs({ codexPrediction: !prediction })} />
        </SettingRow>
      )}
      {native && <NativeSettings runtimeId={runtimeId} scope={scope} />}
      {runtimeSettings && <CatalogSettingsView runtimeId={runtimeId} />}
      {customModels && (
        <div className="border-t border-gn-prompt-border/50">
          <button
            type="button"
            aria-expanded={customOpen}
            className="flex w-full items-center gap-1 px-3 py-3 text-left text-[13px] text-gn-fg hover:bg-gn-bg-highlight sm:px-4 sm:py-2.5 sm:text-[12px]"
            onClick={() => setCustomOpen(open => !open)}
          >
            <ChevronRight size={13} aria-hidden className={customOpen ? 'rotate-90' : ''} />
            自定义模型
          </button>
          {customOpen && (
            <ModelSettingsTarget.Provider value={modelTarget}>
              <CustomModelsPanel />
            </ModelSettingsTarget.Provider>
          )}
        </div>
      )}
    </>
  )
}

function CatalogSettingsView({ runtimeId }: { runtimeId: string }) {
  const { useChatStore } = usePane()
  const [data, setData] = useState<RuntimeSettingsData>()
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const slot = feature(settingsView(useChatStore.getState(), runtimeId), 'runtimeSettings')
    if (!slot) return
    let alive = true
    setError(undefined)
    void slot.read().then(res => {
      if (alive) setData(res)
    }).catch((e: unknown) => {
      if (alive) setError(e instanceof Error ? e.message : String(e))
    })
    return () => { alive = false }
  }, [useChatStore, runtimeId, attempt])

  if (error) {
    return (
      <div className="px-4 py-4 text-center">
        <div className="text-[12px] text-gn-red">{error}</div>
        <button
          type="button"
          onClick={() => setAttempt(n => n + 1)}
          className="mt-2 rounded px-3 py-1 text-[11px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
        >
          重试
        </button>
      </div>
    )
  }
  if (!data) return <div className="px-4 py-5 text-center text-[12px] text-gn-muted">加载设置…</div>
  if (data.sections.length === 0) {
    return <div className="px-4 py-5 text-center text-[12px] text-gn-muted">暂无本地配置</div>
  }
  return (
    <>
      {data.source && (
        <div className="flex items-center gap-2 border-b border-gn-prompt-border/50 px-4 py-1.5 text-[11px] text-gn-muted">
          <span className="truncate font-mono">{data.source}</span>
          {data.readonly && <span className="shrink-0 rounded border border-gn-prompt-border px-1 text-[10px]">只读</span>}
        </div>
      )}
      {data.sections.map((section, idx) => (
        <SettingsGroup key={section.title || idx} title={section.title}>
          {section.items.map(item => (
            <SettingRow key={item.key} label={item.label}>
              <span className="font-mono text-[11.5px] text-gn-fg2">
                {typeof item.value === 'boolean' ? (item.value ? '开启' : '关闭') : String(item.value)}
              </span>
            </SettingRow>
          ))}
        </SettingsGroup>
      ))}
    </>
  )
}
