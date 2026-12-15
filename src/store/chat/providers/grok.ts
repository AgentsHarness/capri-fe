import { transport } from '../../../api/client'
import { SESSION_PATH } from '../../../api/types/session.generated'
import type { RuntimeFeatures, SessionSearchHit } from '../runtimeFeatures'

async function searchHistory(query: string, limit: number) {
  const raw = await transport.providers.grok.sessionSearch({ query, limit })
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

export const grokFeatures: RuntimeFeatures = {
  settings: {
    key: 'grok.settings', path: SESSION_PATH.GrokSettings,
    read: async () => transport.providers.grok.settings(),
  },
  updateSettings: {
    key: 'grok.settings', manage: true,
    write: patch => transport.providers.grok.updateSettings(patch),
  },
  models: { key: 'grok.models' },
  defaultModel: {
    key: 'grok.models', manage: true,
    save: (id, effort) => transport.providers.grok.setDefaultModel(id, effort),
  },
  historySearch: { key: 'grok.historySearch', search: searchHistory },
  billing: { key: 'grok.billing', session: true, read: id => transport.providers.grok.billing(id) },
  restart: { key: 'grok.restart', run: () => transport.providers.grok.restartAgent() },
  mode: {
    key: 'grok.mode',
    set: (mode, id) => transport.providers.grok.setMode(mode, id),
    togglePlan: id => transport.providers.grok.togglePlanMode(id),
    reset: id => transport.providers.grok.permissionsReset(id),
  },
  deviceAgent: { key: 'grok.sessions' },
  scheduler: { key: 'grok.scheduler', session: true },
  mcp: { key: 'grok.mcp' },
  agents: { key: 'grok.agents' },
  personas: { key: 'grok.personas' },
  memory: { key: 'grok.memory', session: true },
  plan: { key: 'grok.plan', session: true },
  plugins: { key: 'grok.plugins', load: () => transport.providers.grok.extensions() },
  hooks: {
    key: 'grok.hooks', session: true,
    load: sessionId => transport.providers.grok.hooksList({ sessionId }),
  },
  skills: {
    key: 'grok.skills', session: true,
    load: (sessionId, cwd) => transport.providers.grok.skillsList({ sessionId, cwd }),
  },
  workflows: {
    key: 'grok.workflows', session: true,
    async load(sessionId) {
      const { workflows } = await transport.providers.grok.workflowsList({ sessionId })
      if (!Array.isArray(workflows)) throw new Error('工作流列表格式错误')
      return workflows
    },
  },
}
