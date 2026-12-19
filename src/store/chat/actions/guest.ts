import { paneOf } from '../../paneScope'
import type { GuestIdentity, GuestSessionItem, GuestSessionState, HostStatus } from '../../../api/types'
import type { ChatState, SetState } from '../types'
import { resetSessionState } from '../reset'
import { loadHistoryWithTaskProbe } from '../loadHistory'
import { captureAsyncScope, isAsyncScopeCurrent } from '../globals'
import { runtimeCatalog } from '../runtimes'
import { acceptHost, requireHostUpgrade } from '../hostProtocol'

/**
 * 访客模式（只读）的 store 切片。
 *
 * 身份由启动链从 GET /api/access-role 取到后写入；此后绝大多数写操作在
 * 入口直接拒绝（见各 action 里的 guest 守卫），hub 侧也会再拒一次——前端
 * 守卫是为了给出「访客模式为只读」的即时反馈，不是安全边界。
 */

import { isGuestState, setGuestActive } from '../guestMode'

export { isGuestState, blockGuestWrite } from '../guestMode'

/**
 * 从 /api/status 里取出访客可用的那部分会话状态。
 *
 * hub 给访客的 status 已经删掉了 pendingRequests / roster，只把「你正在看
 * 的这个会话」压成 sessionState + busy + awaitingInput + pendingInput；
 * v2 hub 固定提供这几个字段。status 没覆盖当前会话时返回 undefined，
 * 访客状态行就当没有状态可显示，而不是猜一个。
 */
function readGuestStatus(status: HostStatus, sessionId: string): GuestSessionState | undefined {
  if (status.sessionId !== sessionId) return undefined
  const state = status.sessionState
  if (state == null) return undefined
  const pi = status.pendingInput
  return {
    sessionState: state,
    busy: status.busy === true,
    awaitingInput: status.awaitingInput === true,
    ...(pi && pi.count > 0
      ? {
          pendingInput: {
            kind: pi.kind,
            count: pi.count,
            ...(pi.receivedAt != null ? { receivedAt: pi.receivedAt } : {}),
          },
        }
      : {}),
  }
}

export function guestActions(set: SetState, get: () => ChatState) {
  const { transport } = paneOf(get)
  let latestRefresh: Promise<void> | undefined
  let sessionsRevision = 0
  // 首次切换、Hub hello 和状态行可能同时读 status。最后发出的请求接手
  // 尚未开始的回放，先安装本会话的授权目录，再并行读活动与历史。
  function refreshGuestStatus(sid = get().sessionId): Promise<void> {
    const { guestIdentity, sessionId, workspaceEpoch } = get()
    if (!guestIdentity || !sid || sid !== sessionId) return Promise.resolve()
    const scope = captureAsyncScope(get, sid)
    const current = () => workspaceEpoch === get().workspaceEpoch &&
      guestIdentity.guest.id === get().guestIdentity?.guest.id && isAsyncScopeCurrent(get, scope)
    const refresh: Promise<void> = transport.status().catch(() => null).then(async status => {
      if (!current()) return
      if (latestRefresh !== refresh) return latestRefresh
      const s = get()
      const initial = s.historyLoading && !s.historySessionId
      const reconnect = !!s.hostId && s.runtimeHost !== s.hostId
      const matched = status?.sessionId === sid && (!status.hostId || status.hostId === s.hostId)
      const cwd = s.cwd || (matched && status.cwd) || ''
      if (matched) {
        if (!acceptHost(set, s, status)) return
        const runtimeId = status.runtimeId
        set({
          ...runtimeCatalog(s.hostId, status.runtimes), cwd,
          sessions: runtimeId ? [{ sessionId: sid, runtimeId, cwd }] : [], workspaces: [],
          guestSessionState: readGuestStatus(status, sid),
        })
      } else if (status) {
        set({ guestSessionState: undefined })
      }
      // 断线使旧连接上的加载失效。即便旧请求尚未归还 loading，也要重建。
      if (get().hostUpgradeRequired || !initial && !(reconnect && matched)) return
      await loadHistoryWithTaskProbe(get, sid, cwd)
      if (!current() || latestRefresh !== refresh) return
      if (matched) {
        transport.emitLocal({ type: 'ready', ...status, sessionId: sid, cwd,
          hostId: s.hostId, hostName: s.hostName ?? status.hostName })
      }
      set({ phaseText: '只读 · 历史' })
    })
    latestRefresh = refresh
    return refresh
  }
  return {
    /** 启动链写入访客身份（null = 管理员）。 */
    setGuestIdentity: (identity: GuestIdentity | null) => {
      // 模块级镜像供 chat store 之外的模块读（见 guestMode.ts）。
      setGuestActive(identity != null)
      if (!identity) {
        set({ guestIdentity: undefined, guestSessions: [], guestSessionState: undefined })
        return
      }
      set({ guestIdentity: identity, guestSessions: identity.sessions })
    },

    /**
     * 从顶栏 host 列表切进访客视图：身份 + 会话视图一起换。
     *
     * 必须整份复位会话态：管理员的当前会话属于另一个身份，沿用会让访客壳
     * 的「首条白名单会话」加载守卫（historyLoadedAt / entryCount）直接早退，
     * 滚动区停在管理员那边的旧内容上。
     */
    enterGuestSession: (identity: GuestIdentity) => {
      transport.setGuestMode(identity)
      setGuestActive(true)
      const first = identity.sessions[0]
      resetSessionState(set, {
        guestIdentity: identity,
        guestSessions: identity.sessions,
        conn: 'ready',
        phaseText: '只读 · 历史',
        ...(first?.hostId
          ? {
              selectedHostId: first.hostId,
              hostId: first.hostId,
              ...(first.hostName ? { hostName: first.hostName } : {}),
            }
          : {}),
      })
    },

    /** 重新拉一次白名单（refresh 后或从设置里加/删会话时）。 */
    refreshGuestSessions: async () => {
      const { guestIdentity, workspaceEpoch } = get()
      if (!guestIdentity) return
      const revision = ++sessionsRevision
      try {
        const sessions = await transport.guestSessions()
        if (revision !== sessionsRevision || guestIdentity !== get().guestIdentity || workspaceEpoch !== get().workspaceEpoch) return
        set({ guestSessions: sessions, guestIdentity: { ...guestIdentity, sessions } })
      } catch {
        /* 网络失败：保留现有白名单 */
      }
    },

    /**
     * 访客切换会话：换订阅 + 只读加载历史。
     *
     * 不走 continueSession —— 后者会发 `session/load`（agent 侧写操作）。
     * 这里只做 `setHost` + `subscribe(host, session)` + `loadHistory`，读的是
     * host 持久化的 updates.jsonl。
     */
    switchGuestSession: async (item: GuestSessionItem) => {
      if (!isGuestState(get())) return
      if (!item.hostId || !item.sessionId) return
      const sid = item.sessionId
      const cwd = item.cwd ?? ''
      // host 锚点必须在发起加载**之前**就位：loadHistory 用调用前的
      // selectedHostId/hostId 作为「这份快照归谁」的凭据，而 hub 的 hello
      // 随时会经 refreshHosts 补上这两项（访客壳挂载时它们还是 undefined）。
      // 晚写一步，在途快照就会被判成「会话已被切走」而静默早退，滚动区
      // 永久停在「加载会话…」（线上访客链接实测）。
      resetSessionState(set, {
        selectedHostId: item.hostId,
        hostId: item.hostId,
        hostName: item.hostName,
        sessionId: sid, runtimeHost: undefined, runtimes: undefined,
        hostUpgradeRequired: false,
        cwd,
        conn: 'ready',
        phaseText: '只读 · 历史',
        historyLoading: true,
      })
      transport.sendGuestSubscribe(item.hostId, sid)
      if (get().hosts?.find(h => h.hostId === item.hostId)?.upgradeRequired) return requireHostUpgrade(set, get())
      await refreshGuestStatus(sid)
    },

    refreshGuestStatus,

    /**
     * 退出访客：切回管理员令牌（那把本来就没被顶掉），复位会话视图，由 App
     * 重新跑启动链（管理员密钥还在就直接进主界面，不在就回门禁）。
     */
    exitGuestSession: () => {
      transport.exitGuestMode()
      setGuestActive(false)
      resetSessionState(set, {
        hostUpgradeRequired: false,
        guestIdentity: undefined,
        guestSessions: [],
        guestSessionState: undefined,
      })
    },
  } satisfies Partial<ChatState>
}
