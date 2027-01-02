import type { AcpEvent, GuestIdentity } from '../types'
import type { TransportHandler, TransportMode } from '../transport'
import type { EventSequencer, SequencedEvent } from '../liveSequencing'
import type { RouteChoice } from '../credentials'
import type { FetchOpts, LocalProbe, LocalRoute } from './types'
import type { PresenceReporter } from './presence'
import type { RpcApi } from '../rpc/mixins'

/** 去掉 mixin 方法的 `this: TransportCtx`，得到调用方看到的签名。 */
type MixinApi<T> = { [K in keyof T]: OmitThisParameter<T[K]> }

/** 六个本地 mixin 的合集，`TransportApi` 从这些对象直接推导。 */
type LocalMixins = typeof import('./guest').guestMixin &
  typeof import('./auth').authMixin &
  typeof import('./routes').routesMixin &
  typeof import('./mode').modeMixin &
  typeof import('./net').netMixin &
  typeof import('./live').liveMixin

/**
 * 跨 mixin 的内部方法：只供实现互调，不进 `TransportApi`。
 *
 * 这里出现的方法名会从下面的 `Omit` 里剔除；没写进来的方法一律视为
 * 公开面。新增内部辅助方法时记得补一条，否则它会出现在 `Transport` 上。
 */
interface TransportInternals {
  useGuestCredentials(): void
  useAdminCredentials(): void
  probeGuestRole(token: string): Promise<GuestIdentity | 'invalid' | 'error'>
  pageSlot(): string
  hostKeySlot(hostId: string | null | undefined): string
  doorToken(): string
  probeKey(): string
  requestHostKey(hostId: string): void
  tryLocalKey(hostId: string, key: 'hub' | 'host'): Promise<'ok' | 'denied' | 'unreachable'>
  handleRejection(target: { local: boolean; hostId: string | null }): void
  tokenFor(input: string): string | null
  probeFor(hostId: string, authRequired: boolean): LocalProbe
  bindRoute(hostId: string, base: string, port: number, authRequired: boolean): void
  primaryRoute(): [string, LocalRoute] | null
  usableRoute(hostId: string | null | undefined): LocalRoute | null
  directBase(): string
  pageIsLoopback(): boolean
  hasPageOriginRoute(): boolean
  probeSkipped(port: number): boolean
  probeLocalPort(port: number): Promise<{ hostId: string; authRequired: boolean } | null>
  setProbe(hostId: string, probed: { base: string; port: number }, probe: LocalProbe): LocalProbe
  apiBase(): string
  url(path: string): string
  isLocalRequest(input: string): boolean
  routeOwner(input: string): string | null
  abortInflight(): void
  fetch(input: string, init?: RequestInit, opts?: FetchOpts): Promise<Response>
  sendSubscribeFrame(sessionId?: string): void
  sendViewingFrame(force?: boolean): void
  sendPresenceFrame(active: boolean): void
  emit(ev: AcpEvent): void
  resetSequencing(): void
  liveSseURL(): string
  liveWsURL(ticket?: string | null): string
  wsTicket(): Promise<string | null>
  pullEvents(hostId: string, after: number, signal: AbortSignal): Promise<SequencedEvent[] | null>
  acceptSequencedEvent(ev: SequencedEvent, gen?: number): void
  reconcileSeq(seqs?: Record<string, number>): void
  reconcileHostSeq(hostId: string, hubSeq: number): void
  handleResyncFrame(fromSeq: unknown, gen: number, hostId?: unknown): void
  onWsMessage(msg: MessageEvent, gen: number, ws: WebSocket): void
  syncLocalSSE(): void
  connectWS(gen: number): void
  connectSSE(gen: number, trackSeq?: boolean): void
  scheduleSseReconnect(gen: number, trackSeq: boolean): void
  clearSseReconnect(): void
}

/**
 * `LocalTransport` 的对外面：RPC mixin + 六个本地 mixin 的公开方法。
 *
 * 唯一事实来源是各 mixin 对象本身——方法签名写在 mixin 里，`MixinApi`
 * 去掉 `this` 就能直接给调用方用；`TransportInternals` 里的内部辅助函数
 * 被排除在外。class 上的公开方法（`getAccessToken`）只有一条，单独补充。
 */
export type TransportApi = RpcApi &
  MixinApi<Omit<LocalMixins, keyof TransportInternals>> & {
    readonly providers: ReturnType<typeof import('../rpc/providers').providerClients>
    getAccessToken(): string
  }

/**
 * Mixin 契约：`LocalTransport` 实例的编译期视图。
 *
 * 拆分后每个 mixin 方法写成 `method(this: TransportCtx, …)`：方法体只
 * 需要认识「同一实例上有哪些字段、能调哪些方法」，不必认识 class 本体。
 * 字段由 `LocalTransportImpl` 声明并持有（拆分后不再是 private：它们要对
 * 各个 mixin 可见），运行时是同一个对象，mixin 经 Object.assign 挂上去。
 *
 * 公开方法经 `TransportApi` 继承进来，这里只补充内部字段和
 * `TransportInternals` 里的内部方法。
 */
export interface TransportCtx extends TransportApi, TransportInternals {
  es: EventSource | null
  sseHostId: string | null
  sseBase: string
  pageInstanceId?: string
  ws: WebSocket | null
  handlers: Set<TransportHandler>
  base: string
  selectedHostId: string | null
  mode: TransportMode
  hubUrl: string
  lastHubUrl: string
  localRoutes: Map<string, LocalRoute>
  knownPorts: Map<string, number>
  probeFailedAt: Map<number, number>
  probing: Map<string, Promise<void>>
  probingAuth: Map<string, Promise<LocalProbe>>
  probeAuthRetryAt: Map<string, number>
  hubToken: string
  guestToken: string
  credentialSource: 'admin' | 'guest'
  hostTokens: Record<string, string>
  routeChoices: Record<string, RouteChoice>
  allowDetectAuth: boolean
  askedKeyFor: Set<string>
  hostKeyHandlers: Set<(hostId: string) => void>
  hubAuthHandlers: Set<() => void>
  hubRejected: boolean
  hostRejected: Set<string>
  intentionalClose: boolean
  reconnectTimer: ReturnType<typeof setTimeout> | null
  reconnectAttempt: number
  sseReconnectTimer: ReturnType<typeof setTimeout> | null
  sseReconnectAttempt: number
  seq: EventSequencer
  inflight: Set<AbortController>
  hubInflight: Set<AbortController>
  probeInflight: Set<AbortController>
  gen: number
  wsMessageTail: Promise<void>
  lastLiveAt: number | null
  guest: GuestIdentity | null
  guestSessionId: string
  viewingSessionId: string
  presence: PresenceReporter | null
}
