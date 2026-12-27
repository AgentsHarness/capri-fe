import type { TransportCore } from '../transport'
import { assertHubOk, readRpcJson, requireRpcObject, responseError } from './core'
import type { HostInfo, HubPrefsDoc, HubStats } from '../types'
import type { HostSession } from '../types/sessions'
import { SESSION_PATH } from '../types/session.generated'
import type { MagpieBreakdown, MagpieMode, MagpiePeriod, MagpieQuota, MagpieSnapshot, MagpieTotals } from '../types/session.magpie.generated'

/**
 * 启动期注册表交接缓存。同一个 `GET {apiBase}/api/hosts` 在一次启动里要被
 * 用四处：detectMode 判模式、probeAccess 过鉴权门禁、discoverLocalHost 拿
 * 端口表、refreshHosts 选 host——都是同一个 URL 的同一份文档。谁先问到谁把
 * 应答按 URL 存下，窗口内的其余调用直接取用。
 *
 * 窗口很短（REGISTRY_HANDOFF_MS）且只服务「刚问过」这一语义：超窗一律重问，
 * 凭证变（setAccessToken）与注册表被写（rename / unpair）立即清空。所以
 * ready / hosts_changed 这类常规刷新拿不到旧数据，只有启动那一瞬能省。
 */
export type HostRegistrySnapshot = {
  hosts: HostInfo[]
  defaultHostId?: string
  authRequired?: boolean
}

/** 交接窗口：超过这个年龄的快照不再算「刚问过」。 */
const REGISTRY_HANDOFF_MS = 1500
const registryHandoff = new Map<string, { at: number; snap: HostRegistrySnapshot }>()

export function rememberHostRegistry(url: string, snap: HostRegistrySnapshot): void {
  if (registryHandoff.size > 4) registryHandoff.clear()
  registryHandoff.set(url, { at: Date.now(), snap })
}

/** 某端点「刚问过」的注册表应答（超窗或没有则 null）。同一窗口内可重复取用。 */
export function freshHostRegistry(url: string): HostRegistrySnapshot | null {
  const hit = registryHandoff.get(url)
  if (!hit) return null
  if (Date.now() - hit.at > REGISTRY_HANDOFF_MS) {
    registryHandoff.delete(url)
    return null
  }
  return hit.snap
}

export function clearHostRegistryHandoff(): void {
  registryHandoff.clear()
}

export type ProcessPerformance = {
  name: string
  pid: number
  cpuPercent: number | null
  rss: number | null
}

export type HostPerformance = {
  hostId: string
  logicalCpus: number
  cpuPercent: number | null
  memoryUsed: number
  memoryTotal: number
  capri: ProcessPerformance
  agents: ProcessPerformance[]
}

function isProcessPerformance(value: unknown): value is ProcessPerformance {
  const row = value as Partial<ProcessPerformance> | null
  return typeof row?.name === 'string' && Number.isInteger(row.pid) &&
    (row.cpuPercent === null || Number.isFinite(row.cpuPercent)) &&
    (row.rss === null || Number.isFinite(row.rss))
}

export type HubInfo = {
  service?: string
  version?: string
}

function validQuota(row: MagpieQuota) {
  return typeof row?.provider === 'string' && !!row.provider.trim() && (row.unavailable == null || typeof row.unavailable === 'boolean') &&
    (row.stale === undefined || typeof row.stale === 'boolean') && (row.usage == null || validTotals(row.usage)) &&
    [row.alias, row.name, row.plan, row.balance, row.readAt, row.until].every(v => v == null || typeof v === 'string') &&
    (row.windows == null || (Array.isArray(row.windows) && row.windows.every(w => typeof w?.name === 'string' &&
      [w.used, w.remaining, w.amount, w.limit].every(n => n == null || Number.isFinite(n)) &&
      [w.display, w.unit, w.resetsAt].every(v => v == null || typeof v === 'string'))))
}

function validTotals(row: MagpieTotals) {
  return row && [row.calls, row.errors, row.input, row.output, row.reasoning, row.cache_read, row.cache_write, row.unpriced]
    .every(n => Number.isSafeInteger(n) && n >= 0) && [row.cost, row.credits].every(n => n == null || Number.isFinite(n))
}

function validBreakdown(rows?: MagpieBreakdown[]) {
  return rows == null || (Array.isArray(rows) && rows.every(row => validTotals(row) &&
    [row.model, row.name, row.provider, row.label].every(v => v == null || typeof v === 'string')))
}

/** host/hub 管理：host 注册表、配对码、agent 重启、置顶/待办偏好文档。 */
export const hostsRpc = {
  async hostOverview(this: TransportCore, hostId: string, signal: AbortSignal): Promise<HostSession[]> {
    const url = this.urlForHost(hostId, SESSION_PATH.Overview)
    if (!url) throw new Error('请选择已连接的 Host')
    const res = await this.fetch(url, { cache: 'no-store' }, { forceRelay: true, hubLevel: true, timeoutMs: 6000, signal })
    const data = await readRpcJson(res) as { hostId?: string; rows?: HostSession[] } | undefined
    if (!res.ok || data?.hostId !== hostId || !Array.isArray(data.rows)) throw new Error('无法读取会话概览')
    return data.rows.filter(row => row?.sessionId && typeof row.runtimeId === 'string' &&
      typeof row.cwd === 'string' && typeof row.title === 'string' && Number.isFinite(row.at) &&
      ['approval', 'question', 'running', 'compacting', 'failed', 'finished'].includes(row.state))
  },

  async magpieUsage(this: TransportCore, hostId: string, period: MagpiePeriod, signal?: AbortSignal, mode?: MagpieMode): Promise<MagpieSnapshot> {
    const query = new URLSearchParams({ period })
    if (mode) query.set('mode', mode)
    const path = SESSION_PATH.MagpieUsage + '?' + query
    const res = await this.fetch(this.url(path), { cache: 'no-store' }, { signal, timeoutMs: 13_000 })
    if (res.status === 404 || res.status === 405) throw new Error('请升级这台机器的 Capri Host 以查看 Magpie 用量。')
    const raw = await readRpcJson(res)
    assertHubOk(res, raw, '无法读取 Magpie 额度与用量')
    const data = requireRpcObject(raw, path, res.status) as Partial<MagpieSnapshot>
    if (data.hostId !== hostId) throw new Error('Host 已切换，请重新打开额度面板。')
    const usage = data.usage
    if (!Array.isArray(data.quotas) || !data.quotas.every(validQuota) ||
      (data.refreshing !== undefined && typeof data.refreshing !== 'boolean') ||
      ![data.usageError, data.quotaError].every(v => v == null || typeof v === 'string') ||
      (usage ? usage.period !== period || !validTotals(usage) ||
        ![usage.providers, usage.models, usage.agents, usage.series].every(validBreakdown) ||
        ![usage.retried, usage.canceled, usage.sessionCount].every(n => n == null || (Number.isSafeInteger(n) && n >= 0)) : !data.usageError)
    ) throw new Error('Magpie 返回的数据格式异常')
    return data as MagpieSnapshot
  },

  async hostPerformance(this: TransportCore, hostId: string, signal?: AbortSignal): Promise<HostPerformance> {
    const path = SESSION_PATH.HostPerformance
    const res = await this.fetch(this.url(path), { cache: 'no-store' }, { signal, timeoutMs: 10_000 })
    if (res.status === 404 || res.status === 405) throw new Error('请升级这台机器的 Capri Host 以查看性能数据。')
    const raw = await readRpcJson(res)
    assertHubOk(res, raw, '无法读取 Host 性能数据')
    const data = requireRpcObject(raw, path, res.status)
    if (data.hostId !== hostId) throw new Error('Host 已切换，请重新打开性能面板。')
    if (
      !Number.isInteger(data.logicalCpus) ||
      (data.cpuPercent !== null && !Number.isFinite(data.cpuPercent)) ||
      !Number.isFinite(data.memoryUsed) || !Number.isFinite(data.memoryTotal) ||
      !isProcessPerformance(data.capri) || !Array.isArray(data.agents) ||
      !data.agents.every(isProcessPerformance)
    ) throw new Error('Host 性能数据格式错误')
    return data as HostPerformance
  },

  /**
   * GET /api/info — hub 自报的服务名与构建版本。公开端点；local 模式没有
   * hub 可问，调用方先用 prefsOrigin() 判断。
   */
  async hubInfo(this: TransportCore): Promise<HubInfo> {
    const origin = this.prefsOrigin()
    if (!origin) throw new Error('仅 Hub 模式支持读取 Hub 版本')
    const res = await this.fetch(`${origin}/api/info`, {}, { hubLevel: true })
    const data = (await readRpcJson(res)) as
      | { service?: string; version?: string }
      | undefined
    assertHubOk(res, data, 'hub info failed')
    return { service: data?.service, version: data?.version }
  },

  /**
   * GET /api/stats — hub 的调试快照。订阅者面板只消费 relay 段；
   * 老 hub 没有该字段时返回空对象，不阻塞订阅者名单。
   */
  async hubStats(this: TransportCore): Promise<HubStats> {
    const origin = this.prefsOrigin()
    if (!origin) throw new Error('仅 Hub 模式支持读取 Hub 统计')
    const statsPath = '/api/stats'
    const res = await this.fetch(`${origin}${statsPath}`, {}, { hubLevel: true })
    const data = (await readRpcJson(res)) as HubStats | undefined
    assertHubOk(res, data, 'hub stats failed')
    return { relay: data?.relay }
  },

  async listHosts(this: TransportCore): Promise<{ hosts: HostInfo[]; defaultHostId?: string }> {
    // hubLevel：host 列表是 hub 级数据（不带 ?host=），与选中 host
    // 无关——host 切换的 abort 风暴（setHost → abortInflight）不能打断
    // 它，否则 hosts_changed 广播触发的 refreshHosts 会静默失败、列表
    // 不更新；StrictMode 双挂载的 disconnect 同样不能 abort 它。
    const url = this.apiBase() + SESSION_PATH.Hosts
    const handed = freshHostRegistry(url)
    if (handed) return { hosts: handed.hosts, defaultHostId: handed.defaultHostId }
    const res = await this.fetch(url, {}, { hubLevel: true })
    const data = (await readRpcJson(res)) as
      | { hosts?: HostInfo[]; defaultHostId?: string; authRequired?: boolean }
      | undefined
    assertHubOk(res, data, 'hosts failed')
    const snap: HostRegistrySnapshot = {
      hosts: data?.hosts ?? [],
      defaultHostId: data?.defaultHostId,
      authRequired: data?.authRequired,
    }
    rememberHostRegistry(url, snap)
    return { hosts: snap.hosts, defaultHostId: snap.defaultHostId }
  },

  async pairingCode(this: TransportCore): Promise<{ code: string; expiresAt?: string; ttl?: number }> {
    if (this.mode !== 'hub') throw new Error('仅 Hub 模式支持查看配对码')
    const res = await this.fetch(`${this.apiBase()}/api/pairing`)
    const data = (await readRpcJson(res)) as
      | { code?: string; expiresAt?: string; ttl?: number }
      | undefined
    assertHubOk(res, data, 'pairing failed')
    if (!data?.code) {
      throw new Error(responseError(data) || `pairing failed (${res.status})`)
    }
    return { code: data.code, expiresAt: data.expiresAt, ttl: data.ttl }
  },

  async rotatePairingCode(this: TransportCore): Promise<{ code: string; expiresAt?: string }> {
    if (this.mode !== 'hub') throw new Error('仅 Hub 模式支持轮换配对码')
    const res = await this.fetch(`${this.apiBase()}/api/pairing/rotate`, { method: 'POST' })
    const data = (await readRpcJson(res)) as
      | { code?: string; expiresAt?: string }
      | undefined
    assertHubOk(res, data, 'rotate failed')
    if (!data?.code) {
      throw new Error(responseError(data) || `rotate failed (${res.status})`)
    }
    return { code: data.code, expiresAt: data.expiresAt }
  },

  async renameHost(this: TransportCore, hostId: string, hostName: string): Promise<void> {
    if (this.mode !== 'hub') throw new Error('仅 Hub 模式支持修改 Host')
    const res = await this.fetch(`${this.apiBase()}/api/hosts/${encodeURIComponent(hostId)}/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostName }),
    })
    assertHubOk(res, await readRpcJson(res), 'rename failed')
    // 注册表刚被写：交接快照作废，随后的 refreshHosts 必须问真实数据。
    clearHostRegistryHandoff()
  },

  async unpairHost(this: TransportCore, hostId: string): Promise<void> {
    if (this.mode !== 'hub') throw new Error('仅 Hub 模式支持删除 Host')
    const res = await this.fetch(`${this.apiBase()}/api/hosts/${encodeURIComponent(hostId)}`, {
      method: 'DELETE',
    })
    assertHubOk(res, await readRpcJson(res), 'unpair failed')
    // 注册表刚被写：同 renameHost，作废交接快照。
    clearHostRegistryHandoff()
  },

  /**
   * GET /api/prefs — 拉取置顶/待办文档 + 当前版本（版本用于排障与对账）。
   */
  async getPrefs(this: TransportCore): Promise<{ prefs: HubPrefsDoc; version: number }> {
    const origin = this.prefsOrigin()
    if (!origin) throw new Error('仅 Hub 模式支持置顶/待办持久化')
    // hubLevel：hub 级请求，不参与 host 切换的 abortInflight 风暴——
    // 否则启动时与 refreshHosts（自动选中 host → setHost → abort）并发
    // 的 prefs 拉取每次都被中止，置顶/待办永远同步不过来。
    const res = await this.fetch(`${origin}/api/prefs`, { cache: 'no-store' }, { hubLevel: true })
    const data = (await readRpcJson(res)) as
      | { prefs?: HubPrefsDoc; version?: number }
      | undefined
    assertHubOk(res, data, 'prefs read failed')
    return {
      prefs: data?.prefs ?? {},
      version: typeof data?.version === 'number' ? data.version : 0,
    }
  },

  /**
   * PUT /api/prefs {prefs} — hub 按条目**合并**并回合并后的权威文档。
   * 合并不需要条件写：陈旧端只贡献自己真正改过的条目，不可能覆盖别端
   * 更新的记录。
   */
  async putPrefs(
    this: TransportCore,
    prefs: HubPrefsDoc,
  ): Promise<{ version: number; prefs?: HubPrefsDoc }> {
    const origin = this.prefsOrigin()
    if (!origin) throw new Error('仅 Hub 模式支持置顶/待办持久化')
    const res = await this.fetch(
      `${origin}/api/prefs`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefs }),
      },
      // hubLevel：同上，回写不被 host 切换的 abort 风暴打断。
      { hubLevel: true },
    )
    const data = (await readRpcJson(res)) as
      | { version?: number; prefs?: HubPrefsDoc }
      | undefined
    assertHubOk(res, data, 'prefs write failed')
    return {
      version: typeof data?.version === 'number' ? data.version : 0,
      // 没有文档 ≠ 空文档：保留 undefined，让调用方区分「hub 确认了合并结果」
      // 与「只回了 200、没有权威文档可对账」。
      ...(data?.prefs && typeof data.prefs === 'object' ? { prefs: data.prefs } : {}),
    }
  },
}
