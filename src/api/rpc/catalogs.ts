import { newIdempotencyKey } from '../idempotency'
import type { ExtensionsPayload, McpListServer, McpResourceInfo, TransportCore } from '../transport'
import type { AgentRow, ExtensionHook, InboxItem, PermissionRule, RuntimePermissionsData, RuntimeSettingsData, SavedPermission, SessionDiffFile, WorkflowInfo } from '../types/extensions'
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
    canToggle: typeof row.canToggle === 'boolean' ? row.canToggle : undefined,
  }))
  return { hooks, loadErrors: Array.isArray(raw.loadErrors) ? raw.loadErrors.filter(error => typeof error === 'string') : undefined }
}

function plugins(raw: unknown): ExtensionsPayload {
  return {
    plugins: namedRows(raw).map(item => ({
      id: text(item.id),
      name: item.name, source: text(item.source), enabled: typeof item.enabled === 'boolean' ? item.enabled : undefined,
      description: text(item.description), status: text(item.status), version: text(item.version),
      canToggle: typeof item.canToggle === 'boolean' ? item.canToggle : undefined,
      updateTarget: text(item.updateTarget),
      outdated: item.outdated === true,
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
    const rawRows = namedRows(await postResult(this, SESSION_PATH.PiSkills, { ...target, runtimeId: 'pi' }))
    const extraByKey = new Map<string, { content?: string; canToggle?: boolean }>()
    for (const row of rawRows) {
      const key = text(row.id) ?? row.name
      extraByKey.set(key, {
        content: text(row.content),
        canToggle: typeof row.canToggle === 'boolean' ? row.canToggle : undefined,
      })
    }
    return publicCommands(rawRows).filter(row => row.source === 'skill').map(({ name, id, scope, description, enabled }) => {
      const extra = extraByKey.get(id ?? name)
      return {
        name, id, scope, description, enabled, userInvocable: true,
        content: extra?.content,
        canToggle: extra?.canToggle,
      }
    })
  },

  async toggleSkill(this: TransportCore, params: Target & { name: string; enabled: boolean; id?: string }) {
    const result = await postResult(this, SESSION_PATH.PiPackagesManage, {
      action: 'toggle', kind: 'skills', path: params.id, name: params.name, enabled: params.enabled,
      reload: true, sessionId: params.sessionId, cwd: params.cwd, runtimeId: 'pi',
    }, { idempotencyKey: newIdempotencyKey() })
    if (!isJsonObject(result) || result.enabled !== params.enabled) throw new Error('Pi 未确认技能启用状态')
  },

  async togglePlugin(this: TransportCore, params: Target & { name: string; enabled: boolean; id?: string }) {
    const result = await postResult(this, SESSION_PATH.PiPackagesManage, {
      action: 'toggle', kind: 'extensions', path: params.id, name: params.name, enabled: params.enabled,
      reload: true, sessionId: params.sessionId, cwd: params.cwd, runtimeId: 'pi',
    }, { idempotencyKey: newIdempotencyKey() })
    if (!isJsonObject(result) || result.enabled !== params.enabled) throw new Error('Pi 未确认插件启用状态')
  },
}

export const catalogRpc = {
  async changeMcp(this: TransportCore, target: (Target & { runtimeId?: string }) | undefined, change: McpChange) {
    if (!target?.sessionId) throw new Error('请先打开会话')
    return postResult(this, SESSION_PATH.CatalogMcpManage, { ...change, ...target }, { idempotencyKey: newIdempotencyKey() })
  },

  async mcpList(this: TransportCore, target: Target & { runtimeId?: string }) {
    return servers(await postResult(this, SESSION_PATH.CatalogMcp, target))
  },

  async pluginsList(this: TransportCore, target: Target & { runtimeId?: string }) {
    return plugins(await postResult(this, SESSION_PATH.CatalogPlugins, target))
  },

  async togglePlugin(this: TransportCore, params: Target & { runtimeId?: string; name: string; enabled: boolean }) {
    const result = await postResult(this, SESSION_PATH.CatalogPluginsManage, { action: 'toggle', ...params }, {
      idempotencyKey: newIdempotencyKey(),
    })
    if (!isJsonObject(result) || result.enabled !== params.enabled) throw new Error('未确认插件启用状态')
  },

  async checkPluginUpdates(this: TransportCore, target: Target & { runtimeId?: string }) {
    return plugins(await postResult(this, SESSION_PATH.CatalogPluginsManage, { action: 'check', ...target }, {
      idempotencyKey: newIdempotencyKey(),
    }))
  },

  async updatePlugins(this: TransportCore, params: Target & { runtimeId?: string; targets: string[] }) {
    return postResult(this, SESSION_PATH.CatalogPluginsManage, { action: 'update', ...params }, {
      idempotencyKey: newIdempotencyKey(),
    })
  },

  async skillsList(this: TransportCore, target: Target & { runtimeId?: string }): Promise<AgentSkill[]> {
    const rawRows = namedRows(await postResult(this, SESSION_PATH.CatalogSkills, target))
    const contentByKey = new Map<string, string>()
    for (const row of rawRows) {
      const content = text(row.content)
      if (!content) continue
      const key = text(row.id) ?? row.name
      contentByKey.set(key, content)
    }
    return publicCommands(rawRows).filter(row => row.source === 'skill').map(({ name, id, scope, description, enabled }) => ({
      name, id, scope, description, enabled, userInvocable: true,
      content: contentByKey.get(id ?? name),
    }))
  },

  async toggleSkill(this: TransportCore, params: Target & { runtimeId?: string; name: string; enabled: boolean; id?: string }) {
    const result = await postResult(this, SESSION_PATH.CatalogSkillsManage, params, {
      idempotencyKey: newIdempotencyKey(),
    })
    if (!isJsonObject(result) || result.enabled !== params.enabled) throw new Error('未确认技能启用状态')
  },

  async agentsList(this: TransportCore, target: Target & { runtimeId?: string }): Promise<AgentRow[]> {
    const rows = namedRows(await postResult(this, SESSION_PATH.CatalogAgents, target))
    const strList = (v: unknown) => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    return rows.map(row => ({
      name: row.name, scope: text(row.scope) ?? 'primary', description: text(row.description) ?? '',
      active: row.active === true, isDefault: row.isDefault === true, enabled: row.enabled === true,
      tools: strList(row.tools), toolsDeclared: row.toolsDeclared === true,
      model: text(row.model) ?? '', effort: text(row.effort),
      promptMode: text(row.promptMode) ?? '',
      promptBody: text(row.promptBody),
      promptTruncated: row.promptTruncated === true,
      builtin: row.builtin === true, disallowedTools: strList(row.disallowedTools), skills: strList(row.skills),
      path: text(row.path),
    }))
  },

  async sessionChanges(this: TransportCore, target: Target & { runtimeId?: string }): Promise<SessionDiffFile[]> {
    const raw = await postResult(this, SESSION_PATH.CatalogChanges, target)
    if (!isJsonObject(raw) || !Array.isArray(raw.files)) return []
    const out: SessionDiffFile[] = []
    for (const item of raw.files) {
      if (!isJsonObject(item)) continue
      const path = text(item.path)
      const patch = text(item.patch)
      if (!path || !patch) continue
      out.push({
        path,
        patch,
        additions: typeof item.additions === 'number' ? item.additions : 0,
        deletions: typeof item.deletions === 'number' ? item.deletions : 0,
        status: text(item.status),
      })
    }
    return out
  },

  async permissionsList(this: TransportCore, target: Target & { runtimeId?: string }): Promise<RuntimePermissionsData> {
    const raw = await postResult(this, SESSION_PATH.CatalogPermissions, target)
    if (!isJsonObject(raw)) return { sessionRules: [], saved: [] }
    const sessionRules: PermissionRule[] = []
    if (Array.isArray(raw.sessionRules)) {
      for (const item of raw.sessionRules) {
        if (!isJsonObject(item)) continue
        const action = text(item.action)
        const resource = text(item.resource)
        const effect = text(item.effect)
        if (action && resource && effect) sessionRules.push({ action, resource, effect })
      }
    }
    const saved: SavedPermission[] = []
    if (Array.isArray(raw.saved)) {
      for (const item of raw.saved) {
        if (!isJsonObject(item)) continue
        const id = text(item.id)
        const action = text(item.action)
        const resource = text(item.resource)
        if (!id || !action || !resource) continue
        saved.push({
          id, action, resource,
          createdAt: typeof item.createdAt === 'number' ? item.createdAt : undefined,
          updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : undefined,
        })
      }
    }
    return { sessionRules, saved }
  },

  async managePermissions(
    this: TransportCore,
    target: Target & { runtimeId?: string },
    change: { action: 'remove'; id: string } | { action: 'update'; id: string; ruleAction?: string; resource?: string } | { action: 'clearSession' },
  ) {
    return postResult(this, SESSION_PATH.CatalogPermissionsManage, { ...change, ...target }, {
      idempotencyKey: newIdempotencyKey(),
    })
  },

  async hooksList(this: TransportCore, target: Target & { runtimeId?: string }) {
    return parseHooks(await postResult(this, SESSION_PATH.CatalogHooks, target))
  },

  async changeHook(this: TransportCore, sessionId: string, hook?: ExtensionHook, runtimeId?: string) {
    const change = hook ? { action: 'toggle', name: hook.name, enabled: hook.disabled === true } : { action: 'reload' }
    return postResult(this, SESSION_PATH.CatalogHooksManage, { sessionId, runtimeId, ...change }, {
      idempotencyKey: newIdempotencyKey(),
    })
  },

  async inboxList(this: TransportCore, target: Target & { runtimeId?: string }): Promise<InboxItem[]> {
    const raw = await postResult(this, SESSION_PATH.CatalogInbox, target)
    if (!Array.isArray(raw)) return []
    const out: InboxItem[] = []
    for (const item of raw) {
      if (!isJsonObject(item)) continue
      const id = text(item.id)
      if (!id) continue
      out.push({
        id,
        type: text(item.type) ?? 'user',
        delivery: item.delivery === 'queue' ? 'queue' : 'steer',
        text: typeof item.text === 'string' ? item.text : '',
        imageCount: typeof item.imageCount === 'number' ? item.imageCount : undefined,
        promptId: text(item.promptId),
        createdAt: typeof item.createdAt === 'number' ? item.createdAt : undefined,
      })
    }
    return out
  },

  async inboxSetDelivery(this: TransportCore, target: Target & { runtimeId?: string }, id: string, delivery: 'steer' | 'queue') {
    return postResult(this, SESSION_PATH.CatalogInboxManage, { ...target, action: 'delivery', id, delivery }, {
      idempotencyKey: newIdempotencyKey(),
    })
  },

  async inboxCancel(this: TransportCore, target: Target & { runtimeId?: string }, id: string) {
    return postResult(this, SESSION_PATH.CatalogInboxManage, { ...target, action: 'cancel', id }, {
      idempotencyKey: newIdempotencyKey(),
    })
  },

  async settingsRead(this: TransportCore, target: { runtimeId: string; sessionId?: string; cwd?: string }): Promise<RuntimeSettingsData> {
    const raw = await postResult(this, SESSION_PATH.CatalogSettings, target)
    if (!isJsonObject(raw)) return { readonly: true, sections: [] }
    const sections: RuntimeSettingsData['sections'] = []
    if (Array.isArray(raw.sections)) {
      for (const sec of raw.sections) {
        if (!isJsonObject(sec) || !Array.isArray(sec.items)) continue
        const items: RuntimeSettingsData['sections'][number]['items'] = []
        for (const it of sec.items) {
          if (!isJsonObject(it)) continue
          const key = text(it.key)
          if (!key) continue
          const val = it.value
          if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
            items.push({ key, label: text(it.label) ?? key, value: val })
          }
        }
        if (items.length) sections.push({ title: text(sec.title) ?? '', items })
      }
    }
    return { readonly: raw.readonly !== false, source: text(raw.source), sections }
  },

  async workflowsList(this: TransportCore, target: Target & { runtimeId?: string }): Promise<WorkflowInfo[]> {
    const rows = namedRows(await postResult(this, SESSION_PATH.CatalogWorkflows, target))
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
