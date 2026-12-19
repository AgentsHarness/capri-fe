import { usePane } from '../../../hooks/usePane'
import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { RuntimeInfo } from '../../../api/rpc/runtimes'
import type { ModeOption } from '../../../api/types/session.payloads.generated'
import type { ModelOption } from '../../../api/types'
import { effortWeight, formatEffortLabel, resolveEffort } from '../../../lib/modelEffort'
import { setAgentDefaults, useAgentDefaults } from '../../../store/agentDefaults'
import { usePins } from '../../../store/historyPins'
import { extensionGranted } from '../../../store/chat/runtimes'
import { catalogOptions } from '../../../store/chat/modelCatalog'
import { modelTitle } from '../../../store/chat/model'
import { permissionPresetLabel } from '../../../store/chat/modeView'
import { PERMISSION_OPTIONS } from '../../composer/useModeMenu'
import { AgentIcon } from '../../ui/AgentIcon'
import { SettingRow, SettingsGroup, settingSelectClass } from './SettingsRows'

export function AgentDefaults({ agents }: { agents: RuntimeInfo[] }) {
  const { transport, useChatStore } = usePane()
  const hostId = useChatStore(state => state.hostId)
  const hub = useChatStore(state => state.mode === 'hub' && !state.guestIdentity)
  const sync = usePins(state => state.defaultsSync)
  const [expanded, setExpanded] = useState<string>()
  if (!hostId) return null
  if (!hub || !transport.prefsOrigin?.()) {
    return <SettingsGroup title="新对话默认值" hint="连接 Hub 后可设置，不在浏览器保存">{null}</SettingsGroup>
  }
  const hint = sync === 'saving' ? '正在保存到 Hub…'
    : sync === 'retry' ? '尚未保存到 Hub，正在重试' : '保存在 Hub，按 Host 和 Agent 跨端同步'
  return (
    <SettingsGroup title="新对话默认值" hint={hint}>
      {agents.map(agent => {
        const open = expanded === agent.id
        return (
          <div key={hostId + ':' + agent.id}>
            <button type="button" aria-expanded={open} onClick={() => setExpanded(open ? undefined : agent.id)}
              className="flex w-full items-center gap-2 rounded px-3 py-2.5 text-left text-[13px] text-gn-fg hover:bg-gn-bg-highlight sm:px-4">
              <AgentIcon id={agent.id} />{agent.name || agent.id}
              <ChevronRight size={14} className={'ml-auto text-gn-muted ' + (open ? 'rotate-90' : '')} />
            </button>
            {open && <DefaultFields hostId={hostId} agent={agent} />}
          </div>
        )
      })}
    </SettingsGroup>
  )
}

const grokModes = PERMISSION_OPTIONS.map(option => ({
  value: option.id, name: option.label, description: option.desc, unrestricted: option.id === 'always-approve',
}))

function DefaultFields({ hostId, agent }: { hostId: string; agent: RuntimeInfo }) {
  const { transport } = usePane()
  const { id, capabilities } = agent
  const defaults = useAgentDefaults(hostId, id)
  const native = capabilities.sessionModes === true
  const grok = extensionGranted(agent, 'grok.mode')
  const preview = capabilities.modelPreview && capabilities.modelSwitch
  const [modes, setModes] = useState<ModeOption[]>()
  const [models, setModels] = useState<ModelOption[]>()
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    if (native) void transport.runtimeModes(id).then(result => {
      if (active) setModes(result.options)
    }, () => { if (active) setModes([]) })
    if (preview) void transport.runtimeModels(id).then(data => {
      if (active) setModels(catalogOptions(data).filter(row => row.available !== false))
    }, () => { if (active) setModels([]) })
    return () => { active = false }
  }, [transport, id, native, preview, retry])
  const permissions = grok ? grokModes : modes
  const selected = permissions?.find(row => row.value === defaults?.permission)
  const model = models?.find(row => row.modelId === defaults?.modelId)
  const choices = models?.flatMap(row => {
    const title = modelTitle(models, row)
    const levels = capabilities.reasoningEffort ? row.reasoningEfforts : undefined
    const sorted = levels?.length ? [...levels].sort((left, right) => effortWeight(left) - effortWeight(right)) : [undefined]
    return sorted.map(level => ({
      value: JSON.stringify([row.modelId, level?.value]),
      label: level ? `${title} · ${formatEffortLabel(level)}` : title,
      modelId: row.modelId, reasoningEffort: level?.value,
    }))
  })
  const effort = resolveEffort(model?.reasoningEfforts, defaults?.reasoningEffort)?.value ?? defaults?.reasoningEffort
  const selectedModel = defaults?.modelId ? JSON.stringify([defaults.modelId, effort]) : ''
  const missing = !!selectedModel && !choices?.some(row => row.value === selectedModel)
  const saveModel = (value: string) => {
    const choice = choices?.find(row => row.value === value)
    setAgentDefaults(hostId, id, choice
      ? { modelId: choice.modelId, reasoningEffort: choice.reasoningEffort } : { modelId: undefined })
  }
  const save = (permission: string) => {
    const option = permissions?.find(row => row.value === permission)
    if (option?.unrestricted && !window.confirm('将 ' + agent.name + ' 的新对话默认设为「' + option.name + '」？该设置将通过 Hub 同步到其他设备。' + (option.description ?? ''))) return
    setAgentDefaults(hostId, id, { permission: permission || undefined })
  }
  return (
    <>
      {(native || grok || defaults?.permission) && (
        <SettingRow label="默认权限" hint={selected?.description} stackOnMobile>
          <select aria-label="默认权限" className={settingSelectClass} value={defaults?.permission ?? ''}
            onChange={event => save(event.target.value)}>
            <option value="">{permissions || !native ? '跟随 Agent' : '读取权限…'}</option>
            {defaults?.permission && !selected && <option disabled value={defaults.permission}>{defaults.permission}</option>}
            {permissions?.map(row => <option key={row.value} value={row.value}>{permissionPresetLabel(row.value, row.name)}</option>)}
          </select>
        </SettingRow>
      )}
      {(preview || defaults?.modelId) && (
        <SettingRow label="默认模型与思考强度" stackOnMobile
          hint={missing && (models?.length || !preview) ? '组合已不可用，请重新选择。新对话将跟随 Agent。' : undefined}>
          <select aria-label="默认模型与思考强度" className={settingSelectClass} value={selectedModel}
            onChange={event => saveModel(event.target.value)}>
            <option value="">{models || !preview ? '自动选择' : '读取模型…'}</option>
            {missing && (
              <option disabled value={selectedModel}>{[defaults?.modelId, effort].filter(Boolean).join(' · ')}</option>
            )}
            {choices?.map(row => <option key={row.value} value={row.value}>{row.label}</option>)}
          </select>
        </SettingRow>
      )}
      {(modes?.length === 0 || models?.length === 0) && (
        <button type="button" className="px-4 py-2 text-xs text-gn-cyan" onClick={() => {
          setModes(undefined)
          setModels(undefined)
          setRetry(value => value + 1)
        }}>部分选项未加载，点击重试</button>
      )}
    </>
  )
}
