import { transport } from '../../../api/client'
import { newIdempotencyKey } from '../../../api/idempotency'
import type { BranchResult } from '../../../api/rpc/runtimes'
import type { RewindMode, RewindPoint } from '../../../api/types/sessions'
import { pushToast } from '../../toast'
import { branchAccess } from '../commandAccess'
import { resumeTarget } from '../continueSession'
import { captureAsyncScope, isAsyncScopeCurrent, runtime } from '../globals'
import { INITIAL_TURNS } from '../historyPage'
import { viewRuntime } from '../runtimes'
import type { ChatState, ForkSessionOpts, SetState } from '../types'
import { workspaceScope } from '../workspace'
import { applyConversationRewind } from '../rewind'

function source(s: ChatState) {
  const access = branchAccess(s)
  const { sessionId, cwd } = s
  if (!access.idle || !sessionId || !cwd) throw new Error('会话处理中或当前操作不可用')
  return { access, sessionId, cwd, runtimeId: access.runtimeId }
}

// Older native hosts only accept ordinals from their own checkpoint list.
// Recheck the complete list on submission. Never derive an ordinal from DOM rows.
async function legacyList(sessionId: string, cwd: string) {
  const { points } = await transport.rewindPoints(sessionId, cwd)
  if (new Set(points.map(p => p.index)).size !== points.length) throw new Error('历史序号重复')
  const lastChange = points.reduce((last, p) => p.hasFileChanges ? Math.max(last, p.index) : last, -1)
  return points.map(p => ({ ...p, hasFileChanges: p.index <= lastChange, entryId: `legacy:${p.index}:${points.length}:${p.timestamp ?? ''}` }))
}

export async function branchRows(s: ChatState, tab: 'list' | 'tree') {
  const { access, sessionId, cwd, runtimeId } = source(s)
  if (!(tab === 'tree' ? access.tree : access.fork)) throw new Error('当前会话不支持此操作')
  if (tab === 'list' && access.legacy) {
    return (await legacyList(sessionId, cwd)).map(p => ({ entryId: p.entryId, text: p.summary ?? '', index: p.index }))
  }
  const data = await transport.sessionBranch(sessionId, tab, undefined, access.standard ? { cwd, runtimeId } : undefined)
  const rows = tab === 'list' ? data.messages : data.tree
  if (!rows) throw new Error('无法读取历史分支')
  return rows
}

function refreshFiles(set: SetState, get: () => ChatState) {
  set({ workspaceGitRevision: (get().workspaceGitRevision ?? 0) + 1 })
  void get().refreshGitInfo()
}

function uncertain(error: unknown) {
  if (!error || typeof error !== 'object') return true
  const { httpStatus, code } = error as { httpStatus?: number; code?: string }
  return !httpStatus || httpStatus >= 500 || httpStatus === 408 || typeof code === 'string' && code.startsWith('idempotency_')
}

export function branchActions(set: SetState, get: () => ChatState) {
  // A reconnect invalidates view updates, but the same device and request
  // must still replay the original write key until we know its outcome.
  const retries = new Map<string, string>()
  const current = (scope: string) => {
    const s = get()
    return workspaceScope(s) === scope && !s.guestIdentity && s.hostId === s.runtimeHost && (!s.selectedHostId || s.selectedHostId === s.hostId)
  }
  const release = (scope: string) => {
    if (get().historyWriteScope === scope) set({ historyWriteScope: undefined })
  }
  async function createChild(opts: ForkSessionOpts, s: ChatState, scope: string, key: string): Promise<BranchResult> {
    const { access, sessionId, cwd, runtimeId } = source(s)
    const { worktree, entryId } = opts
    if (worktree) {
      const r = await transport.gitWorktreeResumeSession({ sessionId, sourceCwd: cwd, copyMode: 'dirty',
        ...(access.standard && { runtimeId }), idempotencyKey: key }) as Record<string, unknown>
      const path = r.effectiveCwd ?? r.effective_cwd ?? r.worktreePath ?? r.worktree_path
      const id = r.sessionId ?? r.session_id
      if (r.success === false || r.ok === false || r.error || typeof id !== 'string' || typeof path !== 'string' || !path || path === cwd) {
        throw new Error('工作树回执异常，请检查工作树和会话列表')
      }
      return { sessionId: id, cwd: path, warning: typeof r.warning === 'string' ? r.warning : undefined }
    }
    if (access.legacy) {
      const params: Record<string, unknown> = { sourceCwd: cwd }
      if (entryId != null) {
        const point = (await legacyList(sessionId, cwd)).find(p => p.entryId === entryId)
        if (!point || !current(scope)) throw new Error('分叉点已失效，请重新选择')
        params.targetPromptIndex = point.index
      }
      const reply = await transport.forkSession(params, sessionId, key)
      const r = reply.result?.result ?? reply.result
      if (reply.result?.error || reply.result?.success === false || r?.error || r?.success === false || r?.parentSessionId && r.parentSessionId !== sessionId || r?.newCwd && r.newCwd !== cwd) throw new Error('原生派生失败')
      return { sessionId: r?.newSessionId, cwd, warning: r?.warning }
    }
    const action = entryId == null ? 'clone' : 'fork'
    const result = await transport.sessionBranch(sessionId, action, entryId, access.standard ? { cwd, runtimeId } : undefined, key)
    if (action === 'fork' && access.standard && result.includesTurn !== access.includesTurn) {
      return { ...result, canReopen: false, warning: '分叉边界与声明不一致，请从名册检查' }
    }
    if (action === 'fork' && !access.includesTurn && (typeof result.text !== 'string' || !result.text)) {
      return { ...result, canReopen: false, warning: result.warning || '子会话已创建，未能取得原始提问，请从名册检查' }
    }
    return { ...result, text: entryId && !access.includesTurn ? result.text : undefined }
  }

  async function forkSession(opts: ForkSessionOpts = {}) {
    const s = get()
    const access = branchAccess(s)
    const scope = workspaceScope(s)
    const { entryId, worktree } = opts
    const allowed = worktree ? access.worktree && entryId == null : entryId == null ? access.clone : access.fork && !!entryId.trim()
    if (!allowed || 'targetPromptIndex' in opts) {
      pushToast('当前会话无法按此方式派生，请检查会话状态和分叉点')
      return
    }
    if (s.pendingBranch?.scope === scope) {
      pushToast('已有派生会话，请先核对或关闭输入框上方的派生结果')
      return
    }
    const epoch = s.workspaceEpoch
    const sourceId = s.sessionId
    const sourceCwd = s.cwd
    const request = JSON.stringify([s.hostId, access.runtimeId, sourceId, sourceCwd, access.legacy, access.standard, worktree === true, entryId])
    const previous = retries.get(request)
    const key = previous ?? newIdempotencyKey()
    try {
      if (previous) {
        set({ historyWriteScope: scope })
        await get().refreshSessionLists(0, { immediate: true })
        if (!current(scope)) return
        release(scope)
        const latest = branchAccess(get())
        if (latest.standard !== access.standard || latest.legacy !== access.legacy ||
          !(worktree ? latest.worktree : entryId ? latest.fork : latest.clone)) return
      }
      retries.set(request, key)
      const operation = createChild(opts, get(), scope, key)
      set({ historyWriteScope: scope })
      const child = await operation
      if (!current(scope)) return
      const sessionId = child.sessionId
      const cwd = child.cwd ?? sourceCwd
      if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId === sourceId || !cwd) throw new Error('子会话 ID 无效，请核对名册')
      retries.delete(request)
      const reopen = async () => {
        if (!current(scope) || get().historyWriteScope === scope) return
        if (!branchAccess(get()).idle) {
          set({ pendingBranch: { scope, sessionId, cwd, reopen } })
          void get().refreshSessionLists()
          pushToast('已创建子会话，源会话空闲后可重新打开')
          return
        }
        set({ historyWriteScope: scope })
        try {
          // Keep the source view and its draft until both native attachment
          // and history are available. Reopening reuses the child ID.
          const loaded = await resumeTarget(get, sessionId, cwd)
          if (!current(scope)) return
          if (loaded.runtimeId && loaded.runtimeId !== access.runtimeId) throw new Error('子会话归属发生变化')
          const page = await transport.loadSessionHistory(sessionId, cwd, { turnIndex: INITIAL_TURNS })
          if (!current(scope)) return
          if (!Array.isArray(page.updates)) throw new Error('子会话历史尚未就绪')
          release(scope)
          if (!branchAccess(get()).idle) throw new Error('源会话正在处理其他操作')
          const generation = runtime.sessionSwitchGen + 1
          const switching = get().continueSession(sessionId, cwd, { loaded: { ...loaded, runtimeId: access.runtimeId }, page })
          const destination = captureAsyncScope(get, sessionId, cwd)
          await switching
          if (current(scope)) throw new Error('切换未完成')
          if (destination.generation !== generation || !isAsyncScopeCurrent(get, destination) || get().workspaceEpoch !== epoch ||
            get().runtimeHost !== get().hostId || viewRuntime(get()) !== access.runtimeId || get().guestIdentity || get().historyLoadError) return
          set({ pendingBranch: undefined, branchDraft: child.text ? { scope: workspaceScope(get()), text: child.text } : undefined })
          void get().refreshSessionLists(1, { immediate: true })
          if (worktree) refreshFiles(set, get)
          pushToast(worktree ? `已在 ${cwd} 派生新会话` : entryId ? '已创建分支，原会话保留' : '已复制完整对话')
        } catch (error) {
          if (!current(scope)) return
          set({ pendingBranch: { scope, sessionId, cwd, reopen } })
          void get().refreshSessionLists()
          pushToast(`子会话已创建，打开失败。${String(error)}`, { type: 'warning' })
        } finally { release(scope) }
      }
      release(scope)
      if (child.warning) {
        void get().refreshSessionLists()
        set({ statusText: `${child.warning} · ${sessionId} · ${cwd}`,
          pendingBranch: { scope, sessionId, cwd, reopen: child.canReopen ? reopen : undefined } })
        pushToast(get().statusText, { type: 'warning', durationMs: 12000 })
        return
      }
      await reopen()
    } catch (error) {
      if (!current(scope)) return
      if (!uncertain(error)) retries.delete(request)
      if (worktree) refreshFiles(set, get)
      await get().refreshSessionLists(0, { immediate: true })
      if (current(scope)) pushToast(`派生未完成，请核对会话列表。${String(error)}`, { type: 'error' })
    } finally { release(scope) }
  }

  async function rewindPoints() {
    const { access, sessionId, cwd, runtimeId } = source(get())
    if (!access.rewind) throw new Error('当前会话无法回退')
    if (access.legacy) return legacyList(sessionId, cwd)
    const data = await transport.sessionRewind({ sessionId, cwd, runtimeId, action: 'list' })
    return data.points ?? []
  }

  async function rewindPreview(point: RewindPoint, mode: RewindMode) {
    const { access, sessionId, cwd, runtimeId } = source(get())
    if (!access.standard || !access.modes[mode] || !point.hasFileChanges || !point.entryId || mode === 'conversation_only') throw new Error('文件预览不可用')
    const data = await transport.sessionRewind({ sessionId, cwd, runtimeId, action: 'preview', entryId: point.entryId, mode })
    if (data.targetPromptIndex !== point.index) throw new Error('文件预览与目标不匹配')
    return data
  }

  async function rewindExecute(point: RewindPoint, mode: RewindMode, previewId?: string, confirmConflicts = false) {
    const s = get()
    const { access, sessionId, cwd, runtimeId } = source(s)
    const scope = workspaceScope(s)
    const files = mode !== 'conversation_only'
    if (!access.modes[mode] || !Number.isSafeInteger(point.index) || point.index < 0 || !point.entryId ||
      files && (!point.hasFileChanges || access.standard && !previewId)) throw new Error('回退点或文件预览无效')
    const body = { sessionId, cwd, runtimeId, action: 'execute' as const, mode, entryId: point.entryId, confirmed: true, previewId, confirmConflicts }
    const request = JSON.stringify([s.hostId, access.legacy, body])
    const previous = retries.get(request)
    const key = previous ?? newIdempotencyKey()
    set({ historyWriteScope: scope })
    try {
      if (previous) {
        await get().refreshSessionLists(0, { immediate: true })
        if (!current(scope)) throw new Error('会话已经切换')
        const latest = branchAccess({ ...get(), historyWriteScope: undefined })
        if (latest.legacy !== access.legacy || !latest.modes[mode]) throw new Error('当前会话无法回退')
      }
      if (access.legacy) {
        const points = await legacyList(sessionId, cwd)
        if (!current(scope) || !points.some(p => p.entryId === point.entryId && p.index === point.index)) throw new Error('回退点已失效，请重新选择')
      }
      retries.set(request, key)
      const result = access.legacy ? await transport.rewindExecute(sessionId, point.index, mode, key) : await transport.sessionRewind(body, key)
      if (!current(scope)) return result
      if (result.targetPromptIndex != null && result.targetPromptIndex !== point.index ||
        access.standard && (result.mode !== mode || result.targetPromptIndex == null)) throw new Error('回退结果与所选目标不一致')
      retries.delete(request)
      if (mode !== 'files_only') {
        if (result.promptText) set({ branchDraft: { scope, text: result.promptText } })
        await applyConversationRewind(result.targetPromptIndex, set, get)
      }
      if (current(scope) && mode !== 'files_only') void get().refreshSessionLists()
      return result
    } catch (error) {
      if (!current(scope)) throw error
      if (uncertain(error)) {
        await get().refreshSessionLists(0, { immediate: true })
        // An uncertain response can follow a committed write. Reconcile
        // before allowing a retry, without discarding an unmodified view.
        if (mode !== 'files_only' && current(scope)) {
          const page = await transport.loadSessionHistory(sessionId, cwd, { turnIndex: INITIAL_TURNS, detail: 'meta' }).catch(() => undefined)
          const remaining = page?.promptStarts?.length ?? (page?.totalCount === 0 ? 0 : undefined)
          if (current(scope) && remaining === point.index && (s.historyPromptStarts?.length ?? 0) > point.index) {
            await applyConversationRewind(point.index, set, get)
          }
        }
      } else retries.delete(request)
      throw error
    } finally {
      if (files && current(scope)) refreshFiles(set, get)
      release(scope)
    }
  }
  return { forkSession, rewindPoints, rewindPreview, rewindExecute }
}
