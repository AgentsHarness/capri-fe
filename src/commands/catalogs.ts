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
    {
      name: 'mcps', aliases: ['mcp'], description: '查看 MCP 服务、工具和资源',
      extension: { key: 'catalog.mcp', when: 'catalog' }, run: openMcpCatalog,
    },
    {
      name: 'plugins', description: '浏览已安装的插件',
      extension: { key: 'catalog.plugins', when: 'catalog' }, run: () => useChatStore.getState().openExtensions('plugins'),
    },
    {
      name: 'skills', description: '浏览和调用当前会话的技能',
      extension: { key: 'catalog.skills', when: 'session' }, run: () => useChatStore.getState().openExtensions('skills'),
    },
    {
      name: 'hooks', description: '查看当前会话的 Hooks',
      extension: { key: 'catalog.hooks', when: 'session' }, run: () => useChatStore.getState().openExtensions('hooks'),
    },
    {
      name: 'agents', aliases: ['config-agents'], advanced: true, description: '浏览 Agent 预设和可用的子代理',
      extension: { key: 'catalog.agents', when: 'catalog' }, run: () => openAgentsModal('agents'),
    },
    {
      name: 'workflows', description: '查看当前会话的工作流',
      extension: { key: 'catalog.workflows', when: 'session' }, run: () => useChatStore.getState().openExtensions('workflows'),
    },
    {
      name: 'memory', description: '查看或管理 Codex 记忆',
      extension: { key: 'codex.memory', when: 'session' }, run: () => useUiStore.getState().openOverlay({ kind: 'session-info', memory: true }),
    },
    {
      name: 'view-plan',
      aliases: ['show-plan', 'plan-view'],
      description: '查看当前会话的 plan 正文（弹窗）',
      run: () => {
        const st = useChatStore.getState()
        if (!st.sessionId) {
          st.appendLocalEntry({ kind: 'error', text: '查看失败: 无活动会话' })
          return
        }
        useUiStore.getState().openOverlay({ kind: 'plan-viewer' })
      },
    },
  ]

  return { registerAgentsOpener, openAgentsModal, registerMcpPanelOpener, openMcpCatalog, catalogCommands }
})

export const { registerAgentsOpener, openAgentsModal, registerMcpPanelOpener, openMcpCatalog, catalogCommands } = catalogsFor()
