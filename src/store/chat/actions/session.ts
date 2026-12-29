import { paneOf } from '../../paneScope'
import { archiveMaskFor, filterWorkspaceGroups } from '../archiveMask'
import { feature } from '../extensions'
import { statsReader } from '../metrics'
import { applyCatalog, preferredModel, modelAccess, readModels, validChoice } from '../modelCatalog'
import { agentDefaults, setAgentDefaults } from '../../agentDefaults'
import { confirmSelection } from '../runtimeModel'
import { canChooseAgentPreset, draftMode, runtimeModeSnapshot } from '../runtimeModes'
import type { RuntimeModels } from '../../../api/rpc/runtimes'
import { requestDelivery } from '../../../api/transport'
import { workspaceCan, workspaceCwd, workspaceScope } from '../workspace'
import { repoNameFromCwd } from '../../historyGroups'
import { loadStr, saveStr } from '../../../lib/storage'
import type { SessionInfo, WorkspaceGroup, WorkspaceSummary } from '../../../api/types'
import type { ChatState, SetState } from '../types'
import { globalsFor, captureAsyncScope, isAsyncScopeCurrent } from '../globals'
import { permissionSeedMeta } from '../modePersist'
import { toolsFor } from '../tools'
import { resetSessionState } from '../reset'
import { streamFor } from '../stream'
import { preserveLiveSessionSummary } from '../sessionIdentity'
import { beginRosterRead, preserveRosterCensus } from '../rosterPatch'
import { KEY } from '../../../lib/keys'
import { pendingPrefsSync, usePins } from '../../historyPins'
import { blockGuestWrite, isGuestState } from '../guestMode'
import { turnIsLive } from '../turnStatus'
import { createRefreshGate } from '../refreshGate'
import { toastFor } from '../../toast'
import { currentRuntime, newRuntime, sessionCapability } from '../runtimes'

/** workspace-list-recent 每页条数（初始 limit，「加载更多」每次 +50）。 */
const WORKSPACE_RECENT_PAGE = 50

/** 失败后补试的间隔（只补一次；这段时间不占闸门）。 */
const RETRY_DELAY_MS = 4000

/** 会话列表展示模式偏好的 localStorage 键（'recent' | 'full'，缺省 recent）。 */
const WORKSPACE_MODE_KEY = KEY.workspaceMode

type ListOptions = Parameters<ChatState['refreshSessionLists']>[1]

export class UnconfirmedSessionError extends Error {}

// 仅处理创建请求本身。模型和权限预检发生在提交前，无需核对会话列表。
function classifyCreationError(error: unknown): never {
  if (!(error instanceof Error)) throw error
  const { httpStatus, code } = error as { httpStatus?: number; code?: unknown }
  const interrupted = error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'AbortError'
  if (!interrupted && requestDelivery(httpStatus, code) !== 'unknown') throw error
  throw new UnconfirmedSessionError(error.message || error.name, { cause: error })
}

function draftSelections(state: ChatState, previousScope: string, update: Partial<ChatState>): Partial<ChatState> {
  if (state.sessionId || !update.emptyCwd) return {}
  const scope = workspaceScope({ ...state, ...update })
  const pendingMode = state.pendingMode?.scope === previousScope
    ? { ...state.pendingMode, scope } : undefined
  const pendingModel = state.pendingModel
  if (!pendingModel || state.modelCatalogScope !== previousScope) return { pendingMode, pendingModel }
  return {
    pendingMode, pendingModel, modelCatalogScope: scope,
    models: state.models, currentModelId: state.currentModelId,
    modelName: state.modelName, reasoningEffort: state.reasoningEffort,
  }
}

/**
 * recent 增量合并：新响应（top-N 摘要）与现有列表按 sessionId 合并——
 * 已有行用新数据原位更新（列表不闪动、不重排），新出现的行 append 到
 * 对应 cwd 分组末尾（分组不存在则新建）；已有而新响应缺失的行按
 * freshLimit 是否覆盖当前展示范围（freshLimit >= currentLimit）决定：
 * 覆盖 → 视为已删除，移除；未覆盖 → 保留（刷新响应晚于加载更多到达
 * 时的竞态保护，避免把更大 limit 的行误删）。
 */
function mergeRecentWorkspaces(
  prev: WorkspaceGroup[],
  fresh: WorkspaceGroup[],
  freshLimit: number,
  currentLimit: number,
): WorkspaceGroup[] {
  const authoritative = freshLimit >= currentLimit
  const freshById = new Map<string, WorkspaceSummary>()
  for (const g of fresh) {
    for (const s of g.sessions) freshById.set(s.sessionId, s)
  }
  const out: WorkspaceGroup[] = []
  for (const g of prev) {
    const rows: WorkspaceSummary[] = []
    for (const s of g.sessions) {
      const f = freshById.get(s.sessionId)
      if (f) {
        rows.push(f)
        freshById.delete(s.sessionId)
      } else if (!authoritative) {
        rows.push(s)
      }
    }
    if (rows.length > 0) out.push({ ...g, sessions: rows })
  }
  // 新增行 append 到对应分组（保持 fresh 的 recent 顺序）；渲染层
  // groupWorkspaces 会重排分组顺序，组内顺序影响有限。
  const byCwd = new Map(out.map((g) => [g.cwd, g]))
  for (const row of freshById.values()) {
    const g = byCwd.get(row.cwd)
    if (g) {
      g.sessions.push(row)
    } else {
      const ng: WorkspaceGroup = { cwd: row.cwd, label: row.cwd, sessions: [row] }
      byCwd.set(row.cwd, ng)
      out.push(ng)
    }
  }
  return out
}

// 统计分组总会话数：recent 分页的终止判定。agent 返回的是前缀超集
// （limit 增大 → 结果只增不减），翻页后总数不再增长即已到顶。
function totalSessions(groups: WorkspaceGroup[]): number {
  return groups.reduce((n, g) => n + g.sessions.length, 0)
}

/** 兜底分组：按现有 sessions 的 cwd 分组（workspace-list 与 recent 都不可用时）。 */
function fallbackGroupsFromSessions(sessions: SessionInfo[]): WorkspaceGroup[] {
  const byCwd = new Map<string, WorkspaceSummary[]>()
  for (const s of sessions) {
    if (!s.cwd) continue
    const list = byCwd.get(s.cwd) ?? []
    list.push({
      sessionId: s.sessionId,
      ...(s.runtimeId ? { runtimeId: s.runtimeId } : {}),
      cwd: s.cwd,
      ...(s.title ? { title: s.title } : {}),
      ...(s.updatedAt ? { updatedAt: s.updatedAt } : {}),
    })
    byCwd.set(s.cwd, list)
  }
  return [...byCwd.entries()].map(([cwd, sessions]) => ({
    cwd,
    label: repoNameFromCwd(cwd),
    sessions,
  }))
}

export function sessionActions(set: SetState, get: () => ChatState) {
  const { transport } = paneOf(get)
  const { pushToast } = toastFor(get)
  const { clearContinueSessionTimer, clearPeerSessionLoad, runtime } = globalsFor(get)
  const { clearSuppressedTools } = toolsFor(get)
  const { clearStreamBuf } = streamFor(get)
  const archiveMask = archiveMaskFor(get)
  /**
   * 两个列表资源各自的刷新闸门。会话列表与工作区摘要的刷新点有十几处
   * （挂载 / hello / ready / sessions_changed / 切 host / 重命名 / 删除 /
   * fork / rewind），一次重连会把它们在同一瞬间走一遍。闸门负责单飞与
   * 尾部合并，见 refreshGate.ts。
   */
  const sessionsGate = createRefreshGate(400, true)
  const workspacesGate = createRefreshGate()

  // switchHost 的两份列表与 status 并发。只有这批请求可以跨过目标设备的
  // 第一次 hello；断线、二次握手和切走再切回仍由 epoch 和 async scope 拦截。
  function captureListEpoch(switchEpoch?: number) {
    const { workspaceEpoch, hostId, selectedHostId, runtimeHost } = get()
    const switching = switchEpoch !== undefined && workspaceEpoch === switchEpoch &&
      !!hostId && hostId === selectedHostId && !runtimeHost
    return (snapshot?: { sessions: SessionInfo[] } | { groups: WorkspaceGroup[] }) => {
      const current = get()
      if (current.workspaceEpoch === workspaceEpoch) return true
      if (!switching || current.workspaceEpoch !== switchEpoch + 1 || current.runtimeHost !== hostId) return false
      if (current.conn !== 'ready' && current.conn !== 'busy') return false
      // 名册须保留 hello 已确认的活跃行。分页摘要可能不含该行或运行时，
      // 只有明确冲突才补拉。重试定时器只需判断连接代次。
      if (!current.sessionId || !snapshot) return true
      const isActive = (row: SessionInfo) => row.sessionId === current.sessionId
      const active = current.sessions.find(isActive)
      const cwd = active?.cwd || current.cwd
      if ('sessions' in snapshot) {
        const incoming = snapshot.sessions.find(isActive)
        if (active?.runtimeId && active.runtimeId !== incoming?.runtimeId) return false
        return !incoming || !cwd || incoming.cwd === cwd
      }
      for (const group of snapshot.groups) {
        const summary = group.sessions.find(isActive)
        if (!summary) continue
        if (active?.runtimeId && summary.runtimeId && summary.runtimeId !== active.runtimeId) return false
        return !cwd || summary.cwd === cwd
      }
      return true
    }
  }

  /**
   * 失败后的一次性补试：隔 `RETRY_DELAY_MS` 再排一轮刷新，等的时候不占
   * 闸门——否则整份列表的刷新都被这一个补试堵住，期间排队的触发还得各自
   * 再等一遍。期间切了 host / 换了会话，旧 scope 作废，补试直接丢掉。
   */
  const retryLater = (run: () => void, scope: ReturnType<typeof captureAsyncScope>) => {
    setTimeout(() => {
      if (!isAsyncScopeCurrent(get, scope)) return
      run()
    }, RETRY_DELAY_MS)
  }

  /** 拉取本体；闸门只包住它，失败后的补试由 retryLater 在闸门外重排。 */
  const pullSessions = async (retry: number, switchEpoch?: number): Promise<void> => {
    // 访客：会话列表由白名单决定（guestSessions），不拉 host 的整份 roster。
    if (get().hostUpgradeRequired || isGuestState(get())) return
    const scope = captureAsyncScope(get)
    const epochCurrent = captureListEpoch(switchEpoch)
    // hub 模式未选中 host：host 级请求没有 ?host= 会打到 hub 根路径
    // 404（数据不在 hub），且选中后（switchHost）自会重新拉取——跳过，
    // 避免启动期无效请求。
    if (transport.getConnectionMode() === 'hub' && !transport.getHost()) return
    const archiveRev = archiveMask.revision()
    const read = beginRosterRead(get)
    try {
      const { sessions } = await transport.listSessions()
      if (!isAsyncScopeCurrent(get, scope) || isGuestState(get())) return
      if (!epochCurrent({ sessions })) {
        if (get().conn === 'ready' || get().conn === 'busy') void refreshSessions(0)
        return
      }
      // 完成提醒不在拉取路径上判：`sessions` 换新数组后由 store 的统一
      // 订阅（store/notifications.ts）比较 busy 转移，见 sessionCompletion.ts。
      // `/api/sessions` 不带 lastTurnSummary：与上一份按会话合并，保住
      // live `last_turn_summary` 写进副行的摘要（见 preserveLiveSessionSummary）。
      const current = get()
      const restoredExternally = archiveMask.reconcileLiveSessions(current.hostId, sessions, archiveRev)
      const hidden = archiveRev !== archiveMask.revision() ? archiveMask.hiddenFor(current.hostId) : undefined
      const visible = hidden?.size ? sessions.filter(row => !hidden.has(row.sessionId)) : sessions
      const active = current.sessions.find(row => row.sessionId === current.sessionId)
      const rows = active?.runtimeId && !visible.some(row => row.sessionId === active.sessionId)
        ? [...visible, { sessionId: active.sessionId, runtimeId: active.runtimeId, cwd: active.cwd }]
        : visible
      set({ sessions: preserveRosterCensus(current.sessions, preserveLiveSessionSummary(current.sessions, rows), read.changed) })
      if (restoredExternally) void refreshWorkspaces(0)
    } catch (e) {
      // 主动 abort（StrictMode 双挂载的 disconnect / host 切换）：请求
      // 作废而非失败，不补试——新一轮挂载/切换自会重新拉取。
      if (e instanceof Error && e.name === 'AbortError') return
      // 启动窗口容错：host 刚重启时 agent 预热 boot（initialize +
      // authenticate）可能超过 fetch 超时，隔一会儿补一次再放弃，避免
      // 首屏会话列表为空。
      if (retry > 0) retryLater(() => { if (epochCurrent()) void refreshSessions(0) }, scope)
    } finally {
      read.finish()
    }
  }

  const pullWorkspaces = async (retry: number, switchEpoch?: number): Promise<void> => {
    // 访客：侧栏不挂载，工作区分组没有消费者。
    if (get().hostUpgradeRequired || isGuestState(get())) return
    const scope = captureAsyncScope(get)
    const epochCurrent = captureListEpoch(switchEpoch)
    const isCurrent = (groups?: WorkspaceGroup[]) => {
      if (!isAsyncScopeCurrent(get, scope)) return false
      if (isGuestState(get())) {
        set({ workspaceLoading: false })
        return false
      }
      if (epochCurrent(groups && { groups })) return true
      if (get().conn === 'ready' || get().conn === 'busy') void refreshWorkspaces(0)
      return false
    }
    // hub 模式未选中 host：同上（refreshSessions），跳过并复位 loading，
    // 避免无效 404 请求与转圈卡死。
    if (transport.getConnectionMode() === 'hub' && !transport.getHost()) {
      set({ workspaceLoading: false })
      return
    }
    set({ workspaceLoading: true })
    /**
     * 失败收口：手里已有的列表原样留着（旧数据也比只剩标题强），一份都
     * 没有时（首屏 / 刚切 host）才用名册拼标题兜底，保证侧栏不白屏。
     * 展示模式不动——一次失败不该把「最近」翻成「全量」。
     */
    const onFailure = () => {
      if (!isCurrent()) return
      set({
        ...(get().workspaces.length === 0
          ? { workspaces: fallbackGroupsFromSessions(get().sessions) }
          : {}),
        workspaceLoading: false,
      })
      if (retry > 0) retryLater(() => { if (epochCurrent()) void refreshWorkspaces(0) }, scope)
    }
    // 本地记忆的展示模式偏好：full → 直接全量；recent（默认）→ 分页。
    if (loadStr(WORKSPACE_MODE_KEY) === 'full') {
      try {
        const workspaces = await transport.workspaceList()
        if (!isCurrent(workspaces)) return
        set({
          workspaces: filterWorkspaceGroups(workspaces, archiveMask.hiddenFor(get().hostId)),
          workspaceLoading: false,
          workspaceListMode: 'full',
          workspaceRecentHasMore: false,
        })
      } catch (e) {
        // 主动 abort：作废而非失败，不补试不兜底。
        if (e instanceof Error && e.name === 'AbortError') {
          if (isCurrent()) set({ workspaceLoading: false })
          return
        }
        onFailure()
      }
      return
    }
    try {
      const limit = get().workspaceRecentLimit
      const { groups, count } = await transport.workspaceListRecent(limit)
      if (!isCurrent(groups)) return
      const filtered = filterWorkspaceGroups(groups, archiveMask.hiddenFor(get().hostId))
      const merged = mergeRecentWorkspaces(get().workspaces, filtered, limit, limit)
      set({
        workspaces: merged,
        workspaceLoading: false,
        workspaceListMode: 'recent',
        // count < limit 不代表没有更多：候选里可能混入被过滤的隐藏
        // 会话（subagent），导致实际返回 < limit。只要还有数据就乐观
        // 置位，真到末尾由 workspaceLoadMore 的总数增长判定终止。
        workspaceRecentHasMore: count > 0,
      })
    } catch (e) {
      // 主动 abort（StrictMode 双挂载的 disconnect / host 切换）：作废
      // 而非失败，不补试不兜底。恢复 loading，避免刷新按钮/中央加载态卡住。
      if (e instanceof Error && e.name === 'AbortError') {
        if (isCurrent()) set({ workspaceLoading: false })
        return
      }
      onFailure()
    }
  }

  const refreshSessions = (retry = 1, opts?: ListOptions) =>
    sessionsGate(() => pullSessions(retry, opts?.switchEpoch), opts)

  const refreshWorkspaces = (retry = 1, opts?: ListOptions) =>
    workspacesGate(() => pullWorkspaces(retry, opts?.switchEpoch), opts)

  return {
  refreshSessions,

  refreshWorkspaces,

  /**
   * 会话名册与工作区摘要一起刷新：两者在同一批时机同时失效（挂载 /
   * sessions_changed / 重命名 / fork / 删除 / rewind / 切 host），散着写
   * 容易只刷一侧。各自仍走自己的闸门（互不合并节流窗口），这里只等两次
   * 刷新都收尾；只失效单个列表的路径（workspaceLoadMore 等）仍用原 action。
   */
  refreshSessionLists: async (retry = 1, opts?: ListOptions) => {
    await Promise.all([
      refreshSessions(retry, opts),
      refreshWorkspaces(retry, opts),
    ])
  },

  /** 切 host：两个列表都要立刻重来一遍，且不继承上一台的节流窗口。 */
  resetListRefreshGates: () => {
    sessionsGate.reset()
    workspacesGate.reset()
    archiveMask.clearHost()
  },

  workspaceLoadMore: async () => {
    const cur = get()
    // 仅 recent 分页模式可加载更多（全量模式 hasMore 恒 false，双保险）。
    if (cur.workspaceListMode !== 'recent') return
    if (cur.workspaceRecentLoadingMore || !cur.workspaceRecentHasMore) return
    set({ workspaceRecentLoadingMore: true })
    try {
      const nextLimit = cur.workspaceRecentLimit + WORKSPACE_RECENT_PAGE
      const { groups } = await transport.workspaceListRecent(nextLimit)
      const prev = get().workspaces
      const filtered = filterWorkspaceGroups(groups, archiveMask.hiddenFor(get().hostId))
      const merged = mergeRecentWorkspaces(
        prev,
        filtered,
        nextLimit,
        cur.workspaceRecentLimit,
      )
      set({
        workspaces: merged,
        workspaceRecentLimit: nextLimit,
        // recent 响应是前缀超集：翻页后总数不再增长 = 新页里没有可见
        // 会话 = 已到顶（count 本身受隐藏会话过滤，不能作为判定依据）。
        workspaceRecentHasMore: totalSessions(merged) > totalSessions(prev),
        workspaceRecentLoadingMore: false,
      })
    } catch {
      // 加载更多失败：保留原 limit / hasMore，按钮恢复可重试。
      set({ workspaceRecentLoadingMore: false })
    }
  },

  switchWorkspaceListMode: async (mode) => {
    if (get().workspaceListMode === mode) return
    set({ workspaceLoading: true })
    try {
      if (mode === 'full') {
        const workspaces = await transport.workspaceList()
        saveStr(WORKSPACE_MODE_KEY, 'full')
        set({
          workspaces: filterWorkspaceGroups(workspaces, archiveMask.hiddenFor(get().hostId)),
          workspaceLoading: false,
          workspaceListMode: 'full',
          workspaceRecentHasMore: false,
        })
      } else {
        // 切回最近：直接用当前 limit 拉取（不再叠加 50）。
        const limit = get().workspaceRecentLimit
        const { groups, count } = await transport.workspaceListRecent(limit)
        saveStr(WORKSPACE_MODE_KEY, 'recent')
        const filtered = filterWorkspaceGroups(groups, archiveMask.hiddenFor(get().hostId))
        const merged = mergeRecentWorkspaces(
          get().workspaces,
          filtered,
          limit,
          limit,
        )
        set({
          workspaces: merged,
          workspaceRecentLimit: limit,
          workspaceLoading: false,
          workspaceListMode: 'recent',
          workspaceRecentHasMore: count > 0,
        })
      }
    } catch {
      // 切换失败（旧 agent 无 recent / 全量失败）：保持原模式与数据，
      // 恢复可重试。
      set({ workspaceLoading: false })
    }
  },

  compactSession: async (customInstructions?: string) => {
    const s = get()
    if (blockGuestWrite(s)) return
    if (!s.sessionId || !sessionCapability(s, 'compact')) {
      pushToast('当前会话不支持压缩')
      return
    }
    if (customInstructions?.trim() && currentRuntime(s)?.capabilities.compactNoArgs) {
      pushToast('当前 Agent 只支持无参数压缩，请直接输入 /compact')
      return
    }
    if (s.conn !== 'ready' || turnIsLive(s) || s.historyLoading || s.historyLoadingMore || s.modelWriting || s.compaction) {
      pushToast('请在会话空闲时压缩上下文')
      return
    }
    const scope = captureAsyncScope(get, s.sessionId)
    const compaction = { sessionId: s.sessionId }
    const current = () => isAsyncScopeCurrent(get, scope) && get().compaction === compaction
    set({ compaction, statusText: '正在压缩上下文…', phaseText: 'Compacting…' })
    try {
      await transport.compactSession(s.sessionId, customInstructions)
      if (!current()) return
      set({ compaction: undefined, statusText: '上下文已压缩', phaseText: '就绪' })
    } catch (error) {
      if (!current()) return
      set({ compaction: undefined, statusText: '', phaseText: '就绪' })
      pushToast(`压缩失败：${error instanceof Error ? error.message : String(error)}`)
    }
  },

  refreshSessionStats: statsReader(set, get),

  refreshGitInfo: async () => {
    const s = get()
    if (!s.sessionId || !s.cwd) return
    const scope = captureAsyncScope(get, s.sessionId, s.cwd)
    if (!s.guestIdentity && !workspaceCan(s, 'gitRead')) return
    const workspace = workspaceScope(s)
    const epoch = ++runtime.gitInfoEpoch
    try {
      const info = await transport.gitInfo(s.sessionId, s.cwd)
      if (!isAsyncScopeCurrent(get, scope)) return
      // 探盘在飞时 git_head_changed 已写入新分支：丢掉这份过期响应，
      // 否则外部 checkout 会先亮再被旧结果打回。
      if (runtime.gitInfoEpoch !== epoch || workspaceScope(get()) !== workspace) return
      // 降级保护：git_head_changed 事件携带 agent 的三路 worktree 检测
      // 结果（linked / standalone grok clone / worktree DB），host 轮询
      // 探测（rev-parse + marker 兜底）仍可能漏判纯 DB label 记录。
      // 事件已给出 isWorktree:true 而轮询说 false
      // 时保留事件值——轮询只是兜底，不能把已对齐的显示降级回去；分支
      // 缺失时 worktree 字段也不再被清零。
      const prev = get().gitInfo
      const downgrade = prev?.isWorktree === true && !info.isWorktree && !info.mainRepo
      // Empty branch = not a git repo (or detached without a name) — hide
      // the status-bar branch entirely rather than showing "(detached)".
      set({
        gitInfo: {
          branch: info.branch ? info.branch : null,
          isWorktree: downgrade ? true : !!info.isWorktree,
          mainRepo: downgrade ? (prev.mainRepo ?? null) : (info.mainRepo ?? null),
        },
      })
    } catch {
      /* ignore — keep whatever git_head_changed delivered */
    }
  },

  newSession: async (cwd?: string, opts: { idempotencyKey?: string } = {}) => {
    if (get().hostUpgradeRequired || blockGuestWrite(get())) return undefined
    const cur = get()
    const startCwd = cwd ?? workspaceCwd(cur)
    if (!startCwd?.trim()) { pushToast('请先选择工作目录'); return }
    const runtimeId = newRuntime(cur)
    if (!runtimeId) { pushToast('当前设备没有可用的运行时'); return }
    // Any in-flight session switch (grace-window callback / async loads)
    // must not re-anchor after a fresh session starts.
    clearContinueSessionTimer()
    clearPeerSessionLoad()
    get().stopTopTaskPolling()
    clearSuppressedTools()
    clearStreamBuf()
    const target = { ...cur, sessionId: undefined }
    const access = modelAccess(target)
    const pending = !cur.sessionId && access.write ? cur.pendingModel : undefined
    if (cur.pendingModel && !pending && !cur.sessionId) {
      pushToast('当前设备或运行时尚未确认所选模型')
      return
    }
    const draft = cur.sessionId ? undefined : draftMode(cur)
    const draftDirectories = !cur.sessionId && (startCwd === cur.emptyCwd || cur.emptyWorktree) ? cur.draftDirectories : undefined
    if (draftDirectories?.length && !currentRuntime(cur)?.capabilities.additionalDirectories) {
      pushToast('当前运行时不支持附加工作目录')
      return
    }
    const agentPreset = draft?.agentPreset?.id
    if (agentPreset && !canChooseAgentPreset(cur)) {
      pushToast('当前运行时无法确认所选对话模式')
      return
    }
    resetSessionState(set, { draftActive: true, newSessionPending: true, pendingModel: pending, emptyCwd: startCwd, draftDirectories })
    const newSessionGen = runtime.sessionSwitchGen
    const hostScope = captureAsyncScope(get)
    const creationScope = workspaceScope(get())
    if (draft) set({ pendingMode: { ...draft, scope: creationScope } })
    try {
      const sync = pendingPrefsSync()
      if (sync) await sync
      if (workspaceScope(get()) !== creationScope) return
      const defaults = agentDefaults(cur.hostId, runtimeId)
      const selectedPermission = draft?.patch?.permission
      const permission = selectedPermission ?? defaults?.permission
      const grokMode = feature(target, 'mode')
      const inheritMeta = grokMode && permission
        ? { yoloMode: permission === 'always-approve', autoMode: permission === 'auto' }
        : grokMode && feature(cur, 'mode') ? permissionSeedMeta(cur) : undefined
      const runtimeMode = grokMode ? undefined : permission ? { ...draft?.patch, permission } : draft?.patch
      if (runtimeMode && currentRuntime(target)?.capabilities.sessionModes !== true) {
        pushToast('当前运行时无法确认所选权限')
        return
      }
      if (runtimeMode?.agentPreset && currentRuntime(target)?.capabilities.agentPresetSwitch !== true) {
        pushToast('当前运行时无法确认所选对话模式')
        return
      }
      if (!selectedPermission && permission && runtimeMode) {
        const modes = await transport.runtimeModes(runtimeId)
        if (workspaceScope(get()) !== creationScope) return
        if (!modes.options.some(option => option.value === permission)) {
          pushToast('上次选择的权限已不可用，请重新选择权限')
          return
        }
      }
      let runtimeModel = pending ?? preferredModel(get())
      if (runtimeModel) {
        // 显式选择必须确认。Hub 记忆在这台设备上无法验证时仍可用 Agent 默认值建会话。
        const preview = await readModels(get, set).catch((error: unknown) => {
          if (pending) throw error
          return null
        })
        if (workspaceScope(get()) !== creationScope || preview === undefined) return
        if (pending) {
          runtimeModel = get().pendingModel
          if (runtimeModel?.modelId !== pending.modelId || !validChoice(get().models, runtimeModel)) return
        } else {
          runtimeModel = preview ? preferredModel(get(), get().models) : undefined
          if (!runtimeModel) pushToast('所选模型或思考强度在当前设备上不可用，将使用 Agent 默认模型', { type: 'info' })
        }
      }
      const res = await transport.newSession({
        runtimeId,
        ...(draftDirectories?.length ? { additionalDirectories: draftDirectories } : {}),
        ...(agentPreset ? { agentPreset } : {}),
        ...(runtimeMode ? { runtimeMode } : {}),
        ...(runtimeModel ? {
          runtimeModel: runtimeModel.modelId,
          runtimeEffort: runtimeModel.reasoningEffort,
          runtimeFast: runtimeModel.fast,
          runtimeContextWindow: runtimeModel.contextWindow,
        } : {}),
        cwd: startCwd,
        ...(inheritMeta ? { meta: inheritMeta } : {}),
        ...(opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
      }).catch(classifyCreationError)
      if (newSessionGen !== runtime.sessionSwitchGen || !isAsyncScopeCurrent(get, hostScope) || workspaceScope(get()) !== creationScope) return
      // 锚定 sessionId，不等 SSE ready（ready 到达时幂等覆盖）。空状态
      // 发送消息时依赖这一点：newSession 返回后即可继续发 prompt。
      const sid = (res as { sessionId?: unknown } | null)?.sessionId
      if (typeof sid === 'string' && sid) {
        // session/new 响应是权威：新会话必然 idle + 空。POST 窗口期内
        // 可能被旧 hello/busy 污染（conn='busy'、turnStartedAt 残留、
        // loadHistory(S1) 在飞）——锚定时整体复位回合状态，杜绝
        // turnIsLive() 对新会话误判成忙（否则第一条消息会走 enqueue
        // 排队而不是直发，且可能被双 Enter 再次发送）。
        const created = res as { cwd?: string; runtimeId?: string; models?: RuntimeModels; modes?: unknown; warning?: string }
        if (created.runtimeId && created.runtimeId !== runtimeId) throw new Error('会话运行时归属不匹配')
        const directory = created.cwd || startCwd
        const sessions = get().sessions
        set({
          sessionId: sid,
          draftActive: false,
          cwd: directory,
          currentModelId: undefined, modelName: undefined, reasoningEffort: undefined, models: [],
          sessions: sessions.some((item) => item.sessionId === sid)
            ? sessions.map((item) => item.sessionId === sid ? { ...item, runtimeId, cwd: directory } : item)
            : [...sessions, { sessionId: sid, runtimeId, cwd: directory }],
          conn: 'ready',
          phaseText: '就绪',
          awaitingNext: false,
          turnStartedAt: undefined,
          currentPromptId: undefined,
          genRate: undefined,
          // 全新会话无历史可载：上个会话残留的加载失败提示不适用。
          historyLoadError: undefined,
          historyLoading: false,
          historyLoadingMore: false,
          pendingOptimisticUserId: undefined,
          openAssistantId: undefined,
          openThoughtId: undefined,
          currentStreamStartMs: undefined,
          lastCompletedTurn: undefined,
          liveStream: null,
        })
        const fallbackMode = runtimeMode || agentPreset ? { ...runtimeMode, ...(agentPreset ? { agentPreset } : {}) } : undefined
        const snapshot = runtimeModeSnapshot(get(), created.modes ?? fallbackMode)
        set({ runtimeModeSnapshot: snapshot })
        if (selectedPermission && (grokMode || snapshot?.permission === selectedPermission)) {
          setAgentDefaults(cur.hostId, runtimeId, { permission: selectedPermission })
        }
        if (usePins.getState().fePrefs.autoTodoNewSession) {
          usePins.getState().setTodoStatus(sid, 'todo')
        }
        const anchored = workspaceScope(get())
        if (runtimeModel) {
          try {
            if (!await confirmSelection(get, set, runtimeModel, created)) return
          } catch (error) {
            if (workspaceScope(get()) === anchored) pushToast(error instanceof Error ? error.message : '未确认模型，首条消息未发送')
            return
          }
          if (workspaceScope(get()) !== anchored) return
          if (pending && access.preference) setAgentDefaults(cur.hostId, runtimeId, runtimeModel)
        } else if (created.models) applyCatalog(get(), set, created.models)
        // 状态栏 git 分支不会自己回来：resetSessionState 清掉了 gitInfo，
        // 而 host 为新会话广播的 ready 在 POST 响应之前发出（先 Broadcast
        // 再写响应），到达时本端尚未锚定 sid、被 ready 守卫当"非当前会话"
        // 丢弃——之后 done 不触发、空闲会话不发 git_head_changed、hello 只
        // 在重连时来，分支就一直缺失。与 continueSession 锚定后补拉同款。
        void get().refreshGitInfo()
        void get().refreshSessions()
        return sid
      }
      return undefined
    } catch (error) {
      if (workspaceScope(get()) !== creationScope) return
      if (error instanceof UnconfirmedSessionError) {
        await get().refreshSessions()
        if (workspaceScope(get()) !== creationScope) return
      }
      throw error
    } finally {
      if (runtime.sessionSwitchGen === newSessionGen) {
        set({ newSessionPending: false, ...(get().sessionId ? { draftDirectories: undefined, pendingMode: undefined, pendingModel: undefined } : {}) })
      }
    }
  },

  resetToEmpty: (cwd) => {
    const state = get()
    if (blockGuestWrite(state)) return
    clearContinueSessionTimer()
    clearPeerSessionLoad()
    state.stopTopTaskPolling()
    clearSuppressedTools()
    clearStreamBuf()
    const previousScope = workspaceScope(state)
    resetSessionState(reset => set({ ...reset, ...draftSelections(state, previousScope, reset) }), {
      draftActive: true,
      historyOpen: false,
      emptyCwd: cwd,
      emptyCwdByHost: cwd ? { [state.hostId ?? 'default']: cwd } : {},
    }, get)
  },

  setEmptyCwd: (cwd) => {
    // 目录属于具体某台 host 的文件系统：按当前 hostId 记忆，切换 host
    // 时互不污染。local 模式 hostId 为空 → 'default' 单键，语义不变。
    const state = get()
    const hostKey = state.hostId ?? 'default'
    const update = {
      draftActive: true,
      emptyCwd: cwd,
      draftDirectories: undefined,
      workspaceEpoch: (state.workspaceEpoch ?? 0) + 1,
      emptyWorktree: false, emptyWorktreeBusy: false, emptyWorktreeLabel: undefined,
      emptyCwdByHost: { ...state.emptyCwdByHost, [hostKey]: cwd },
    }
    set({ ...update, ...draftSelections(state, workspaceScope(state), update) })
  },

  setEmptyWorktree: (on) => {
    // 开关只表达意图：worktree 在首条消息发出时才创建（TUI 的 worktree
    // 模式同款语义）。关掉开关同时清掉名称与进行中标志，避免下次打开时
    // 带上一次留下的名字。
    set(
      on
        ? { emptyWorktree: true }
        : { emptyWorktree: false, emptyWorktreeLabel: undefined, emptyWorktreeBusy: false },
    )
  },

  setEmptyWorktreeLabel: (label) => set({ emptyWorktreeLabel: label }),
  } satisfies Partial<ChatState>
}
