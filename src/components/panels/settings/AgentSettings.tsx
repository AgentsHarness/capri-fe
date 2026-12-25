import { usePane } from '../../../hooks/usePane'
import { useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { RuntimeInfo } from '../../../api/rpc/runtimes'
import { extensionScope, feature, settingsView } from '../../../store/chat/extensions'
import { currentRuntime } from '../../../store/chat/runtimes'
import { useFePrefs } from '../../../store/historyPins'
import { CustomModelsPanel } from '../models/CustomModelsPanel'
import { AgentIcon } from '../../ui/AgentIcon'
import { ModelSettingsTarget } from '../models/useModelAccess'
import { NativeSettings } from './NativeSettings'
import { SettingRow, settingSelectClass, ToggleTabs } from './SettingsRows'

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
  const codex = runtimeId === 'codex'
  const prediction = useFePrefs(s => s.fePrefs.codexPrediction !== false)
  const setFePrefs = useFePrefs(s => s.setFePrefs)
  const [customOpen, setCustomOpen] = useState(false)
  const modelTarget = useMemo(() => ({ runtimeId }), [runtimeId])

  if (!codex && !native && !customModels) {
    return <div className="px-4 py-5 text-center text-[12px] text-gn-muted">此 Agent 暂无可配置的选项</div>
  }
  return (
    <>
      {codex && (
        <SettingRow label="Codex 输入预测" hint="每次预测会额外请求一次模型。按 Tab、→ 或 Enter 填入草稿。">
          <ToggleTabs on={prediction} title="Codex 输入预测" onClick={() => setFePrefs({ codexPrediction: !prediction })} />
        </SettingRow>
      )}
      {native && <NativeSettings runtimeId={runtimeId} scope={scope} />}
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
