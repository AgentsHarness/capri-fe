import { usePane } from '../../../hooks/usePane'
import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { RuntimeInfo } from '../../../api/rpc/runtimes'
import type { ModeOption } from '../../../api/types/session.payloads.generated'
import type { ModelOption } from '../../../api/types'
import { setAgentDefaults, useAgentDefaults } from '../../../store/agentDefaults'
import { extensionGranted } from '../../../store/chat/runtimes'
import { catalogOptions } from '../../../store/chat/modelCatalog'
import { modelTitle } from '../../../store/chat/model'
import { permissionPresetLabel } from '../../../store/chat/modeView'
import { PERMISSION_OPTIONS } from '../../composer/useModeMenu'
import { AgentIcon } from '../../ui/AgentIcon'
import { SettingRow, SettingsGroup, settingSelectClass } from './SettingsRows'

export function AgentDefaults({ agents }: { agents: RuntimeInfo[] }) {
  const { useChatStore } = usePane()
  const hostId = useChatStore(state => state.hostId)
  const [expanded, setExpanded] = useState<string>()
  if (!hostId) return null
  return (
    <SettingsGroup title="新对话默认值" hint="保存在此浏览器，按 Host 生效">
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
  const save = (permission: string) => {
    const option = permissions?.find(row => row.value === permission)
    if (option?.unrestricted && !window.confirm('将 ' + agent.name + ' 的新对话默认设为「' + option.name + '」？' + (option.description ?? ''))) return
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
        <SettingRow label="默认模型" stackOnMobile>
          <select aria-label="默认模型" className={settingSelectClass} value={defaults?.modelId ?? ''}
            onChange={event => setAgentDefaults(hostId, id, { modelId: event.target.value || undefined })}>
            <option value="">{models || !preview ? '自动选择' : '读取模型…'}</option>
            {defaults?.modelId && !model && <option disabled value={defaults.modelId}>{defaults.modelId}</option>}
            {models?.map(row => <option key={row.modelId} value={row.modelId}>{modelTitle(models, row)}</option>)}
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
