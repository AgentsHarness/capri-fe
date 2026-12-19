import { transport, type Transport } from '../api/client'
import type { PaneTarget } from '../lib/splitPane'
import type { ChatState, SetState } from './chat/types'

export class PaneScope {
  readonly #client?: Transport
  readonly target?: PaneTarget

  constructor(client?: Transport, target?: PaneTarget) {
    this.#client = client
    this.target = target
  }

  get transport() {
    return this.#client ?? transport
  }
}

export const desktopPane = new PaneScope()
type StoreKey = SetState | (() => ChatState) | ((patch: Partial<ChatState>) => void)
export type PaneOwner = PaneScope | ChatState | StoreKey
const storePanes = new WeakMap<StoreKey, PaneScope>()

export function bindStore(pane: PaneScope, ...keys: StoreKey[]) {
  for (const key of keys) storePanes.set(key, pane)
}

export function paneOf(owner?: PaneOwner): PaneScope {
  if (owner instanceof PaneScope) return owner
  if (typeof owner === 'function') return storePanes.get(owner) ?? desktopPane
  return owner?.pane ?? desktopPane
}

export function paneService<Service>(create: (pane: PaneScope) => Service) {
  const instances = new WeakMap<PaneScope, Service>()
  return (owner?: PaneOwner): Service => {
    const pane = paneOf(owner)
    let instance = instances.get(pane)
    if (!instance) {
      instance = create(pane)
      instances.set(pane, instance)
    }
    return instance
  }
}
