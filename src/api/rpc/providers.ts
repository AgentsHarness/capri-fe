import type { TransportCore } from '../transport'
import { dshRpc } from './dsh'
import { codexCatalogRpc, dshCatalogRpc, piCatalogRpc } from './catalogs'
import { actionsRpc } from './grok/actions'
import { agentsRpc } from './grok/agents'
import { memoryRpc } from './grok/memory'
import { modesRpc } from './grok/modes'
import { sessionsRpc } from './grok/sessions'
import { toolsRpc } from './grok/tools'
import { nativeRpc, type ActionSection } from './native/forms'
import { grokActions } from './native/grok'
import { codexActions } from './native/codex'
import { dshActions } from './native/dsh'
import { piActions } from './native/pi'

export const nativeSections = {
  grok: grokActions,
  codex: codexActions,
  dsh: dshActions,
  pi: piActions,
} satisfies Record<string, ActionSection[]>

const grokRpc = {
  native: nativeRpc('grok', nativeSections.grok),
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
    dsh: bindRpc(core, { ...dshRpc, ...dshCatalogRpc, native: nativeRpc('dsh', nativeSections.dsh) }),
    pi: bindRpc(core, { ...piCatalogRpc, native: nativeRpc('pi', nativeSections.pi) }),
    codex: bindRpc(core, { ...codexCatalogRpc, native: nativeRpc('codex', nativeSections.codex) }),
  }
}
