import { transport } from '../../../api/client'
import { SESSION_PATH } from '../../../api/types/session.generated'
import { memoryDreamOutcome, memoryFlushOutcome } from '../../../lib/memory'
import type { RuntimeFeatures, SessionSearchHit } from '../runtimeFeatures'

// The transport binds RPC methods to their connection. Resolve these lazily so
// a feature lookup never needs to initialize an unrelated provider client.
const rpc = () => transport.providers.grok

async function searchHistory(query: string, limit: number) {
  const raw = await rpc().sessionSearch({ query, limit })
  const o = (raw ?? {}) as Record<string, unknown>
  const list = Array.isArray(o.results) ? o.results : []
  const parsed: SessionSearchHit[] = []
  for (const h of list) {
    if (h == null || typeof h !== 'object') continue
    const ho = h as Record<string, unknown>
    if (typeof ho.sessionId !== 'string' || !ho.sessionId) continue
    parsed.push({
      sessionId: ho.sessionId,
      cwd: typeof ho.cwd === 'string' ? ho.cwd : '',
      summary: typeof ho.title === 'string' ? ho.title : typeof ho.summary === 'string' ? ho.summary : '',
      updatedAt: typeof ho.updatedAt === 'string' ? ho.updatedAt : '',
      score: typeof ho.score === 'number' ? ho.score : undefined,
      matchedFields: Array.isArray(ho.matchedFields)
        ? (ho.matchedFields as unknown[]).filter(
            (x): x is string => typeof x === 'string',
          )
        : undefined,
      snippet: typeof ho.snippet === 'string' ? ho.snippet : undefined,
    })
  }
  return { hits: parsed, bootstrapping: o.bootstrapping === true }
}

async function loginMcp(name: string) {
  const r = await rpc().mcpAuthTrigger(name)
  // Agent contract: { status, setup?, error? } — surface a readable
  // message; keep url/code passthrough for hosts that offer an OAuth
  // link directly.
  const status = typeof r.status === 'string' ? r.status : undefined
  const error = typeof r.error === 'string' && r.error ? r.error : undefined
  const message =
    status === 'failed'
      ? `认证失败${error ? `: ${error}` : ''}`
      : status === 'setup_required'
        ? '该服务器需要先完成配置（setup）'
        : status === 'authenticated'
          ? '认证成功'
          : error
            ? `认证异常: ${error}`
            : undefined
  return {
    ...(typeof r.url === 'string' && r.url ? { url: r.url } : {}),
    ...(typeof r.code === 'string' && r.code ? { code: r.code } : {}),
    ...(message ? { message } : {}),
  }
}

export const grokFeatures: RuntimeFeatures = {
  settings: {
    key: 'grok.settings', path: SESSION_PATH.GrokSettings,
    read: async () => rpc().settings(),
  },
  updateSettings: {
    key: 'grok.settings', manage: true,
    write: patch => rpc().updateSettings(patch),
  },
  models: {
    key: 'grok.models',
    get list() { return rpc().listCustomModels },
    get listFromHost() { return rpc().listCustomModelsFromHost },
    get filters() { return rpc().listModelFilters },
  },
  manageModels: {
    key: 'grok.models', manage: true,
    get upsert() { return rpc().upsertCustomModel },
    get remove() { return rpc().deleteCustomModel },
    get setFilters() { return rpc().setModelFilters },
  },
  defaultModel: {
    key: 'grok.models', manage: true,
    save: (id, effort) => rpc().setDefaultModel(id, effort),
  },
  historySearch: { key: 'grok.historySearch', search: searchHistory },
  billing: { key: 'grok.billing', session: true, read: id => rpc().billing(id) },
  restart: { key: 'grok.restart', run: () => rpc().restartAgent() },
  mode: {
    key: 'grok.mode',
    set: (mode, id) => rpc().setMode(mode, id),
    togglePlan: id => rpc().togglePlanMode(id),
    reset: id => rpc().permissionsReset(id),
  },
  deviceAgent: { key: 'grok.sessions' },
  scheduler: { key: 'grok.scheduler', session: true, get remove() { return rpc().schedulerDelete } },
  recap: { key: 'grok.recap', session: true, request: id => rpc().recap(false, id) },
  btw: {
    key: 'grok.btw', session: true,
    async ask(sessionId, question) {
      const raw = await rpc().btw({ question, sessionId })
      return raw && typeof raw === 'object' ? String((raw as Record<string, unknown>).answer ?? '') : ''
    },
  },
  mcp: {
    key: 'grok.mcp',
    async list() { return (await rpc().mcpList()).servers ?? [] },
  },
  manageMcp: {
    key: 'grok.mcp', manage: true,
    get toggle() { return rpc().mcpToggle },
    toggleTool: (server, tool, enabled, id) => rpc().mcpToggleTool(server, tool, enabled, undefined, id),
    get add() { return rpc().mcpAdd },
    get remove() { return rpc().mcpRemove },
  },
  mcpAuth: { key: 'grok.mcp.auth', login: loginMcp },
  mcpCall: { key: 'grok.mcp.call', session: true, get call() { return rpc().mcpCall } },
  mcpResource: { key: 'grok.mcp', session: true, get read() { return rpc().mcpReadResource } },
  agents: {
    key: 'grok.agents',
    async list(cwd, id) { return (await rpc().agentsList(cwd, id)).agents },
  },
  manageAgents: {
    key: 'grok.agents', manage: true,
    get setDefault() { return rpc().agentsSetDefault },
    get toggle() { return rpc().agentsToggle },
  },
  personas: { key: 'grok.personas', get list() { return rpc().personasList } },
  managePersonas: {
    key: 'grok.personas', manage: true,
    get create() { return rpc().personasCreate },
    remove: (path, cwd, id) => rpc().personasDelete(path, undefined, cwd, id),
  },
  memory: { key: 'grok.memory', session: true, get list() { return rpc().memoryList } },
  memoryPreview: {
    key: 'grok.fs', requires: 'grok.memory', session: true,
    get read() { return rpc().fsReadFile },
  },
  manageMemory: {
    key: 'grok.memory', manage: true, session: true,
    get toggle() { return rpc().memoryToggle },
    get forget() { return rpc().memoryForget },
    async dream(id) { return memoryDreamOutcome(await rpc().memoryDream(id)) },
    async flush(id) { return memoryFlushOutcome(await rpc().memoryFlush(id)) },
    async rewrite(id, note, context) {
      const data = await rpc().memoryRewrite(id, note, context)
      const text = data?.result?.rewritten
      return typeof text === 'string' && text.trim() ? text : note
    },
  },
  plan: { key: 'grok.plan', session: true, get read() { return rpc().sessionPlan } },
  manageHooks: {
    key: 'grok.hooks', manage: true, session: true,
    change(sessionId, hook) {
      const action = hook
        ? { type: hook.disabled ? 'enable' : 'disable', hook_name: hook.name }
        : { type: 'reload' }
      return rpc().hooksAction({ sessionId, action })
    },
  },
  manageSkills: { key: 'grok.skills', manage: true, session: true, get toggle() { return rpc().skillsToggle } },
  manageWorkflows: {
    key: 'grok.workflows', manage: true, session: true,
    control(name, action) {
      const verb = action === 'pause' ? '暂停' : action === 'resume' ? '恢复' : '停止'
      return {
        prompt: `请${verb}工作流 ${name}（用 workflow 工具的 ${action}）`,
        status: `工作流「${name}」${verb}指令已发送（等待 workflow_updated 校正）`,
      }
    },
  },
  plugins: { key: 'grok.plugins', load: () => rpc().extensions() },
  hooks: {
    key: 'grok.hooks', session: true,
    load: sessionId => rpc().hooksList({ sessionId }),
  },
  skills: {
    key: 'grok.skills', session: true,
    load: (sessionId, cwd) => rpc().skillsList({ sessionId, cwd }),
  },
  workflows: {
    key: 'grok.workflows', session: true,
    async load(sessionId) {
      const { workflows } = await rpc().workflowsList({ sessionId })
      if (!Array.isArray(workflows)) throw new Error('工作流列表格式错误')
      return workflows
    },
  },
}
