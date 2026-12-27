import { newIdempotencyKey } from '../idempotency'
import type { ExtensionsPayload, McpListServer, McpResourceInfo, McpToolInfo, TransportCore } from '../transport'
import type { AgentRow, ExtensionHook, InboxItem, PermissionRule, RuntimePermissionsData, RuntimeSettingsData, SavedPermission, SessionDiffFile, WorkflowInfo } from '../types/extensions'
import type {
  CatalogAgent, CatalogHooksPayload, CatalogPlugin, CatalogSkill, CatalogWorkflow, CatalogWorkflowMember,
} from '../types/session.catalogs.generated'
import { SESSION_PATH } from '../types/session.generated'
import type { AgentSkill } from '../types/sessions'
import { isJsonObject, postResult } from './core'

// Only name has been validated here. Check all other wire fields before use.
type Row<T> = Partial<Record<keyof T, unknown>> & { name: string }
type CatalogTarget = { runtimeId?: string; sessionId?: string; cwd?: string }

type McpChange = { name: string; enabled: boolean } & (
  | { action: 'toggle' }
  | { action: 'toggleTool'; tool: string }
)

function namedRows<T extends { name: string }>(input: unknown): Row<T>[] {
  if (!Array.isArray(input) || input.some(item => !isJsonObject(item) || typeof item.name !== 'string' || !item.name.trim())) {
    throw new Error('运行时目录格式错误')
  }
  return input
}

function text(value: unknown) {
  return typeof value === 'string' && value ? value : undefined
}

function strList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function parseHooks(raw: unknown): CatalogHooksPayload {
  if (!isJsonObject(raw)) throw new Error('Hooks 目录格式错误')
  const hooks: ExtensionHook[] = namedRows<ExtensionHook>(raw.hooks).map(row => ({
    name: row.name, event: text(row.event), handlerType: text(row.handlerType), matcher: text(row.matcher),
    command: text(row.command), url: text(row.url), sourceDir: text(row.sourceDir),
    source: text(row.source), trustStatus: text(row.trustStatus), pluginId: text(row.pluginId),
    timeoutMs: typeof row.timeoutMs === 'number' && row.timeoutMs > 0 ? row.timeoutMs : undefined,
    disabled: row.disabled === true, pinned: row.pinned === true,
    canToggle: typeof row.canToggle === 'boolean' ? row.canToggle : undefined,
  }))
  return {
    hooks,
    ...(typeof raw.projectTrusted === 'boolean' ? { projectTrusted: raw.projectTrusted } : {}),
    ...(Array.isArray(raw.loadErrors)
      ? { loadErrors: raw.loadErrors.filter((error): error is string => typeof error === 'string') }
      : {}),
  }
}

function plugins(raw: unknown): ExtensionsPayload {
  return {
    plugins: namedRows<CatalogPlugin>(raw).map(item => ({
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
  return namedRows<McpResourceInfo>(raw).map(row => {
    const uri = text(row[field])
    if (!uri) throw new Error('MCP 资源地址格式错误')
    return { name: row.name, description: text(row.description), [field]: uri }
  })
}

function parseTools(raw: unknown): McpToolInfo[] | undefined {
  if (raw == null) return
  return namedRows<McpToolInfo>(raw).map(tool => ({
    name: tool.name,
    displayName: text(tool.displayName),
    description: text(tool.description),
    enabled: typeof tool.enabled === 'boolean' ? tool.enabled : undefined,
    inputSchema: isJsonObject(tool.inputSchema) ? tool.inputSchema : undefined,
  }))
}

function servers(raw: unknown): McpListServer[] {
  return namedRows<McpListServer>(raw).map(row => {
    const state = text(row.status)
    const authRequired = row.authRequired === true || state === 'authenticationRequired' || state === 'waiting-authorization'
    const setupRequired = row.setupRequired === true || state === 'waiting-credentials'
    const status = (state === 'authenticationRequired' || state === 'waiting-authorization')
      ? 'needs_auth'
      : state === 'waiting-credentials'
        ? 'setup_required'
        : state
    const enabled = typeof row.enabled === 'boolean' ? row.enabled : (state !== undefined ? state !== 'disabled' : undefined)
    return {
      name: row.name,
      displayName: text(row.displayName),
      source: text(row.source),
      sourceLabel: text(row.sourceLabel),
      enabled,
      status,
      setupRequired,
      authRequired,
      tools: parseTools(row.tools),
      toolCount: typeof row.toolCount === 'number' ? row.toolCount : undefined,
      resources: resources(row.resources, 'uri'),
      resourceTemplates: resources(row.resourceTemplates, 'uriTemplate'),
      resourceError: text(row.resourceError),
      toolsError: text(row.toolsError),
    }
  })
}

export const catalogRpc = {
  async changeMcp(this: TransportCore, target: CatalogTarget & { sessionId: string }, change: McpChange) {
    if (!target?.sessionId) throw new Error('请先打开会话')
    return postResult(this, SESSION_PATH.CatalogMcpManage, { ...change, ...target }, { idempotencyKey: newIdempotencyKey() })
  },

  async mcpList(this: TransportCore, target: CatalogTarget) {
    return servers(await postResult(this, SESSION_PATH.CatalogMcp, target))
  },

  async pluginsList(this: TransportCore, target: CatalogTarget) {
    return plugins(await postResult(this, SESSION_PATH.CatalogPlugins, target))
  },

  async togglePlugin(this: TransportCore, params: CatalogTarget & { name: string; id?: string; enabled: boolean }) {
    const result = await postResult(this, SESSION_PATH.CatalogPluginsManage, { action: 'toggle', ...params }, {
      idempotencyKey: newIdempotencyKey(),
    })
    if (!isJsonObject(result) || result.enabled !== params.enabled) throw new Error('未确认插件启用状态')
  },

  async checkPluginUpdates(this: TransportCore, target: CatalogTarget) {
    return plugins(await postResult(this, SESSION_PATH.CatalogPluginsManage, { action: 'check', ...target }, {
      idempotencyKey: newIdempotencyKey(),
    }))
  },

  async updatePlugins(this: TransportCore, params: CatalogTarget & { targets: string[] }) {
    return postResult(this, SESSION_PATH.CatalogPluginsManage, { action: 'update', ...params }, {
      idempotencyKey: newIdempotencyKey(),
    })
  },

  async skillsList(this: TransportCore, target: CatalogTarget, opts?: { requireId?: boolean }): Promise<AgentSkill[]> {
    const rawRows = namedRows<CatalogSkill>(await postResult(this, SESSION_PATH.CatalogSkills, target))
      .filter(row => row.source === undefined || row.source === 'skill')
    if (opts?.requireId && rawRows.some(row => !text(row.id) || typeof row.enabled !== 'boolean')) {
      throw new Error('技能标识不完整')
    }
    const seen = new Set<string>()
    const duplicates = new Set<string>()
    for (const row of rawRows) {
      const key = row.name.toLowerCase()
      if (seen.has(key)) duplicates.add(key)
      seen.add(key)
    }
    return rawRows.map((row): AgentSkill => {
      const id = text(row.id)
      const q = text(row.qualifiedName)
      const synthetic = !!q && !!id && q === `skill:${row.name}:${id.slice(0, 8)}`
      return {
        name: row.name,
        id,
        scope: text(row.scope),
        description: text(row.description),
        enabled: typeof row.enabled === 'boolean' ? row.enabled : undefined,
        argHint: text(row.argHint),
        qualifiedName: q && (!synthetic || duplicates.has(row.name.toLowerCase())) ? q : undefined,
        userInvocable: typeof row.userInvocable === 'boolean' ? row.userInvocable : true,
        content: text(row.content),
        canToggle: typeof row.canToggle === 'boolean' ? row.canToggle : undefined,
      }
    })
  },

  async toggleSkill(this: TransportCore, params: CatalogTarget & { name: string; enabled: boolean; id?: string }) {
    const result = await postResult(this, SESSION_PATH.CatalogSkillsManage, params, {
      idempotencyKey: newIdempotencyKey(),
    })
    if (!isJsonObject(result) || result.enabled !== params.enabled) throw new Error('未确认技能启用状态')
  },

  async agentsList(this: TransportCore, target: CatalogTarget): Promise<AgentRow[]> {
    const rows = namedRows<CatalogAgent & { toolName?: string }>(await postResult(this, SESSION_PATH.CatalogAgents, target))
    return rows.map(row => {
      const toolName = text(row.toolName)
      const tools = Array.isArray(row.tools) ? strList(row.tools) : toolName ? [toolName] : []
      return {
        name: row.name,
        scope: text(row.scope) ?? 'primary',
        description: text(row.description) ?? '',
        active: row.active === true,
        isDefault: row.isDefault === true,
        enabled: row.enabled === true,
        tools,
        toolsDeclared: row.toolsDeclared === true || !!toolName,
        model: text(row.model) ?? '',
        effort: text(row.effort),
        isolation: text(row.isolation),
        promptMode: text(row.promptMode) ?? '',
        promptPreview: text(row.promptPreview),
        promptBody: text(row.promptBody),
        promptTruncated: row.promptTruncated === true,
        builtin: row.builtin === true,
        disallowedTools: strList(row.disallowedTools),
        skills: strList(row.skills),
        path: text(row.path),
      }
    })
  },

  async agentsManage(
    this: TransportCore,
    target: CatalogTarget,
    change: { action: 'setDefault'; name: string } | { action: 'toggle'; name: string; enabled: boolean },
  ): Promise<void> {
    await postResult(this, SESSION_PATH.CatalogAgentsManage, { ...target, ...change }, {
      idempotencyKey: newIdempotencyKey(),
    })
  },

  async sessionChanges(this: TransportCore, target: CatalogTarget): Promise<SessionDiffFile[]> {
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

  async permissionsList(this: TransportCore, target: CatalogTarget): Promise<RuntimePermissionsData> {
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
    target: CatalogTarget,
    change: { action: 'remove'; id: string } | { action: 'update'; id: string; ruleAction?: string; resource?: string } | { action: 'clearSession' },
  ) {
    return postResult(this, SESSION_PATH.CatalogPermissionsManage, { ...change, ...target }, {
      idempotencyKey: newIdempotencyKey(),
    })
  },

  async hooksList(this: TransportCore, target: CatalogTarget) {
    return parseHooks(await postResult(this, SESSION_PATH.CatalogHooks, target))
  },

  async changeHook(this: TransportCore, sessionId: string, hook?: ExtensionHook, runtimeId?: string) {
    const change = hook ? { action: 'toggle', name: hook.name, enabled: hook.disabled === true } : { action: 'reload' }
    return postResult(this, SESSION_PATH.CatalogHooksManage, { sessionId, runtimeId, ...change }, {
      idempotencyKey: newIdempotencyKey(),
    })
  },

  async inboxList(this: TransportCore, target: CatalogTarget): Promise<InboxItem[]> {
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

  async inboxSetDelivery(this: TransportCore, target: CatalogTarget, id: string, delivery: 'steer' | 'queue') {
    return postResult(this, SESSION_PATH.CatalogInboxManage, { ...target, action: 'delivery', id, delivery }, {
      idempotencyKey: newIdempotencyKey(),
    })
  },

  async inboxCancel(this: TransportCore, target: CatalogTarget, id: string) {
    return postResult(this, SESSION_PATH.CatalogInboxManage, { ...target, action: 'cancel', id }, {
      idempotencyKey: newIdempotencyKey(),
    })
  },

  async settingsRead(this: TransportCore, target: CatalogTarget): Promise<RuntimeSettingsData> {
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

  async workflowsList(this: TransportCore, target: CatalogTarget): Promise<WorkflowInfo[]> {
    const rows = namedRows<CatalogWorkflow>(await postResult(this, SESSION_PATH.CatalogWorkflows, target))
    return rows.map(row => {
      if (row.runId !== undefined || row.members !== undefined) {
        const { members: rawMembers = [] } = row
        const runId = text(row.runId)
        if (!runId || !Array.isArray(rawMembers)) throw new Error('工作流记录格式错误')
        const members = rawMembers.map((member): CatalogWorkflowMember => {
          if (!isJsonObject(member) || typeof member.label !== 'string') throw new Error('工作流成员格式错误')
          return { label: member.label, phase: text(member.phase), outcome: text(member.outcome) }
        })
        return {
          name: row.name,
          runId,
          source: text(row.status) ?? text(row.source) ?? '未结束',
          members,
          description: text(row.description) ?? '',
        }
      }
      return {
        name: row.name,
        description: text(row.description) ?? '',
        when_to_use: text(row.when_to_use),
        source: text(row.source) ?? text(row.scope) ?? '',
        path: text(row.path),
      }
    })
  },
}
