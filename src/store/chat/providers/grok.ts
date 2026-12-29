import type { Transport } from '../../../api/client'
import { SESSION_PATH } from '../../../api/types/session.generated'
import { memoryDreamOutcome, memoryFlushOutcome } from '../../../lib/memory'
import type { RuntimeFeatures } from '../runtimeFeatures'

export function grokFeatures(transport: Transport): RuntimeFeatures {
  // The transport binds RPC methods to their connection. Resolve these lazily so
  // a feature lookup never needs to initialize an unrelated provider client.
  const rpc = () => transport.providers.grok

  return {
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
    restart: { key: 'grok.restart', run: () => rpc().restartAgent() },
    mode: {
      key: 'grok.mode',
      reset: id => rpc().permissionsReset(id),
    },
    scheduler: { key: 'grok.scheduler', session: true, get remove() { return rpc().schedulerDelete } },
    recap: { key: 'grok.recap', session: true, request: id => rpc().recap(false, id) },
    btw: {
      key: 'grok.btw', session: true,
      async ask(sessionId, question) {
        const raw = await rpc().btw({ question, sessionId })
        return raw && typeof raw === 'object' ? String((raw as Record<string, unknown>).answer ?? '') : ''
      },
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
  }
}
