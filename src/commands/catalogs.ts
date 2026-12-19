import { paneService } from '../store/paneScope'
import { uiFor } from '../store/ui'
import { chatFor } from '../store/chat/store'
import type { SlashCommand } from './registry'

export type AgentsTab = 'agents' | 'personas'

export const catalogsFor = paneService((pane) => {
  const { useChatStore } = chatFor(pane)
  const { useUiStore } = uiFor(pane)

  let opener: ((tab: AgentsTab) => void) | null = null
  function registerAgentsOpener(fn: (tab: AgentsTab) => void) {
    opener = fn
  }
  function openAgentsModal(tab: AgentsTab) {
    opener?.(tab)
  }

  let mcpPanelOpener: (() => void) | null = null
  function registerMcpPanelOpener(fn: (() => void) | null): void {
    mcpPanelOpener = fn
  }

  function openMcpCatalog() {
    mcpPanelOpener?.()
  }

  const catalogCommands: SlashCommand[] = [
    ...(['codex', 'dsh', 'pi'] as const).flatMap((id): SlashCommand[] => [
      {
        name: 'mcps', aliases: id === 'pi' ? [] : ['mcp'], description: '查看会话中的 MCP 服务、工具和资源',
        extension: { key: `${id}.mcp`, when: 'session' }, run: openMcpCatalog,
      },
      {
        name: 'plugins', description: '浏览已安装的插件',
        extension: { key: `${id}.plugins`, when: 'session' }, run: () => useChatStore.getState().openExtensions('plugins'),
      },
    ]),
    {
      name: 'skills', description: '浏览和调用当前会话的技能',
      extension: { key: 'pi.skills', when: 'session' }, run: () => useChatStore.getState().openExtensions('skills'),
    },
    {
      name: 'memory', description: '查看或管理 Codex 记忆',
      extension: { key: 'codex.memory', when: 'session' }, run: () => useUiStore.getState().openOverlay({ kind: 'session-info', memory: true }),
    },
    {
      name: 'skills', description: '浏览和调用当前会话的技能',
      extension: { key: 'codex.skills', when: 'session' }, run: () => useChatStore.getState().openExtensions('skills'),
    },
    {
      name: 'hooks', description: '查看当前会话的 Hooks 和信任状态',
      extension: { key: 'codex.hooks', when: 'session' }, run: () => useChatStore.getState().openExtensions('hooks'),
    },
    {
      name: 'agents', aliases: ['config-agents'], description: '浏览 Agent 预设和可用的子代理',
      extension: { key: 'dsh.agents', when: 'session' }, run: () => openAgentsModal('agents'),
    },
    {
      name: 'workflows', aliases: ['workflow'], description: '查看当前会话的工作流运行记录',
      extension: { key: 'dsh.workflows', when: 'session' }, run: () => useChatStore.getState().openExtensions('workflows'),
    },
  ]

  return { registerAgentsOpener, openAgentsModal, registerMcpPanelOpener, openMcpCatalog, catalogCommands }
})

export const { registerAgentsOpener, openAgentsModal, registerMcpPanelOpener, openMcpCatalog, catalogCommands } = catalogsFor()
