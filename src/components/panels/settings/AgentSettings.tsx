import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { ChevronRight } from 'lucide-react'
import { transport } from '../../../api/client'
import type { RuntimeInfo, RuntimeModels } from '../../../api/rpc/runtimes'
import { useChatStore } from '../../../store/chat'
import { extensionScope, feature, settingsView } from '../../../store/chat/extensions'
import { contextWindowOptions, formatContextWindow, modelTitle } from '../../../store/chat/model'
import { applyCatalog, catalogOptions, modelAccess, validChoice } from '../../../store/chat/modelCatalog'
import {
  currentRuntime,
  onRuntimeFollowUpChange,
  queueCapabilities,
  runtimeDefault,
  runtimeFollowUp,
  setRuntimeDefault,
  setRuntimeFollowUp,
} from '../../../store/chat/runtimes'
import { CustomModelsPanel } from '../models/CustomModelsPanel'
import { AgentIcon } from '../../ui/AgentIcon'
import { ModelSettingsTarget } from '../models/useModelAccess'
import { NativeSettings } from './NativeSettings'
import { FollowUpRow, SettingRow, SettingsGroup, settingSelectClass } from './SettingsRows'

export function AgentSettings({ agents, selectedId, onSelect }: {
  agents: RuntimeInfo[]
  selectedId?: string
  onSelect: (id: string) => void
}) {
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
  const view = settingsView(useChatStore.getState(), runtimeId)
  const models = modelAccess(view)
  const queue = queueCapabilities(view)
  const native = !!feature(view, 'settings')
  const browserModel = models.preference && (models.preview || !!runtimeDefault(view.hostId, runtimeId))
  const browserFollowUp = queue.toggle && !queue.nativePreference
  const followUp = useSyncExternalStore(onRuntimeFollowUpChange, () => runtimeFollowUp(view))
  const [customOpen, setCustomOpen] = useState(false)
  const [revision, setRevision] = useState(0)
  const modelTarget = useMemo(() => ({
    runtimeId,
    onChange: () => setRevision(n => n + 1),
  }), [runtimeId])

  if (!native && !browserModel && !browserFollowUp && !models.config) {
    return <div className="px-4 py-5 text-center text-[12px] text-gn-muted">此 Agent 暂无可配置的选项</div>
  }
  return (
    <>
      {browserModel && (
        <BrowserModelSettings
          key={revision}
          scope={scope}
          runtimeId={runtimeId}
          refresh={modelTarget.onChange}
        />
      )}
      {browserFollowUp && (
        <FollowUpRow
          value={followUp}
          onPick={next => {
            const target = settingsView(useChatStore.getState(), runtimeId)
            if (scope !== extensionScope(target)) return
            setRuntimeFollowUp(target, next)
          }}
        />
      )}
      {native && <NativeSettings runtimeId={runtimeId} scope={scope} />}
      {models.config && (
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

function BrowserModelSettings({ scope, runtimeId, refresh }: Target & { refresh: () => void }) {
  const view = settingsView(useChatStore.getState(), runtimeId)
  const { preview, effort } = modelAccess(view)
  const [saved, setSaved] = useState(() => runtimeDefault(view.hostId, runtimeId))
  const [catalog, setCatalog] = useState<RuntimeModels>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (!preview) return
    let alive = true
    void transport.runtimeModels(runtimeId).then(data => {
      if (alive) setCatalog(data)
    }).catch((e: unknown) => {
      if (alive) setError(e instanceof Error ? e.message : String(e))
    })
    return () => { alive = false }
  }, [preview, runtimeId])

  const models = useMemo(() => catalog ? catalogOptions(catalog).filter(row => row.available !== false) : [], [catalog])
  const current = models.find(row => row.modelId === saved?.modelId)
  const efforts = effort ? current?.reasoningEfforts : undefined
  const windows = contextWindowOptions(current)
  const selectedEffort = efforts?.find(option => option.value === saved?.reasoningEffort)?.value
  const selectedWindow = windows.find(size => size === saved?.contextWindow)
  const save = (choice?: typeof saved) => {
    const live = useChatStore.getState()
    const target = settingsView(live, runtimeId)
    if (!target.hostId || scope !== extensionScope(target) || !modelAccess(target).preference) return
    if (choice && (!preview || !validChoice(models, choice))) return
    setRuntimeDefault(target.hostId, runtimeId, choice)
    setSaved(choice)
    if (!preview) refresh()
    // Only an empty composer following this default should reflect the new preview.
    if (live.sessionId || live.pendingModel || live.newSessionPending || live.historyLoading || currentRuntime(live)?.id !== runtimeId) return
    if (catalog) applyCatalog(live, useChatStore.setState, catalog)
    else if (!choice) {
      useChatStore.setState({ modelCatalogScope: undefined, currentModelId: undefined, modelName: undefined, reasoningEffort: undefined })
    }
  }

  return (
    <SettingsGroup title="新会话">
      <SettingRow label="默认模型" hint="仅对当前浏览器和设备生效。" stackOnMobile>
        {models.length > 0 ? (
          <select
            aria-label="浏览器默认模型"
            className={settingSelectClass}
            value={saved?.modelId ?? ''}
            onChange={event => save({ modelId: event.target.value })}
          >
            <option value="" disabled>使用 Agent 默认模型</option>
            {saved && !current && <option value={saved.modelId} disabled>{saved.modelId}（不可用）</option>}
            {models.map(row => <option key={row.modelId} value={row.modelId}>{modelTitle(models, row)}</option>)}
          </select>
        ) : (
          <span className="break-all text-[11px] text-gn-muted">{saved?.modelId || (catalog || error ? '暂无可用模型' : '正在加载模型…')}</span>
        )}
        {saved && (
          <button type="button" aria-label="清除浏览器默认模型" className="p-1 text-[11px] text-gn-fg2 hover:underline" onClick={() => save()}>
            清除
          </button>
        )}
        {preview && !models.length && (catalog || error) && (
          <button type="button" className="p-1 text-[11px] text-gn-fg2 hover:underline" onClick={refresh}>重新加载模型</button>
        )}
        {error && <span className="break-all text-[11px] text-gn-red">{error}</span>}
      </SettingRow>
      {saved && efforts && efforts.length > 0 && (
        <SettingRow label="推理强度">
          <select aria-label="默认推理强度" className={settingSelectClass} value={selectedEffort ?? ''}
            onChange={event => save({ modelId: saved.modelId, reasoningEffort: event.target.value || undefined, contextWindow: selectedWindow })}>
            <option value="">模型默认</option>
            {efforts.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </SettingRow>
      )}
      {saved && windows.length > 0 && (
        <SettingRow label="上下文窗口">
          <select aria-label="默认上下文窗口" className={settingSelectClass} value={selectedWindow ?? ''}
            onChange={event => save({ modelId: saved.modelId, reasoningEffort: selectedEffort, contextWindow: Number(event.target.value) || undefined })}>
            <option value="">模型默认</option>
            {windows.map(size => <option key={size} value={size}>{formatContextWindow(size)}</option>)}
          </select>
        </SettingRow>
      )}
    </SettingsGroup>
  )
}
