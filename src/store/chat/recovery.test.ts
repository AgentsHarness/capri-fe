import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import { AgentTurnError } from '../../api/transport'
import type { SessionHistoryPage } from '../../api/types/history'
import { CAPABILITY_VERSION } from '../../api/types/session.generated'
import { connectedRuntime } from '../../test/runtime'
import { useChatStore } from '../chat'
import { checkDeliveries, savedPrompts } from './checkDeliveries'
import { currentTargetKey, setPromptAccount } from './localPrompts'
import { recoverSession, watchRecovery } from './recovery'
import { hostDisconnected } from './runtimes'
import { sessionInUse } from './workspace'

const { getState: get, setState: set } = useChatStore
const initial = get()
const owner = { role: 'user' as const, user: { id: 'one', label: 'user' } }
const image = { type: 'image', mimeType: 'image/png', data: 'AAAA' }

beforeEach(() => {
  setPromptAccount('https://hub', owner)
  set({
    ...connectedRuntime('grok', { images: true }), selectedHostId: 'h',
    sessionId: 'same', cwd: '/tmp', conn: 'ready', workspaceEpoch: 12, historyLoadedStart: 20,
    entries: [], pending: [], xaiRequests: [], historyLoading: false, historyLoadingMore: false,
    refreshSessionLists: vi.fn(), refreshRunningTasks: vi.fn(), refreshGitInfo: vi.fn(),
  })
  vi.spyOn(transport, 'status').mockResolvedValue({ hostId: 'h', ready: true })
})

afterEach(() => {
  setPromptAccount('', null)
  set(initial, true)
  vi.restoreAllMocks()
  window.localStorage.clear()
})

describe('断线核对', () => {
  const online = { hosts: [{ hostId: 'h', hostName: 'Host', online: true }] }
  const ready = { hostId: 'h', ready: true, capabilityVersion: CAPABILITY_VERSION, runtimes: connectedRuntime().runtimes }

  it('空闲会话恢复成功后即使不驻留也能发送，补拉历史失败只重试读取', async () => {
    set({ recovery: { runtimeId: 'grok', reattach: true } })
    vi.mocked(transport.status).mockResolvedValue({ ...ready, roster: [] })
    const resume = vi.spyOn(transport, 'sessionResume').mockResolvedValue({ runtimeId: 'grok' })
    vi.spyOn(transport, 'loadSessionHistory').mockRejectedValueOnce(new Error('503')).mockResolvedValue({ updates: [] })
    const prompt = vi.spyOn(transport, 'prompt').mockResolvedValue(undefined)
    await expect(recoverSession(get, set)).rejects.toThrow('503')
    expect(hostDisconnected(get())).toBe(false)
    expect(await recoverSession(get, set)).toBe(true)
    expect(resume).toHaveBeenCalledOnce()
    expect(prompt).not.toHaveBeenCalled()
    await get().send('继续')
    expect(prompt).toHaveBeenCalledExactlyOnceWith([{ type: 'text', text: '继续' }], expect.objectContaining({ sessionId: 'same' }))
  })

  it('恢复回执与新名册的目录冲突时继续禁止发送', async () => {
    set({ recovery: { runtimeId: 'grok', reattach: true } })
    vi.mocked(transport.status).mockResolvedValueOnce(ready).mockResolvedValueOnce({ ...ready,
      roster: [{ sessionId: 'same', runtimeId: 'grok', cwd: '/other', busy: false, awaitingInput: false, state: 'idle' }],
    })
    vi.spyOn(transport, 'sessionResume').mockResolvedValue({ runtimeId: 'grok' })
    expect(await recoverSession(get, set)).toBe(false)
    expect(hostDisconnected(get())).toBe(true)
  })

  it.each([undefined, '启动失败'])('Hub 重连后 Host 未就绪，漏掉 ready 事件也会重新握手 %s', async bootError => {
    vi.useFakeTimers()
    set({ mode: 'hub' })
    vi.spyOn(transport, 'listHosts').mockResolvedValue(online)
    const status = { ...ready, sessionId: 'same' }
    vi.mocked(transport.status).mockResolvedValueOnce({ ...status, ready: false, bootError }).mockResolvedValue(status)
    vi.spyOn(transport, 'loadSessionHistory').mockResolvedValue({ updates: [] })
    const recovery = watchRecovery(get, set, useChatStore)
    try {
      get().handleEvent({ type: 'hub_conn', online: false })
      get().handleEvent({ type: 'hub_conn', online: true })
      await get().refreshHosts(online)
      expect(hostDisconnected(get())).toBe(true)
      await vi.advanceTimersByTimeAsync(3000)
      expect(hostDisconnected(get())).toBe(false)
      expect(get().recovery).toBeUndefined()
      expect(get().layerErrors.host).toBeUndefined()
    } finally {
      recovery.stop()
      vi.useRealTimers()
    }
  })

  it('重连握手失败后切换会话，新视图继续核对同一 Host', async () => {
    vi.useFakeTimers()
    set({ mode: 'hub' })
    vi.spyOn(transport, 'listHosts').mockResolvedValue(online)
    vi.mocked(transport.status).mockRejectedValueOnce(new Error('503')).mockResolvedValue({ ...ready, sessionId: 'next' })
    vi.spyOn(transport, 'loadSessionHistory').mockResolvedValue({ updates: [] })
    const recovery = watchRecovery(get, set, useChatStore)
    try {
      get().handleEvent({ type: 'hub_conn', online: false })
      get().handleEvent({ type: 'hub_conn', online: true })
      await get().refreshHosts(online)
      set({ sessionId: 'next', cwd: '/next' })
      expect(hostDisconnected(get())).toBe(true)
      await vi.advanceTimersByTimeAsync(3000)
      expect(hostDisconnected(get())).toBe(false)
      expect(get().sessionId).toBe('next')
    } finally {
      recovery.stop()
      vi.useRealTimers()
    }
  })

  it('回到同一 Codex 会话时保留窗口读数，再用最新统计校正离线期间的变化', async () => {
    set({ ...connectedRuntime('codex', { sessionStats: true }), usage: { used: 40, size: 100 },
      entries: [{ kind: 'user', id: 'old', text: 'hello' }] })
    vi.spyOn(transport, 'loadSessionHistory').mockResolvedValue({
      totalCount: 21, updates: [{ msgSeq: 20, method: 'session/update', params: { sessionId: 'same',
        update: { sessionUpdate: 'usage_update', usage: { totalTokens: 90 } } } }],
    })
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    vi.spyOn(transport, 'sessionStats').mockImplementation(async () => {
      await pending
      return { turns: 2, steps: 0, llmDurationMs: 0, cacheHitRate: 0, inputTokens: 120, outputTokens: 10,
        totalTokens: 130, cachedReadTokens: 0, modelCalls: 2, context: { used: 90, size: 100 } }
    })
    expect(await recoverSession(get, set)).toBe(true)
    expect(get().usage).toEqual({ used: 40, size: 100 })
    finish()
    await vi.waitFor(() => expect(get().usage).toEqual({ used: 90, size: 100 }))
  })

  it('过期回执只按历史操作 ID 核对，旧格式终态不影响同文的另一条任务', async () => {
    const send = vi.spyOn(transport, 'prompt').mockRejectedValue(new Error('timeout'))
    vi.spyOn(transport, 'promptStatus').mockResolvedValue('unknown')
    for (const promptId of ['closed', 'stored', 'uncertain']) {
      await get().send('重复的文字', undefined, { promptId })
    }
    const input = (promptId: string, msgSeq: number) => ({
      msgSeq, method: 'session/update', params: { sessionId: 'same', _meta: { promptId },
        update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '重复的文字' } } },
    })
    const ended = { msgSeq: 1, method: 'session/update', params: { sessionId: 'same',
      update: { sessionUpdate: 'turn_completed', prompt_id: 'closed', stop_reason: 'end_turn' } } }
    await get().loadHistory('same', '/tmp', { page: {
      updates: [input('closed', 0), ended, input('stored', 2)], totalCount: 3, promptStarts: [0, 2],
    } })
    await checkDeliveries(get, set)
    expect(get().entries.filter(row => row.kind === 'user')).toMatchObject([
      { promptId: 'closed', delivery: 'finished' }, { promptId: 'stored', delivery: 'accepted' },
    ])
    expect(savedPrompts(get())).toEqual(expect.arrayContaining([
      expect.objectContaining({ promptId: 'uncertain', delivery: 'unknown' }),
    ]))
    expect(send).toHaveBeenCalledTimes(3)
  })

  it('同文消息只按原操作查询，换账号和切 Host 都不能读到另一端的消息', async () => {
    const prompt = vi.spyOn(transport, 'prompt').mockRejectedValue(new Error('timeout'))
    const status = vi.spyOn(transport, 'promptStatus').mockResolvedValueOnce('finished').mockResolvedValue('unknown')
    for (const promptId of ['first', 'second']) await get().send('相同', [{ type: 'text', text: '相同' }, image], { promptId })
    await checkDeliveries(get, set)
    expect(status).toHaveBeenCalledWith('h', 'same', 'second')
    expect(get().entries.filter(row => row.kind === 'user')).toMatchObject([
      { promptId: 'first', delivery: 'finished' }, { promptId: 'second', delivery: 'unknown' },
    ])
    expect(savedPrompts(get())).toMatchObject([{ promptId: 'second', blocks: [{ text: '相同' }, image] }])
    const key = currentTargetKey(get())
    expect(currentTargetKey({ ...get(), cwd: '/else' })).not.toBe(key)
    expect(currentTargetKey({ ...get(), ...connectedRuntime('codex') })).not.toBe(key)
    expect(savedPrompts({ ...get(), hostId: 'else', selectedHostId: 'else' })).toEqual([])
    setPromptAccount('https://hub', { ...owner, user: { id: 'two', label: 'user' } })
    expect(savedPrompts(get())).toEqual([])
    setPromptAccount('https://hub', null)
    expect(currentTargetKey(get())).toBeUndefined()
    expect(prompt).toHaveBeenCalledTimes(2)
  })

  it('执行回声先到，迟到的 HTTP 拒绝不能开启重试或覆盖进度', async () => {
    vi.spyOn(transport, 'prompt').mockImplementation(async () => {
      get().handleEvent({ type: 'user_chunk', text: 'hello', sessionId: 'same', meta: { promptId: 'early' } })
      throw new AgentTurnError('rejected', 'offline', 503, 'not_delivered')
    })
    await get().send('hello', undefined, { promptId: 'early' })
    expect(get().entries).toMatchObject([{ kind: 'user', delivery: 'running', promptId: 'early' }])
    expect(get().resendUndeliveredPrompt()).toBe(false)
    get().handleEvent({ type: 'done', sessionId: 'same', stopReason: 'end_turn', meta: { promptId: 'early' } })
    expect(get().entries[0]).toMatchObject({ delivery: 'finished' })
    expect(savedPrompts(get())).toHaveLength(0)
  })

  it('重连时读取旧阅读区间，503 及迟到的历史都不能擦掉新消息', async () => {
    const old = { kind: 'user' as const, id: 'old', text: 'old' }
    set({ entries: [old] })
    const history = vi.spyOn(transport, 'loadSessionHistory').mockRejectedValueOnce(new Error('503'))
    await expect(recoverSession(get, set)).rejects.toThrow('503')
    expect(get().entries).toEqual([old])
    expect(history).toHaveBeenCalledWith('same', '/tmp', expect.objectContaining({ offset: 20 }))
    let resolvePage!: (page: SessionHistoryPage) => void
    history.mockReturnValueOnce(new Promise(resolve => { resolvePage = resolve }))
    const read = recoverSession(get, set)
    await vi.waitFor(() => expect(history).toHaveBeenCalledTimes(2))
    const arrived = { ...old, id: 'new', text: 'new' }
    set({ entries: [old, arrived] })
    resolvePage({ updates: [{}], totalCount: 21 })
    expect(await read).toBe(false)
    expect(get().entries).toEqual([old, arrived])
  })

  it('相同会话 ID 在另一台主机复用时，前一台的迟到审批不得进入', async () => {
    const request = { sessionId: 'same', receivedAt: 123, requestId: 'ask', interactionKind: 'permission' }
    vi.mocked(transport.status).mockResolvedValueOnce({ hostId: 'h', pendingRequests: [request] })
    const read = recoverSession(get, set)
    set({ selectedHostId: 'other', hostId: 'other', runtimeHost: 'other', workspaceEpoch: 15 })
    expect(await read).toBe(false)
    expect(get().pending).toEqual([])
  })

  it('重连发现会话已被占用时结束重试并保留历史', async () => {
    set({ recovery: { runtimeId: 'grok', reattach: true }, entries: [{ kind: 'user', id: 'old', text: 'hello' }] })
    vi.mocked(transport.status).mockResolvedValueOnce({ hostId: 'h', ready: true, runtimes: get().runtimes })
    vi.spyOn(transport, 'sessionResume').mockRejectedValueOnce({ code: 'session_in_use' })
    expect(await recoverSession(get, set)).toBe(true)
    expect(sessionInUse(get())).toBe(true)
    expect(get().entries[0]).toMatchObject({ text: 'hello' })
  })

  it('重启后先恢复原会话再读取，不能新建或再次投递', async () => {
    const runtime = connectedRuntime()
    set({ recovery: { runtimeId: 'grok', reattach: true } })
    const status = { hostId: 'h', ready: true, runtimes: runtime.runtimes }
    vi.mocked(transport.status).mockResolvedValueOnce(status).mockResolvedValueOnce({
      ...status, roster: [{ sessionId: 'same', runtimeId: 'grok', cwd: '/tmp', busy: false, awaitingInput: false, state: 'idle' }],
    })
    const resume = vi.spyOn(transport, 'sessionResume').mockResolvedValue({ runtimeId: 'grok' })
    const create = vi.spyOn(transport, 'newSession')
    const prompt = vi.spyOn(transport, 'prompt')
    vi.spyOn(transport, 'loadSessionHistory').mockResolvedValue({ updates: [], totalCount: 0 })
    expect(await recoverSession(get, set)).toBe(true)
    expect(resume).toHaveBeenCalledExactlyOnceWith({ sessionId: 'same', cwd: '/tmp' })
    expect(get().recovery?.reattach).toBe(false)
    expect(prompt).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })
})
