import { LocalTransport } from './localTransport'
import type { TransportApi } from './local/ctx'

/**
 * 传输层对外面：RPC + 本地 mixin 的公开方法，由 `TransportApi`
 * （`local/ctx.ts`）从 mixin 对象推导，不再在这里手写一份。
 */
export type Transport = TransportApi

// Mixin 方法经 Object.assign 挂到原型，LocalTransport 类型已把它们交叉进来。
const primary = new LocalTransport()
export const transport: Transport = primary

export function createPaneTransport(hostId?: string): Transport {
  const client = new LocalTransport(primary.base, primary.hubToken)
  client.mode = primary.mode
  client.hubUrl = primary.hubUrl
  client.lastHubUrl = primary.lastHubUrl
  client.selectedHostId = primary.mode === 'hub' ? hostId ?? null : null
  client.knownPorts = new Map(primary.knownPorts)
  for (const [id, route] of primary.localRoutes) client.localRoutes.set(id, { ...route })
  return client
}

export type {
  TransportCore,
  TransportHandler,
  TransportMode,
  AgentTurnKind,
  McpListServer,
  McpToolInfo,
  ExtensionsPayload,
  SettingsPayload,
  SettingsPatch,
  ToolCallDensity,
} from './transport'
export type { ExtensionHook, ExtensionPlugin, ExtensionSkill } from './types'
export type { LocalRoute, LocalProbe, DetectModeResult } from './localTransport'
export type { RouteChoice } from './credentials'
export type { AccessRole, GuestIdentity, GuestSessionItem, GuestTokenRecord } from './types'
export { AgentTurnError, AccessTokenError } from './transport'
