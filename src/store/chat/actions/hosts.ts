import { paneOf, type PaneOwner } from '../../paneScope'
import { hostHello } from '../../../api/hostProtocol'
import { clearHostRegistryHandoff } from '../../../api/rpc/hosts'
import { currentExtension, feature } from '../extensions'
import { queueFor } from '../../promptQueue'
import { queueAccess } from '../queueAccess'
import { sessionInUse } from '../workspace'
import { loadStr, removeKey, saveStr } from '../../../lib/storage'
import type { HostInfo, HostStatus } from '../../../api/types'
import type { HostSession } from '../../../api/types/sessions'
import type { ChatState, SetState } from '../types'
import { streamFor } from '../stream'
import { globalsFor } from '../globals'
import { toolsFor } from '../tools'
import { resetToolFillCache } from '../historyFill'
import { resetSessionState } from '../reset'
import { selectRuntimeModel } from '../runtimeModel'
import { toastFor } from '../../toast'
import { uiFor } from '../../ui'
import { KEY } from '../../../lib/keys'
import { peekDeepLink } from '../../../lib/deepLink'
import { initialPaneView } from '../../../lib/splitPane'
import { blockGuestWrite, isGuestState } from '../guestMode'
import { turnIsLive } from '../turnStatus'
import { markPromptDelivery } from '../send'
import { sealThought } from '../stream'
import { hostDisconnected, needsHostHandshake, runtimeCatalog, viewRuntime } from '../runtimes'
import { restoreRuntimeMode } from '../runtimeModes'
import { acceptHost, requireHostUpgrade } from '../hostProtocol'
import { beginPendingRead, syncPendingForSession } from '../pending'
import { pendingPrompt, promptTarget } from '../localPrompts'

/**
 * 直播静默探针：busy 且这么久没有任何 live 事件，就去查一次 host 心跳。
 *
 * 为什么需要它：host↔hub 的上行断掉时，FE↔hub 的 /ws/fe 仍然好着——界面上
 * 只是"不再更新"，与"模型在长时间思考"完全同形。hub 的快速 503 只覆盖
 * 用户动作，靠 hub 自己广播 host-offline 又太慢；静默两秒先探一次心跳，
 * 用户不必盯着不动的界面猜。
 *
 * 而 hub 每收到一个 host 上行帧就刷新 HostInfo.LastSeen（busy 时心跳 1s
 * 一拍、空闲 5s 一拍），并按自己的时钟算出 lastSeenAgeMs 一起下发。查一次
 * 就能把「host 活着只是在思考」和「host 已经不出声了」分开——前者 age
 * 是新鲜的，后者停住了。
 */
export const SILENCE_PROBE_AFTER_MS = 2_000

/**
 * lastSeen 超过这个年龄就认为心跳停了。busy 心跳 1 秒一拍，这里留三拍
 * 余量（3.5s）：心跳是可丢的非关键入队，事件爆发时的队列压力、长 GC、
 * 笔记本睡眠唤醒都可能连丢一两拍，太紧会把「忙」误判成「断」。
 *
 * 这只是 UI 的暂定结论：真正判定归 hub（host-offline / 快速 503），
 * 探针只负责提前把「连接中断」说给用户听。
 */
export const HOST_HEARTBEAT_STALE_MS = 3_500

export type HostSilenceVerdict = 'alive' | 'silent' | 'unknown'

/**
 * 读一次注册表，判断选中 host 的心跳是否还在更新。
 *
 * 纯读：不改任何回合状态、不发提示。判定归 hub（host-offline / 中继快速
 * 失败），这里只为 UI 提供"该不该说一声"的依据。
 *
 * 只看 hub 算好的 lastSeenAgeMs，绝不拿 lastSeen 减浏览器时钟：两个时间戳
 * 来自两台机器，时钟差几秒就会把一条健康心跳算成 "停了"，长工具调用期间
 * 会直接误报「Host 连接中断」。v2 hub 每帧都算出该字段，缺失按刚收到
 * 心跳处理。
 */
export async function probeHostHeartbeat(
  selectedHostId: string | undefined, owner?: PaneOwner,
): Promise<HostSilenceVerdict> {
  const { transport } = paneOf(owner)
  if (!selectedHostId) return 'unknown'
  let hosts: HostInfo[]
  try {
    ;({ hosts } = await transport.listHosts())
  } catch {
    // 连注册表都拿不到：那是 FE↔hub 的问题，由 hub-ws 提示负责，不在这里
    // 下结论（误报成 host 断线会更糟）。
    return 'unknown'
  }
  const sel = hosts.find((h) => h.hostId === selectedHostId)
  if (!sel || !sel.online) return 'silent'
  // v2 hub 总会算好 age；真缺了就当刚收到（不拿 lastSeen 减本机时钟）。
  const ageMs = sel.lastSeenAgeMs ?? 0
  return ageMs >= HOST_HEARTBEAT_STALE_MS ? 'silent' : 'alive'
}

/** 注册表只证明链路断开。仍在等待 HTTP 回执的发送由请求自身收口。 */
function handleHostOfflineTurn(
  set: SetState,
  get: () => ChatState,
) {
  const { transport } = paneOf(get)
  const { clearStreamBuf } = streamFor(get)
  const s = get()
  const started = s.turnStartedAt
  const accepted = s.promptAcceptedAt
  const lastLive = transport.lastLiveEventAt()
  const sawLive = started != null && lastLive != null && lastLive >= started
  if (sawLive) return

  // 已受理：回合在 host 上跑着，本端只是收不到输出。保持 busy，别把用户
  // 引向"重发"——重发会被 host 判为重号而静默丢弃，看起来像又发失败了。
  if (accepted != null) {
    if (s.conn === 'busy' || s.conn === 'ready') {
      // 空闲态的 idleStatusLine 优先读 statusText；不清掉上一次操作回执，
      // 「已送达，等待 Host 恢复连接…」会被它遮住。
      set({ phaseText: '已送达，等待 Host 恢复连接…', statusText: '' })
    }
    return
  }

  if (!turnIsLive(s) || started == null) return
  const row = s.entries.find((e) => e.id === s.lastSentPromptId)
  if (row?.kind === 'user' && row.delivery === 'sending') {
    set({ phaseText: 'Host 已离线，等待消息回执…', statusText: '' })
    return
  }
  const after = sealThought(s)
  clearStreamBuf()
  set({
    ...after,
    conn: 'error',
    statusText: '',
    phaseText: '',
    pendingOptimisticUserId: undefined,
    awaitingNext: false,
    turnStartedAt: undefined,
    entries: markPromptDelivery(after.entries, s.lastSentPromptId, 'unknown'),
  })
}

/** 入口绑定用户行，避免点击旧消息时误发最新一条。 */
export function resendUndeliveredPrompt(
  set: SetState,
  get: () => ChatState,
  userId?: string,
): boolean {
  const s = get()
  if (sessionInUse(s) || hostDisconnected(s)) return false
  const row = s.entries.find((e) => e.id === (userId ?? s.lastSentPromptId))
  if (!row || row.kind !== 'user' || row.delivery !== 'not_delivered') return false
  const promptId = row.promptId ?? (row.id === s.lastSentPromptId ? s.currentPromptId : undefined)
  if (!promptId) return false
  const target = promptTarget(s)
  const record = target && pendingPrompt(target, promptId)
  if (record && record.delivery !== 'not_delivered') return false
  if (turnIsLive(s) && !queueAccess(s).followUp) return false
  if (s.historyLoading) return false
  const blocks = row.retryBlocks ?? (row.images?.length ? [
    ...(row.text ? [{ type: 'text' as const, text: row.text }] : []),
    ...row.images.map((img) => ({
      type: 'image' as const,
      data: img.data,
      mimeType: img.mimeType ?? 'image/png',
    })),
  ] : undefined)
  void get().send(record?.text ?? row.text, record?.blocks ?? blocks, {
    promptId, questionTimeoutSecs: record?.questionTimeoutSecs,
    onLocalEcho() {
      set(state => ({
        entries: state.entries.filter(entry => entry.id !== row.id && !(entry.kind === 'error' && entry.retryUserId === row.id)),
      }))
    },
  })
  return true
}

export function hostActions(set: SetState, get: () => ChatState) {
  const { clearContinueSessionTimer, clearPeerSessionLoad, runtime } = globalsFor(get)
  const { usePromptQueue } = queueFor(get)
  const { clearSuppressedTools } = toolsFor(get)
  const { clearStreamBuf } = streamFor(get)
  const { useUiStore } = uiFor(get)
  const { pushToast } = toastFor(get)
  const { target, transport } = paneOf(get)
  let pendingJump: { hostId: string; generation: number; row: HostSession } | undefined
  const openDestination = async (status: HostStatus, destination: HostSession) => {
    const matches = status.roster?.filter(row => row.sessionId === destination.sessionId)
    if (matches?.length !== 1 || matches[0].runtimeId !== destination.runtimeId ||
        (matches[0].cwd && matches[0].cwd !== destination.cwd)) {
      pushToast('会话状态已变化，请重新选择')
      return
    }
    if (!get().sessions.some(row => row.sessionId === destination.sessionId && row.runtimeId === destination.runtimeId)) {
      set({ sessions: [...get().sessions.filter(row => row.sessionId !== destination.sessionId), destination] })
    }
    await get().continueSession(destination.sessionId, destination.cwd)
  }
  // 注册表应用（含首次自动选 host）：set 列表 + 离线/删除提示 + 挑选
  // 默认 host。数据来源由调用方决定——refreshHosts 拉 GET /api/hosts；
  // hub 的 WS hello 已携带同一份快照（含 defaultHostId）时直接复用，
  // 打开页面省掉一次跨网往返（见 conn.ts hello 分支）。
  const applyHostRegistry = async (
    hosts: HostInfo[],
    defaultHostId: string | undefined,
    request: number,
  ) => {
    // 访客：注册表只剩白名单里的 host，选中哪台由「当前会话」决定——
    // 不走 switchHost（它会清会话视图），也不探本机近路。
    if (isGuestState(get())) {
      const { guestSessions, sessionId, selectedHostId } = get()
      const cur = guestSessions.find(s => s.sessionId === sessionId && (!selectedHostId || s.hostId === selectedHostId))
      const hostId = cur?.hostId ?? transport.getHost() ?? undefined
      // 选中 host 掉线/恢复：与管理员同一条 hub 层提示（访客顶栏也显示）。
      if (hostId) {
        const sel = hosts.find((h) => h.hostId === hostId)
        const err = get().layerErrors.hub
        if (sel?.upgradeRequired) {
          requireHostUpgrade(set, get())
        } else if (sel && !sel.online && err?.id !== 'host-offline') {
          get().stopTopTaskPolling?.()
          set({ runtimeHost: undefined, workspaceEpoch: (get().workspaceEpoch ?? 0) + 1 })
          get().setLayerError('hub', {
            id: 'host-offline',
            level: 'error',
            message: `Host「${sel.hostName}」连接中断，正在重连…`,
            at: Date.now(),
          })
        } else if (sel && sel.online && (err?.id === 'host-offline' || get().hostUpgradeRequired)) {
          void get().refreshGuestStatus?.()
          get().setLayerError('hub', undefined)
        }
      }
      set({
        hosts,
        ...(hostId ? { selectedHostId: hostId } : {}),
        ...(hostId
          ? {
              hostId,
              hostName:
                hosts.find((h) => h.hostId === hostId)?.hostName ??
                cur?.hostName ??
                get().hostName,
            }
          : {}),
      })
      return
    }
    set({ hosts })
    const s = get()
    // 选中 host 掉线/恢复：hub 层提示（id 精确清除，不影响
    // hub-ws 等其他 hub 层错误）。
    if (s.selectedHostId) {
      const sel = hosts.find((h) => h.hostId === s.selectedHostId)
      if (sel?.upgradeRequired) return requireHostUpgrade(set, s)
      const cur = s.layerErrors.hub
      if (sel && !sel.online && cur?.id !== 'host-offline') {
        get().stopTopTaskPolling?.()
        set({ runtimeHost: undefined, pending: [], xaiRequests: [], workspace: undefined, emptyWorktreeBusy: false,
          workspaceEpoch: (s.workspaceEpoch ?? 0) + 1 })
        handleHostOfflineTurn(set, get)
        if (get().layerErrors.hub?.id !== 'hub-ws') {
          get().setLayerError('hub', {
            id: 'host-offline',
            level: 'error',
            message: `Host「${sel.hostName}」连接中断，正在重连…`,
            at: Date.now(),
          })
        }
      } else if (sel && sel.online && (cur?.id === 'host-offline' || cur?.id === 'host-status')) {
        get().setLayerError('hub', undefined)
      }
      // A Hub registry reconnect has no device capabilities. Re-negotiate
      // without applying a foreign session snapshot to the current view.
      if (sel?.online && needsHostHandshake(s)) {
        const generation = runtime.sessionSwitchGen
        const merge = beginPendingRead(get)
        const status = await transport.status()
        if (request !== registryRequest || get().selectedHostId !== sel.hostId || get().workspaceEpoch !== s.workspaceEpoch ||
            status.hostId !== sel.hostId || !get().hosts.find((h) => h.hostId === sel.hostId)?.online) return
        if (s.runtimeHost && (get().conn !== s.conn || !status.ready || status.bootError)) return
        const upgrading = get().hostUpgradeRequired
        if (!acceptHost(set, get(), status)) return
        if (upgrading || (status.sessionId && !get().sessionId && !get().draftActive)) {
          transport.emitLocal(hostHello(status))
          return
        }
        const catalog = runtimeCatalog(status.hostId, status.runtimes, status.defaultRuntimeId)
        const detached = s.recovery && s.sessionId && s.cwd && status.ready && status.sessionId !== s.sessionId &&
          !status.roster?.some(item => item.sessionId === s.sessionId) && generation === runtime.sessionSwitchGen
        const connection = get().conn
        const recovered = connection !== 'ready' && connection !== 'busy' && status.ready
        set({ ...catalog,
          ...(detached ? { recovery: { ...s.recovery, reattach: true } } : {}),
          ...(status.bootError ? { conn: 'error', phaseText: '' }
            : status.ready === false && connection !== 'busy' ? { conn: 'connecting', phaseText: '启动中…' }
            : recovered ? { conn: 'ready', phaseText: '就绪' } : {}),
          ...(generation === runtime.sessionSwitchGen ? merge(status.pendingRequests) : {}),
          deviceAgent: status.agentDisplay,
          sessionStats: undefined, lastUsageEvent: undefined, lastUsageSeq: undefined, statsFreshAt: undefined, statsScopeKey: undefined, modelWriting: undefined, modelCatalogScope: undefined, modelDeferred: undefined,
          ...(catalog.runtimeChoice !== get().runtimeChoice ? { draftDirectories: undefined, pendingMode: undefined, modeWriting: undefined, pendingModel: undefined } : {}),
          workspace: status.workspace, workspaceEpoch: (s.workspaceEpoch ?? 0) + 1 })
        if (detached) return
        if (status.bootError) get().setLayerError('host', { level: 'error', message: status.bootError, at: Date.now() })
        else if (recovered) get().setLayerError('host', undefined)
        if (pendingJump && status.ready && !status.bootError) {
          const jump = pendingJump
          pendingJump = undefined
          if (jump.hostId === sel.hostId && jump.generation === runtime.sessionSwitchGen && get().draftActive && !get().sessionId) {
            const opening = openDestination(status, jump.row)
            void get().refreshSessionLists(0)
            return opening
          }
        }
        if (generation === runtime.sessionSwitchGen && s.sessionId && get().sessionId === s.sessionId) {
          const row = Array.isArray(status.roster) ? status.roster.find(item => item?.sessionId === s.sessionId) : undefined
          restoreRuntimeMode(get, set, row?.runtimeMode)
        }
        void get().refreshGitInfo()
        if (get().sessionId && get().cwd && !get().historyLoading) void get().refreshRunningTasks(get().sessionId!, get().cwd!)
      }
      if (sel) return
      // 当前 host 已被外部删除（另一标签页 unpair / hub 侧清理）：它不在
      // 列表里，上面的离线提示分支根本不会触发，不清掉选择就会一直顶着
      // 一个不存在的 host、要手动刷页才能恢复。落回下方重新挑选。
      if (!target) removeKey(KEY.host)
      set({ selectedHostId: undefined })
      // 一台都不剩时没有可连的 host（下面也挑不出 pick），整份落到空状态；
      // 还有别的 host 时交给 switchHost 自己做全套视图复位。
      if (hosts.length === 0) {
        set({ hostId: undefined, hostName: undefined })
        get().resetToEmpty()
      }
    }
    // First selection. 本机优先只给「页面本身就跑在本机 host 上」的场景
    // （内嵌前端 / Vite 代理，localBase 为空）——那里残留的远程
    // capri-fe.host 会把 localhost 调试拐成「连不上本地」。远程站探测出的
    // 127.0.0.1 近路（getLocalBase 非空）只是一条加速通路，不该盖掉用户在这
    // 个 origin 上显式选过的 host，否则永远回到本机、切不到 Hub 中继节点。
    //
    // 每次注册表更新都把最新列表交给 transport：近路按端口上「应答者自报的身份」
    // 认领（8765 是每台 capri-host 的默认端口，同一端口号在不同机器上指向不同
    // host），由它据此作废旧端口、补探还没验过的端口（见 discoverLocalHost）。
    if (transport.getConnectionMode() === 'hub') {
      await transport.discoverLocalHost(hosts)
    }
    if (request !== registryRequest || get().selectedHostId) return
    const localId = transport.getLocalHostId()
    const local = localId ? hosts.find((h) => h.hostId === localId) : undefined
    const paneHost = target?.hostId
    const deepLinkHostId = !paneHost ? peekDeepLink()?.hostId : undefined
    const deepLinkHost = deepLinkHostId ? hosts.find((h) => h.hostId === deepLinkHostId) : undefined
    const saved = paneHost ?? loadStr(KEY.host)
    const remembered = saved ? hosts.find((h) => h.hostId === saved) : undefined
    const first = transport.getLocalBase()
      ? remembered?.online
        ? remembered
        : local
      : local
    const pick =
      (paneHost ? remembered : undefined) ??
      deepLinkHost ??
      first ??
      remembered ??
      hosts.find((h) => h.hostId === defaultHostId) ??
      hosts.find((h) => h.online) ??
      hosts.find((h) => h.local) ??
      hosts[0]
    if (pick) void get().switchHost(pick.hostId)
  }

  let registryRequest = 0
  return {
    refreshHosts: async (snap?: { hosts: HostInfo[]; defaultHostId?: string }) => {
      const request = ++registryRequest
      try {
        if (get().selectedHostId) clearHostRegistryHandoff()
        const { hosts, defaultHostId } = snap ?? (await transport.listHosts())
        if (request !== registryRequest) return
        await applyHostRegistry(hosts, defaultHostId, request)
      } catch {
        /* ignore */
      }
    },

  switchHost: async (hostId, destination?: HostSession) => {
    // 访客的 host 由白名单会话决定（switchGuestSession 换订阅），
    // 不开放整台 host 的切换。
    if (blockGuestWrite(get(), '访客模式下请切换会话')) return
    // 本地模式锁定本机：host 切换只在 hub 模式有效（也不写
    // localStorage capri-fe.host，避免残留状态）。
    if (transport.getConnectionMode() !== 'hub') return
    pendingJump = undefined
    if (hostId === get().selectedHostId) {
      if (destination && (get().sessions.some(row => row.sessionId === destination.sessionId && row.runtimeId && row.runtimeId !== destination.runtimeId) ||
          (get().sessionId === destination.sessionId && viewRuntime(get()) && viewRuntime(get()) !== destination.runtimeId))) {
        pushToast('会话所属 Agent 已变化，请刷新后重新选择')
        return
      }
      if (destination && destination.sessionId === get().sessionId && destination.pending) {
        await syncPendingForSession(destination.sessionId, get, set, runtime.sessionSwitchGen)
        return
      }
      if (destination && destination.sessionId !== get().sessionId) {
        if (get().historyLoading || get().historyLoadingMore) {
          pushToast('正在加载会话，请稍后再试')
          return
        }
        if (!get().sessions.some(row => row.sessionId === destination.sessionId)) {
          set({ sessions: [...get().sessions, destination] })
        }
        await get().continueSession(destination.sessionId, destination.cwd)
      }
      return
    }
    const queue = usePromptQueue.getState()
    if (queue.editLock) {
      const from = get().selectedHostId
      await queue.cancelEdit()
      if (get().selectedHostId !== from || get().guestIdentity) return
    }
    clearContinueSessionTimer()
    clearPeerSessionLoad()
    get().stopTopTaskPolling?.()
    const routeReady = transport.setHost(hostId)
    if (!target) saveStr(KEY.host, hostId)
    const host = get().hosts.find((h) => h.hostId === hostId)
    const emptyCwdByHost = get().emptyCwdByHost ?? {}
    clearSuppressedTools()
    resetToolFillCache(get)
    clearStreamBuf()
    // 换 host 先经统一会话复位清空全部会话态（含 usage / sessionStatus /
    // todos / goalState / mcpServers 等状态栏芯片数据源——目标 host 处于
    // 无活跃会话的空状态时不会触发 loadHistory，漏清会把上一台 host 的
    // 上下文状态留在 WorkspaceBar 最右侧），再覆盖 host 级字段。
    const ui = useUiStore.getState()
    ui.setCancelPanelOpen(false)
    ui.setQueuePanelOpen(false)
    const switchEpoch = (get().workspaceEpoch ?? 0) + 1
    resetSessionState(set, {
      selectedHostId: hostId,
      hostUpgradeRequired: false,
      hostId,
      runtimeHost: undefined, deviceAgent: undefined,
      workspace: undefined,
      workspaceEpoch: switchEpoch,
      runtimes: undefined,
      runtimeChoice: undefined,
      hostName: host?.hostName,
      historyOpen: false,
      // 空状态工作目录按 host 隔离：切换到哪个 host 就显示哪个 host
      // 自己选过的目录（未选则等待用户选择），绝不沿用别的
      // host 的路径。
      draftDirectories: undefined,
      emptyCwd: emptyCwdByHost[hostId] ?? undefined,
      emptyCwdByHost,
      ...(!get().selectedHostId ? initialPaneView(target, hostId) : {}),
      ...(destination ? { draftActive: true } : {}),
      // 模型 id 只对产生它的那台 host 有意义：空状态下选的模型（等新会话
      // 下发）不能带到另一台 host 的目录里。
      pendingMode: undefined, modeWriting: undefined, pendingModel: undefined,
      homeDir: undefined,
      sessions: [],
      completedNotices: {},
      workspaces: [],
      workspaceLoading: false,
      modes: undefined,
      // 换 host 即换连接：清空分层错误栈，新 host 的状态由 hello 快照
      // 重新驱动。
      layerErrors: {},
      conn: 'connecting',
      phaseText: host ? '连接中…' : 'Host 未配对',
    })
    const myGen = runtime.sessionSwitchGen
    // 在握手途中点「新对话」会复位会话，但草稿仍要等这台 Host 的目录和 Agent 能力。
    const currentSwitch = () => {
      const state = get()
      const waitingDraft = state.draftActive && !state.runtimeHost && state.workspaceEpoch === switchEpoch
      return state.selectedHostId === hostId && (myGen === runtime.sessionSwitchGen || waitingDraft)
    }
    // 近路候选等验证完成；已知端口由其他设备占用时，首批请求直接走中继。
    await routeReady
    if (!currentSwitch()) return
    if (get().hosts.find(h => h.hostId === hostId)?.upgradeRequired) return requireHostUpgrade(set, get())
    // 会话列表与目录分组可并行预取。运行时私有设置由 store 在握手授权后读取。
    // 先清掉两台列表的节流窗口：新 host 的数据是另一份，不能因为上一台
    // 刚刷过就把这一台的首轮推迟到 400ms 后。
    get().resetListRefreshGates()
    void get().refreshSessionLists(1, { switchEpoch })
    // Apply the host's status snapshot through the normal hello path so
    // model state, pending requests and busy flags hydrate consistently.
    try {
      const st = await transport.status()
      if (!currentSwitch() || (st.hostId && st.hostId !== hostId)) return
      transport.emitLocal(hostHello(st))
      if (!destination || !currentSwitch() || get().runtimeHost !== hostId) return
      await openDestination(st, destination)
    } catch {
      if (!currentSwitch()) return
      if (destination && myGen === runtime.sessionSwitchGen && !get().runtimeHost) {
        pendingJump = { hostId, generation: myGen, row: destination }
      }
      // Host 不可达：丢弃未落库的流式缓冲并取消 rAF，避免残留 flush
      // 在错误态之后把 conn 重新顶回 busy。
      clearStreamBuf()
      set({ conn: 'error', phaseText: 'Host 不可达' })
      get().setLayerError('hub', {
        id: 'host-status',
        level: 'error',
        message: `Host「${host?.hostName ?? hostId}」不可达`,
        at: Date.now(),
      })
      return
    }
  },

  renameHost: async (hostId, hostName) => {
    try {
      await transport.renameHost(hostId, hostName)
      // 本地乐观更新 + 后台刷新注册表（hub 也会广播 hosts_changed）。
      set({
        hosts: get().hosts.map((h) =>
          h.hostId === hostId ? { ...h, hostName } : h,
        ),
      })
      if (get().selectedHostId === hostId) set({ hostName })
      void get().refreshHosts()
      pushToast('Host 名称已更新')
      return true
    } catch (e) {
      pushToast(`修改 Host 失败: ${e instanceof Error ? e.message : String(e)}`)
      return false
    }
  },

  deleteHost: async (hostId) => {
    const host = get().hosts.find((h) => h.hostId === hostId)
    try {
      await transport.unpairHost(hostId)
      // 删掉的是当前选中 host：清掉选择，让 refreshHosts 重新挑选
      // （持久化选择一并清除，避免下次进页面选中一个已删除的 host）。
      if (get().selectedHostId === hostId) {
        if (!target) removeKey(KEY.host)
        set({ selectedHostId: undefined })
      }
      // refreshHosts 直接以新注册表为准（不依赖 hosts_changed 广播）。
      const remaining = get().hosts.filter((h) => h.hostId !== hostId)
      set({
        hosts: remaining,
        // 一个 host 都不剩时清掉 host 展示态（下拉兜底显示 Local Host）。
        ...(remaining.length === 0
          ? { hostId: undefined, hostName: undefined }
          : {}),
      })
      await get().refreshHosts()
      pushToast(`Host「${host?.hostName ?? hostId}」已删除`)
      return true
    } catch (e) {
      pushToast(`删除 Host 失败: ${e instanceof Error ? e.message : String(e)}`)
      return false
    }
  },

  /**
   * 用户显式切换某台 host 的通路（host 列表菜单）。近路默认是开的，这里
   * 主要给「反悔退回中继」和「重新试一次直连」用。
   * - `relay` 只关掉这台的近路，注册表与 hub 登录都不动；
   * - `direct` 重新走一遍先探再问：先拿 hub 那把探，探不过再问这台的钥匙。
   */
  setHostRoute: async (hostId, choice) => {
    // 纯 local 没有「中继」可言（页面本身就是这台 host），菜单也不给点。
    if (transport.getConnectionMode() !== 'hub') return
    transport.setRouteChoice(hostId, choice)
    const name = get().hosts.find((h) => h.hostId === hostId)?.hostName ?? hostId
    if (choice === 'relay') {
      pushToast(`Host「${name}」改走 Hub 中继`)
    } else {
      await transport.verifyLocalRoute(hostId)
      if (transport.activeRouteFor(hostId) !== 'direct') {
        pushToast(`Host「${name}」还需要它自己的钥匙，先继续走 Hub 中继`)
      } else {
        pushToast(`Host「${name}」已改为本机直连`)
      }
    }
    // 通路状态存在 transport 里，store 无感；复制一份 hosts 触发列表重绘，
    // 行上的「直连 / 中继」标记才会跟着变。
    set({ hosts: get().hosts.slice() })
  },

  // 用户显式重启当前 host 的 agent（host 从不自动重启——只报错）。
  // 重启期间在飞回合被中断且不重试；成功/失败都走 toast，状态变化
  // 由 host 的 live 事件（error / ready）自然驱动。
  restartAgent: async () => {
    const restart = feature(get(), 'restart')
    if (!restart) return false
    const current = currentExtension(get, restart.key)
    try {
      await restart.run()
      if (!current()) return false
      pushToast('Agent 已重启')
      return true
    } catch (e) {
      if (!current()) return false
      pushToast(`重启 Agent 失败: ${e instanceof Error ? e.message : String(e)}`)
      return false
    }
  },

  fetchPairingCode: async () => {
    try {
      return await transport.pairingCode()
    } catch (e) {
      pushToast(`获取配对码失败: ${e instanceof Error ? e.message : String(e)}`)
      throw e
    }
  },

  rotatePairingCode: async () => {
    try {
      const next = await transport.rotatePairingCode()
      pushToast('已生成新配对码，旧码立即失效')
      return next
    } catch (e) {
      pushToast(`轮换配对码失败: ${e instanceof Error ? e.message : String(e)}`)
      throw e
    }
  },

  setModel: async (id: string, effort?: string, options?: { contextWindow?: number; fast?: boolean }) => {
    await selectRuntimeModel(get, set, id, effort, options)
  },
  } satisfies Partial<ChatState>
}
