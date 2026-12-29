import { paneOf } from '../paneScope'
import { questionTimeout } from '../historyPins'
import { canUseImages, modelAccess, readModels } from './modelCatalog'
import { markSessionInUse, sessionInUse, workspaceCan, workspaceScope } from './workspace'
import type { ContentBlock } from '../../api/types'
import { AgentTurnError } from '../../api/client'
import { UnconfirmedSessionError } from './actions/session'
import { queueFor, qid, isBashBlocks, promptAttachments, userRowText } from '../promptQueue'
import type { ChatState, SetState } from './types'
import { createEmptyStateWorktree } from './emptyWorktree'
import { nid } from './ids'
import { streamFor, sealAssistantStream, sealThought } from './stream'
import { turnTimersFor } from './turnLifecycle'
import { turnIsLive } from './turnStatus'
import { toastFor } from '../toast'
import { captureAsyncScope, isAsyncScopeCurrent } from './globals'
import { blockGuestWrite } from './guestMode'
import { confirmSelection } from './runtimeModel'
import { modeControl } from './commandAccess'
import { draftMode, runtimeModeSnapshot } from './runtimeModes'
import { setAgentDefaults } from '../agentDefaults'
import { hostDisconnected, newRuntime, viewRuntime } from './runtimes'
import { queueAccess } from './queueAccess'
import { promptTarget, trackPrompt, updateDelivery } from './localPrompts'

async function applyPendingControls(get: () => ChatState, set: SetState, sessionId: string) {
  const state = get()
  const patch = draftMode(state)?.patch
  const choice = state.pendingModel
  const scope = workspaceScope(state)
  const current = () => workspaceScope(get()) === scope
  const { transport } = paneOf(get)
  const runtime = viewRuntime(state)
  set({ modeWriting: scope, modelWriting: scope })
  try {
    const control = modeControl(state)
    if (patch && control) {
      const permission = patch.permission
      if (permission) {
        if (permission !== 'normal' && permission !== 'always-approve' && permission !== 'auto') {
          throw new Error('当前运行时无法确认所选权限')
        }
        await control.set(permission, sessionId)
        if (!current()) return false
        set({ permissionMode: permission === 'normal' ? undefined : permission })
        setAgentDefaults(state.hostId, runtime, { permission })
      }
      if (patch.plan != null) {
        await control.set(patch.plan ? 'plan' : 'default', sessionId)
        if (!current()) return false
        set({ planMode: patch.plan })
      }
      set({ pendingMode: undefined })
    } else if (patch) {
      const modes = await transport.setRuntimeMode(runtime, sessionId, patch)
      if (!current()) return false
      if ((patch.permission && modes.permission !== patch.permission) ||
        (patch.plan != null && modes.plan !== patch.plan) ||
        (patch.agentPreset && modes.agentPreset !== patch.agentPreset)) throw new Error('运行时未确认对话模式或权限')
      set({ pendingMode: undefined, runtimeModeSnapshot: runtimeModeSnapshot(get(), modes) })
      if (patch.permission) setAgentDefaults(state.hostId, runtime, { permission: patch.permission })
    }
    if (choice) {
      const options = choice.fast == null ? choice.contextWindow : { fast: choice.fast, contextWindow: choice.contextWindow }
      const result = await transport.setModel(choice.modelId, choice.reasoningEffort, sessionId, options)
      if (!current()) return false
      if (!await confirmSelection(get, set, choice, result ?? {})) {
        if (current()) set({ pendingModel: choice, modelDeferred: true })
        return false
      }
      if (!current()) return false
      set({ pendingModel: undefined, modelDeferred: false })
      if (modelAccess(state).preference) setAgentDefaults(state.hostId, runtime, choice)
    }
    return true
  } catch (error) {
    if (current()) {
      if (choice) set({ pendingModel: choice, modelDeferred: true })
      toastFor(get).pushToast(error instanceof Error ? error.message : '未确认会话设置，消息未发送')
    }
    return false
  } finally {
    if (get().modeWriting === scope) set({ modeWriting: undefined, modelWriting: undefined })
  }
}

export const DIRECTORY_TOAST = 'working-directory-required'

export interface SendOptions {
  fromShell?: boolean
  promptId?: string
  steer?: boolean
  questionTimeoutSecs?: number
  onLocalEcho?: (target: 'turn' | 'queue', promptId: string) => void
}

export function needsWorkingDirectory(state: ChatState): boolean {
  return !state.sessionId && !state.emptyCwd?.trim()
}

export function blockSessionSend(state: ChatState): boolean {
  const { dismissToast, pushToast } = toastFor(state)
  if (state.hostUpgradeRequired || sessionInUse(state) || hostDisconnected(state)) return true
  if (state.emptyWorktreeBusy) { pushToast('正在创建 worktree，请稍候'); return true }
  if (state.newSessionPending) return true
  if (needsWorkingDirectory(state)) {
    dismissToast(DIRECTORY_TOAST)
    pushToast('请先选择工作目录', DIRECTORY_TOAST)
    return true
  }
  if (state.modeWriting) { pushToast('正在确认权限，请稍候'); return true }
  if (state.modelWriting) { pushToast('正在确认模型，请稍候'); return true }
  if (!state.compaction && !(state.sessionId && state.historyLoading)) return false
  pushToast(state.compaction ? '正在压缩上下文，请稍候再发送' : '正在切换会话，请稍候再发送')
  return true
}

export function markPromptDelivery(
  entries: ChatState['entries'],
  userId: string | undefined,
  delivery: 'accepted' | 'not_delivered' | 'unknown' | undefined,
  retryBlocks?: ContentBlock[],
): ChatState['entries'] {
  if (!userId) return entries
  return entries.map((e) =>
    e.kind === 'user' && e.id === userId && (!delivery || (e.delivery !== 'running' && e.delivery !== 'finished'))
      ? { ...e, delivery, retryBlocks } : e,
  )
}

// The writer can be acquired elsewhere after the controls loaded. Both the
// prompt RPC and the asynchronous open can reject before the message is sent.
export function rejectOccupiedPrompt(state: ChatState, set: SetState, error: unknown) {
  if (!markSessionInUse(state, set, error)) return false
  const userId = state.pendingOptimisticUserId
  const entries = markPromptDelivery(state.entries, userId, undefined)
  set({
    conn: state.conn === 'busy' ? 'ready' : state.conn,
    currentPromptId: undefined, pendingOptimisticUserId: undefined, promptAcceptedAt: undefined,
    turnStartedAt: undefined, statusText: '', phaseText: '占用中',
    entries: userId ? [...entries, { id: nid(), kind: 'status', text: '这条消息未发送。' }] : entries,
  })
  return true
}

export async function sendPrompt(
  set: SetState,
  get: () => ChatState,
  text: string,
  blocks?: ContentBlock[],
  opts?: SendOptions
): Promise<void> {
  const { pushToast } = toastFor(get)
  const { reconcileQueue, usePromptQueue } = queueFor(get)
  const { clearStreamBuf, flushStreamBuf } = streamFor(get)
  const { transport } = paneOf(get)
  const { armTurnBlipWatchdog } = turnTimersFor(get)
    if (get().hostUpgradeRequired || blockGuestWrite(get())) return
    // 回合身份在建会话之前 mint：无会话时 send() 会先 POST /api/session，
    // newSession 用 `promptId + ":session"` 作幂等键，prompt 用 promptId
    // ——同一次用户发送的「建会话 + 发 prompt」共享一个操作身份。promptId
    // 同时走 wire（TUI 同款——agent 在 PromptResponse / SessionNotification
    // 的 `_meta` 上回显），终端事件按它做 exact-pid 匹配，杜绝上一回合的
    // 迟到 prompt_complete/done 收口新回合（"Worked for 0.0s" 假标记）。
    // 降级行重发沿用原 id（agent queue_meta 身份一致）；v2 host 保证回显
    // 该字段（缺失按不匹配处理）。与队列 promptId 同源（promptQueue 的 qid）。
    const promptId = opts?.promptId ?? qid()
    const t = text.trim()
    // Image-only prompts (Composer thumbnails, no text) are sendable —
    // the images are the content. Without image blocks an empty prompt
    // is a no-op.
    const hasImages = blocks?.some((b) => b.type === 'image') ?? false
    if (!t && !hasImages) return
    // 空状态（无活动会话）：发送消息即开始新对话 — 先用空状态选择的
    // 工作目录创建会话，POST /api/session 响应
    // 携带 sessionId，锚定后直接发送本条消息。
    const initial = get()
    if (blockSessionSend(initial)) return
    if (hasImages && !canUseImages(initial)) { pushToast('当前模型不支持图片输入'); return }
    if (initial.sessionId && (initial.pendingModel || draftMode(initial)?.patch)) {
      if (!await applyPendingControls(get, set, initial.sessionId) || workspaceScope(get()) !== workspaceScope(initial)) return
    }
    if (!initial.sessionId) {
      const emptyCwd = initial.emptyCwd
      if (!emptyCwd || !newRuntime(initial)) return
      const hostAtStart = initial.hostId
      // 空状态的 worktree 开关：真正建 worktree 放在这一刻（首条消息），
      // 而不是用户点开关时——TUI 的 worktree 模式同款语义：开关只表达
      // 意图，发消息才落盘。建失败不建会话，开关留在原处方便改目录重试。
      let createdWorktree: string | undefined
      let startCwd = emptyCwd
      if (initial.emptyWorktree) {
        if (!workspaceCan(initial, 'worktree')) {
          pushToast('当前设备无法创建工作树')
          return
        }
        const scope = workspaceScope(initial)
        set({ emptyWorktreeBusy: true })
        try {
          startCwd = await createEmptyStateWorktree({
            sourcePath: emptyCwd,
            idempotencyKey: `${promptId}:worktree`,
            ...(initial.emptyWorktreeLabel?.trim()
              ? { label: initial.emptyWorktreeLabel.trim() }
              : {}),
          }, get)
          createdWorktree = startCwd
        } catch (e) {
          if (workspaceScope(get()) !== scope) return
          const msg = e instanceof Error ? e.message : String(e)
          set({ emptyWorktreeBusy: false })
          const uncertain = e instanceof TypeError || /timeout|aborted|unknown|超时|未知|缺少 worktree 路径|断开/i.test(msg)
          pushToast(uncertain ? `创建 worktree 结果待确认：${msg}。请先核对工作树列表。` : `创建 worktree 失败：${msg}`)
          return
        }
        if (workspaceScope(get()) !== scope) return
        set({ emptyWorktreeBusy: false })
      }
      let creationScope: string | undefined
      try {
        const creating = get().newSession(startCwd, {
          idempotencyKey: `${promptId}:session`,
        })
        // newSession synchronously resets the view before the first await.
        creationScope = workspaceScope(get())
        const createdSessionId = await creating
        // A new-session response is only usable by the request that created
        // it. A host switch can otherwise leave this prompt targeting the new
        // host's unrelated active session.
        if (!createdSessionId && createdWorktree && creationScope === workspaceScope(get())) {
          set({ emptyCwd: createdWorktree, emptyWorktree: false, emptyWorktreeLabel: undefined })
        }
        if (
          !createdSessionId ||
          get().sessionId !== createdSessionId ||
          get().hostId !== hostAtStart
        ) {
          return
        }
      } catch (e) {
        if (get().hostId !== hostAtStart || (creationScope && workspaceScope(get()) !== creationScope)) return
        const msg = e instanceof Error ? e.message : String(e)
        const detail = e instanceof UnconfirmedSessionError
          ? `创建结果待确认：${msg}。请先核对会话列表。`
          : `创建会话失败: ${msg}`
        // worktree 建好了但会话没建起来：把它当成新的工作目录、关掉开关，
        // 重发时直接在它里面建会话——否则重试会再建一个 worktree，把刚建
        // 好的那份留在盘上没人用（newSession 的复位已把 emptyCwd 清掉）。
        const orphaned = createdWorktree
          ? `（worktree 已建在 ${createdWorktree}，重发即在该目录中开始）`
          : ''
        set({
          ...(createdWorktree
            ? {
                emptyCwd: createdWorktree,
                emptyWorktree: false,
                emptyWorktreeLabel: undefined,
              }
            : {}),
          entries: [
            ...get().entries,
            { id: nid(), kind: 'error', text: detail + orphaned },
          ],
        })
        return
      }
    }
    // 忙时守卫：当前会话已有活动回合（流式中 / 回合未收口，含恢复的
    // 在飞会话 turnStartedAt 未清）时走 server-authoritative 入队——
    // enqueue 立即 fire-and-forget 发 session/prompt（带 `_meta.promptId`，
    // agent 把它插进权威队列），本地插乐观回显行；RPC 失败（含竞态
    // 409）→ 行保留 degraded + 渲染错误行，手动重发。sendFollowUp /
    // slash 命令 / sendQueuedItem 竞态下忙时调用 send 也走这里。
    let live = get()
    if (!initial.sessionId && blockSessionSend(live)) return
    const sendScope = captureAsyncScope(get, live.sessionId, live.cwd)
    if (hasImages && modelAccess(live).read && live.modelCatalogScope !== workspaceScope(live)) {
      const scope = workspaceScope(live)
      const catalog = await readModels(get, set).catch(() => undefined)
      if (scope !== workspaceScope(get())) return
      if (!catalog) { pushToast('暂时无法确认图片输入能力'); return }
      live = get()
      if (blockSessionSend(live)) return
    }
    if (hasImages && !canUseImages(get())) { pushToast('当前模型不支持图片输入'); return }
    if (opts?.steer && !turnIsLive(live)) { pushToast('原回合已结束，请重新确认发送方式'); return }
    if (!live.sessionId) return
    if (turnIsLive(live)) {
      // 忙时发送（TUI queue 语义）：只入 agent 权威队列——transcript 不
      // 插乐观行，排队消息由 composer 上方的内联队列区展示（可收起为
      // "N queued"）。回合收口后 agent pop 队首，queue_changed 带
      // running_prompt_id → adoptTurn 渲染该条的用户行。
      const access = queueAccess(live, usePromptQueue.getState().steerAvailable)
      const steer = opts?.steer ?? (!opts?.promptId && access.useSteer)
      if (!access.enqueue || !(steer ? access.steer : access.followUp)) {
        pushToast('请等当前回合结束后再发送')
        return
      }
      const queued = usePromptQueue.getState().enqueue(
        {
          text: t,
          blocks:
            blocks && blocks.length > 0 ? blocks : [{ type: 'text', text: t }],
        },
        live.sessionId,
        // 重发（resendUndeliveredPrompt 带 promptId）走忙时入队也要沿用
        // 同一身份：队列行 id = promptId = Idempotency-Key。
        { promptId, steer, questionTimeoutSecs: opts?.questionTimeoutSecs },
      )
      if (queued) opts?.onLocalEcho?.('queue', promptId)
      return
    }
    // 流式缓冲先落库：上一回合的思考文本完整后再收口/追加用户行。
    flushStreamBuf(set, get)
    // Seal any leftover thought from prior turn, then append the user row.
    // Tag the user row so the live user_chunk echo merges into it (not a
    // 2nd row). NO pre-created Thinking… shell: TUI pre-creates the
    // thinking block at stream_start (first chunk), so between send and
    // the first token the status line reads "Waiting for response…".
    // A new turn closes any stale stream — seal assistant (text +
    // streaming:false) and thought before the pointers drop.
    const sealedAsst = sealAssistantStream(get())
    const sealed = sealThought(sealedAsst)
    const userId = nid()
    // Shell-mode submissions (Composer `!` mode → prompt path) mark the
    // user row so the scrollback renders it with the TUI `$ ` prefix.
    // 块里带 `bash_command` 也算（调用方没传 fromShell 时不至于掉标）。
    const userEntry = {
      id: userId,
      kind: 'user' as const,
      promptId,
      delivery: 'sending' as const,
      // 正文为空但有附图（纯图片 prompt）时按每张图给一个 `[image]` 标记，
      // 用户行才不是一条空白；wire 上发的仍是真 blocks，标记不外传。
      text: userRowText(t, blocks),
      ...promptAttachments(t, blocks),
      ts: Date.now(),
      ...(opts?.fromShell || isBashBlocks(blocks) ? { isShell: true } : {}),
    }
    // 降级行手动重发沿用原 promptId：先移除当初忙时渲染的乐观排队行
    // （行 id = promptId），否则重发后 transcript 出现两条同文用户行。
    const baseEntries = opts?.promptId
      ? sealed.entries.filter((e) => !(e.kind === 'user' && (e.id === promptId || e.promptId === promptId)))
      : sealed.entries
    set({
      ...sealed,
      entries: [...baseEntries, userEntry],
      openAssistantId: undefined,
      openThoughtId: undefined,
      currentStreamStartMs: undefined,
      lastCompletedTurn: undefined,
      pendingOptimisticUserId: userId,
      lastSentPromptId: userId,
      conn: 'busy',
      phaseText: 'Waiting for response…',
      awaitingNext: false,
      turnStartedAt: Date.now(),
      currentPromptId: promptId,
      promptAcceptedAt: undefined,
      // A manual send starts a new turn: the previous turn's suggestion
      // chips are retired (TUI clears follow_ups at turn start).
      followUps: undefined,
      followUpsResponseId: undefined,
      // 新回合开始：上一回合的速率数字失效（host 在 user_message_chunk
      // 时静默复位，不发事件）。
      genRate: undefined,
    })
    const sentBlocks = blocks?.length ? blocks : [{ type: 'text', text: t }]
    const questionTimeoutSecs = opts?.questionTimeoutSecs ?? questionTimeout()
    const target = trackPrompt(live, { promptId, text: t, blocks: sentBlocks, questionTimeoutSecs })
    opts?.onLocalEcho?.('turn', promptId)
    // 同一 promptId 可能有多次发送尝试。迟到的回执只能更新原来的用户行。
    const isCurrent = () => isAsyncScopeCurrent(get, sendScope) &&
      get().currentPromptId === promptId && get().lastSentPromptId === userId
    try {
      const receipt = await transport.prompt(sentBlocks, {
        promptId, sessionId: live.sessionId, questionTimeoutSecs,
      })
      updateDelivery(target, promptId, 'accepted')
      if (isCurrent() && get().turnStartedAt != null) {
        set({
          promptAcceptedAt: Date.now(),
          entries: markPromptDelivery(get().entries, userId, 'accepted'),
        })
        // 回放的是旧回执，回合可能早已结束，不能一直等下一条 done。
        if (receipt === 'replayed' && live.sessionId) {
          const status = await transport.status().catch(() => undefined)
          if (!isCurrent() || get().turnStartedAt == null || get().pendingOptimisticUserId !== userId) return
          const session = Array.isArray(status?.roster)
            ? status.roster.find((item) => item?.sessionId === live.sessionId)
            : undefined
          if (session?.busy === false) {
            set({
              conn: 'ready', turnStartedAt: undefined, currentPromptId: undefined,
              pendingOptimisticUserId: undefined, promptAcceptedAt: undefined,
              phaseText: '', statusText: 'Host 已受理过这条消息，正在同步会话记录',
            })
            if (live.cwd) void get().loadHistory(live.sessionId, live.cwd)
          }
        }
      }
    } catch (e) {
      const networkFailure = !(e instanceof AgentTurnError)
      const delivery = networkFailure ? 'unknown' : e.delivery
      updateDelivery(target, promptId, delivery ?? 'finished')
      if (!isCurrent()) return
      const s = get()
      if (s.turnStartedAt == null || rejectOccupiedPrompt(s, set, e)) return
      const row = s.entries.find(entry => entry.id === userId)
      if (row?.kind === 'user' && (row.delivery === 'running' || row.delivery === 'finished' || row.delivery === 'accepted')) return
      const msg = e instanceof Error ? e.message : String(e)
      // HTTP 与 live 独立。已有输出时，丢回执不能收掉运行中的回合。
      if (delivery === 'unknown' && (s.pendingOptimisticUserId !== userId || s.openAssistantId || s.openThoughtId)) {
        updateDelivery(promptTarget(s), promptId, 'running')
        set({ entries: markPromptDelivery(s.entries, userId, 'accepted'), promptAcceptedAt: Date.now() })
        armTurnBlipWatchdog(set, get, msg)
        return
      }
      const after = sealThought(s)
      if (networkFailure) clearStreamBuf()
      const entries = markPromptDelivery(after.entries, userId, delivery, delivery ? sentBlocks : undefined)
      const last = entries[entries.length - 1]
      const duplicate = last?.kind === 'error' && last.text === msg
      set({
        ...after,
        pendingOptimisticUserId: undefined,
        conn: networkFailure && hostDisconnected(s) ? 'error' : s.conn === 'busy' ? 'ready' : s.conn,
        statusText: delivery ? '' : msg,
        phaseText: '',
        layerErrors: delivery ? get().layerErrors : {},
        awaitingNext: false,
        turnStartedAt: undefined,
        currentPromptId: delivery ? promptId : undefined,
        promptAcceptedAt: undefined,
        entries: delivery || duplicate ? entries : [...entries, { id: nid(), kind: 'error', text: msg, retryUserId: userId }],
      })
      if (delivery === 'unknown') void reconcileQueue()
    }
  }
