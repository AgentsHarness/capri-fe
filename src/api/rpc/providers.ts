import type { TransportCore } from '../transport'
import { dshRpc } from './dsh'
import { agyCatalogRpc, codexCatalogRpc, dshCatalogRpc, opencodeCatalogRpc, piCatalogRpc } from './catalogs'
import { actionsRpc } from './grok/actions'
import { agentsRpc } from './grok/agents'
import { memoryRpc } from './grok/memory'
import { modesRpc } from './grok/modes'
import { sessionsRpc } from './grok/sessions'
import { toolsRpc } from './grok/tools'
import { nativeRpc } from './native'

const grokRpc = {
  native: nativeRpc('grok'),
  ...actionsRpc,
  ...agentsRpc,
  ...memoryRpc,
  ...modesRpc,
  ...sessionsRpc,
  ...toolsRpc,
}

// Bind each extension to its own connection. A provider method can never
// replace a shared RPC or a method with the same name on another provider.
function bindRpc<T extends Record<string, (this: TransportCore, ...args: never[]) => unknown>>(core: TransportCore, methods: T) {
  return Object.fromEntries(Object.entries(methods).map(([name, method]) => [name, method.bind(core)])) as {
    [K in keyof T]: OmitThisParameter<T[K]>
  }
}

export function providerClients(core: TransportCore) {
  return {
    grok: bindRpc(core, grokRpc),
    agy: bindRpc(core, { ...agyCatalogRpc }),
    dsh: bindRpc(core, { ...dshRpc, ...dshCatalogRpc, native: nativeRpc('dsh') }),
    opencode: bindRpc(core, { ...opencodeCatalogRpc }),
    pi: bindRpc(core, { ...piCatalogRpc, native: nativeRpc('pi') }),
    codex: bindRpc(core, { ...codexCatalogRpc, native: nativeRpc('codex') }),
  }
}
