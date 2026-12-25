import { newIdempotencyKey } from '../idempotency'
import type { ExtensionsPayload, McpListServer, McpResourceInfo, TransportCore } from '../transport'
import type { AgentRow, ExtensionHook, WorkflowInfo } from '../types/extensions'
import { SESSION_PATH } from '../types/session.generated'
import type { Target } from '../types/session.payloads.generated'
import type { AgentSkill } from '../types/sessions'
import { isJsonObject, postResult } from './core'
import { publicCommands } from './runtimes'

type Row = Record<string, unknown> & { name: string }

type McpChange = { name: string; enabled: boolean } & (
  | { action: 'toggle' }
  | { action: 'toggleTool'; tool: string }
)

function mcpToggle(runtimeId: string, path: string) {
  return async function (this: TransportCore, target: Target | undefined, change: McpChange) {
    if (!target?.sessionId) throw new Error('请先打开会话')
    return postResult(this, path, { ...change, ...target, runtimeId }, { idempotencyKey: newIdempotencyKey() })
  }
}

function namedRows(input: unknown): Row[] {
  if (!Array.isArray(input) || input.some(item => !isJsonObject(item) || typeof item.name !== 'string' || !item.name.trim())) {
    throw new Error('运行时目录格式错误')
  }
  return input
}

function text(value: unknown) {
  return typeof value === 'string' && value ? value : undefined
}

function parseHooks(raw: unknown) {
  if (!isJsonObject(raw)) throw new Error('Hooks 目录格式错误')
  const hooks: ExtensionHook[] = namedRows(raw.hooks).map(row => ({
    name: row.name, event: text(row.event), handlerType: text(row.handlerType), matcher: text(row.matcher),
    command: text(row.command), source: text(row.source), trustStatus: text(row.trustStatus), pluginId: text(row.pluginId),
    timeoutMs: typeof row.timeoutMs === 'number' ? row.timeoutMs : undefined,
    disabled: row.disabled === true, pinned: row.pinned === true,
  }))
  return { hooks, loadErrors: Array.isArray(raw.loadErrors) ? raw.loadErrors.filter(error => typeof error === 'string') : undefined }
}

function plugins(raw: unknown): ExtensionsPayload {
  return {
    plugins: namedRows(raw).map(item => ({
      name: item.name, source: text(item.source), enabled: typeof item.enabled === 'boolean' ? item.enabled : undefined,
      description: text(item.description), status: text(item.status), version: text(item.version),
    })),
    hooks: [], skills: [],
  }
}

function resources(raw: unknown, field: 'uri' | 'uriTemplate'): McpResourceInfo[] | undefined {
  if (raw == null) return
  return namedRows(raw).map(row => {
    const uri = text(row[field])
    if (!uri) throw new Error('MCP 资源地址格式错误')
    return { name: row.name, description: text(row.description), [field]: uri }
  })
}

function servers(raw: unknown): McpListServer[] {
  return namedRows(raw).map(row => {
    const state = text(row.status)
    const authRequired = state === 'authenticationRequired' || state === 'waiting-authorization'
    const setupRequired = state === 'waiting-credentials'
    const status = authRequired ? 'needs_auth' : setupRequired ? 'setup_required' : state
    return {
      name: row.name, source: text(row.source),
      enabled: state !== 'disabled', status, setupRequired, authRequired,
      tools: namedRows(row.tools).map(tool => ({
        name: tool.name, description: text(tool.description),
        enabled: typeof tool.enabled === 'boolean' ? tool.enabled : undefined,
        inputSchema: isJsonObject(tool.inputSchema) ? tool.inputSchema : undefined,
      })),
      toolCount: typeof row.toolCount === 'number' ? row.toolCount : undefined,
      resources: resources(row.resources, 'uri'), resourceTemplates: resources(row.resourceTemplates, 'uriTemplate'),
      resourceError: text(row.resourceError), toolsError: text(row.toolsError),
    }
  })
}

export const codexCatalogRpc = {
  changeMcp: mcpToggle('codex', SESSION_PATH.CodexMcpManage),

  async changeHook(this: TransportCore, sessionId: string, hook?: ExtensionHook) {
    const change = hook ? { action: 'toggle', name: hook.name, enabled: hook.disabled === true } : { action: 'reload' }
    return postResult(this, SESSION_PATH.CodexHooksManage, { sessionId, runtimeId: 'codex', ...change }, {
      idempotencyKey: newIdempotencyKey(),
    })
  },
  async skillsList(this: TransportCore, target: Target): Promise<AgentSkill[]> {
    const result = namedRows(await postResult(this, SESSION_PATH.CodexSkills, { ...target, runtimeId: 'codex' }))
    const rows = publicCommands(result)
    if (rows.length !== result.length || rows.some(row => !row.id || row.source !== 'skill' || row.enabled === undefined)) {
      throw new Error('Codex 技能标识不完整')
    }
    const seen = new Set<string>()
    const duplicates = new Set<string>()
    for (const row of rows) {
      const name = row.name.toLowerCase()
      if (seen.has(name)) duplicates.add(name)
      seen.add(name)
    }
    return rows.map(({ name, id, enabled, scope, description, qualifiedName }) => ({
      name, id, enabled, scope, description, userInvocable: true,
      qualifiedName: duplicates.has(name.toLowerCase()) ? qualifiedName : undefined,
    }))
  },

  async toggleSkill(this: TransportCore, params: Target & { name: string; enabled: boolean; id?: string }) {
    if (!params.id) throw new Error('缺少技能标识')
    const result = await postResult(this, SESSION_PATH.CodexSkillToggle, { ...params, runtimeId: 'codex' }, {
      idempotencyKey: newIdempotencyKey(),
    })
    if (!isJsonObject(result) || result.enabled !== params.enabled) throw new Error('Codex 未确认技能启用状态')
  },

  async hooksList(this: TransportCore, target: Target) {
    return parseHooks(await postResult(this, SESSION_PATH.CodexHooks, { ...target, runtimeId: 'codex' }))
  },

  async pluginsList(this: TransportCore, target: Target) {
    return plugins(await postResult(this, SESSION_PATH.CodexPlugins, { ...target, runtimeId: 'codex' }))
  },

  async mcpList(this: TransportCore, target: Target) {
    return servers(await postResult(this, SESSION_PATH.CodexMcp, { ...target, runtimeId: 'codex' }))
  },
}

export const dshCatalogRpc = {
  changeMcp: mcpToggle('dsh', SESSION_PATH.DSHMcpManage),

  async mcpList(this: TransportCore, target: Target) {
    return servers(await postResult(this, SESSION_PATH.DSHMcp, { ...target, runtimeId: 'dsh' }))
  },

  async pluginsList(this: TransportCore, target: Target) {
    return plugins(await postResult(this, SESSION_PATH.DSHPlugins, { ...target, runtimeId: 'dsh' }))
  },

  async agentsList(this: TransportCore, target: Target): Promise<AgentRow[]> {
    const rows = namedRows(await postResult(this, SESSION_PATH.DSHAgents, { ...target, runtimeId: 'dsh' }))
    return rows.map(row => ({
      name: row.name, scope: text(row.scope) ?? 'preset', description: text(row.description) ?? '',
      active: row.active === true, isDefault: row.isDefault === true, enabled: row.enabled === true,
      tools: text(row.toolName) ? [String(row.toolName)] : [], toolsDeclared: !!text(row.toolName),
      model: '', promptMode: '', builtin: false, disallowedTools: [], skills: [],
    }))
  },

  async workflowsList(this: TransportCore, target: Target): Promise<WorkflowInfo[]> {
    const rows = namedRows(await postResult(this, SESSION_PATH.DSHWorkflows, { ...target, runtimeId: 'dsh' }))
    return rows.map(row => {
      if (!text(row.runId) || !Array.isArray(row.members)) throw new Error('工作流记录格式错误')
      const members = row.members.map(member => {
        if (!isJsonObject(member) || typeof member.label !== 'string') throw new Error('工作流成员格式错误')
        return { label: member.label, phase: text(member.phase), outcome: text(member.outcome) }
      })
      return { name: row.name, runId: text(row.runId), source: text(row.status) ?? '未结束', members, description: '' }
    })
  },
}

export const piCatalogRpc = {
  changeMcp: mcpToggle('pi', SESSION_PATH.PiMcpManage),

  async mcpList(this: TransportCore, target: Target) {
    return servers(await postResult(this, SESSION_PATH.PiMcp, { ...target, runtimeId: 'pi' }))
  },

  async pluginsList(this: TransportCore, target: Target) {
    return plugins(await postResult(this, SESSION_PATH.PiPlugins, { ...target, runtimeId: 'pi' }))
  },

  async skillsList(this: TransportCore, target: Target): Promise<AgentSkill[]> {
    const rows = namedRows(await postResult(this, SESSION_PATH.PiSkills, { ...target, runtimeId: 'pi' }))
    return publicCommands(rows).filter(row => row.source === 'skill').map(({ name, scope, description, enabled }) => ({
      name, scope, description, enabled, userInvocable: true,
    }))
  },
}

export const agyCatalogRpc = {
  changeMcp: mcpToggle('agy', SESSION_PATH.AGYMcpManage),

  async mcpList(this: TransportCore, target: Target) {
    return servers(await postResult(this, SESSION_PATH.AGYMcp, { ...target, runtimeId: 'agy' }))
  },

  async pluginsList(this: TransportCore, target: Target) {
    return plugins(await postResult(this, SESSION_PATH.AGYPlugins, { ...target, runtimeId: 'agy' }))
  },

  async togglePlugin(this: TransportCore, params: Target & { name: string; enabled: boolean }) {
    const result = await postResult(this, SESSION_PATH.AGYPluginsManage, { action: 'toggle', ...params, runtimeId: 'agy' }, {
      idempotencyKey: newIdempotencyKey(),
    })
    if (!isJsonObject(result) || result.enabled !== params.enabled) throw new Error('Antigravity CLI 未确认插件启用状态')
  },

  async skillsList(this: TransportCore, target: Target): Promise<AgentSkill[]> {
    const rows = namedRows(await postResult(this, SESSION_PATH.AGYSkills, { ...target, runtimeId: 'agy' }))
    return publicCommands(rows).filter(row => row.source === 'skill').map(({ name, scope, description, enabled }) => ({
      name, scope, description, enabled,
    }))
  },

  async hooksList(this: TransportCore, target: Target) {
    return parseHooks(await postResult(this, SESSION_PATH.AGYHooks, { ...target, runtimeId: 'agy' }))
  },
}

export const opencodeCatalogRpc = {
  changeMcp: mcpToggle('opencode', SESSION_PATH.OpenCodeMcpManage),

  async mcpList(this: TransportCore, target: Target) {
    return servers(await postResult(this, SESSION_PATH.OpenCodeMcp, { ...target, runtimeId: 'opencode' }))
  },

  async pluginsList(this: TransportCore, target: Target) {
    return plugins(await postResult(this, SESSION_PATH.OpenCodePlugins, { ...target, runtimeId: 'opencode' }))
  },

  async skillsList(this: TransportCore, target: Target): Promise<AgentSkill[]> {
    const rows = namedRows(await postResult(this, SESSION_PATH.OpenCodeSkills, { ...target, runtimeId: 'opencode' }))
    return publicCommands(rows).filter(row => row.source === 'skill').map(({ name, id, scope, description, enabled }) => ({
      name, id, scope, description, enabled, userInvocable: true,
    }))
  },

  async agentsList(this: TransportCore, target: Target): Promise<AgentRow[]> {
    const rows = namedRows(await postResult(this, SESSION_PATH.OpenCodeAgents, { ...target, runtimeId: 'opencode' }))
    return rows.map(row => ({
      name: row.name, scope: text(row.scope) ?? 'primary', description: text(row.description) ?? '',
      active: row.active === true, isDefault: row.isDefault === true, enabled: row.enabled === true,
      tools: [], toolsDeclared: false, model: '', promptMode: '', builtin: false, disallowedTools: [], skills: [],
    }))
  },
}
