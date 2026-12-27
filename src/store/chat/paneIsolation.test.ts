import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalTransport } from '../../api/localTransport'
import type { AcpEvent, PendingReq } from '../../api/types'
import { commandsFor } from '../../commands/registry'
import { connectedRuntime } from '../../test/runtime'
import { PaneScope } from '../paneScope'
import { queueFor } from '../promptQueue'
import { uiFor } from '../ui'
import { feature } from './extensions'
import { resetSessionState } from './reset'
import { sessionActivityKind } from './sessionActivity'
import { chatFor } from './store'

const stop: (() => void)[] = []

function pane(sessionId = 'same', hostId = 'one') {
  const client = new LocalTransport()
  vi.spyOn(client, 'connect').mockImplementation(() => {})
  const scope = new PaneScope(client, { hostId })
  const { useChatStore: chat } = chatFor(scope)
  const { usePromptQueue: queue } = queueFor(scope)
  const { useUiStore: ui } = uiFor(scope)
  const close = chat.getState().init()
  stop.push(close)
  chat.setState({
    ...connectedRuntime('grok', { clientResponse: true, 'grok.restart': true }),
    hostId, runtimeHost: hostId, conn: 'ready', sessionId, cwd: '/repo',
    sessions: [{ sessionId, runtimeId: 'grok', cwd: '/repo' }],
  })
  const chunk = (text: string, session = sessionId) => {
    client.emitLocal({ type: 'chunk', sessionId: session, text, streamStartMs: 123 } as AcpEvent)
  }
  return { client, scope, chat, queue, ui, chunk }
}

afterEach(() => {
  while (stop.length) stop.pop()?.()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('原生分屏并发隔离', () => {
  it('列表按会话跟随直播，切换视图和历史回放不会覆盖别的会话阶段', () => {
    const { chat, client, chunk } = pane('left')
    const kind = (id: string) => sessionActivityKind(chat.getState(), id)
    chunk('回答')
    client.emitLocal({ type: 'thought', sessionId: 'right', text: '推理' })
    const snapshot = chat.getState().sessionActivity
    client.emitLocal({ type: 'thought', sessionId: 'right', text: '下一段' })
    expect(chat.getState().sessionActivity).toBe(snapshot)
    expect(kind('left')).toBe('replying')
    expect(kind('right')).toBe('thinking')
    expect(chat.getState().openThoughtId).toBeUndefined()
    chat.setState({ sessionId: 'right', historyLoading: true })
    client.emitLocal({ type: 'chunk', sessionId: 'right', text: '历史', msgSeq: 1 })
    expect(kind('right')).toBe('thinking')
    client.emitLocal({ type: 'done', sessionId: 'left' })
    expect(kind('left')).toBe('waiting')
    chat.setState({ hostId: 'two' })
    expect(kind('right')).toBe('waiting')
  })

  it('切走后只收到 Hub 占位事件，仍能跟踪思考与并行工具，切回后用完整事件收尾', () => {
    const { chat, client, scope } = pane('run')
    const sessionId = 'run'
    const kind = () => sessionActivityKind(chat.getState(), sessionId)
    client.emitLocal({ type: 'thought', sessionId, text: '推理', thoughtId: 'a' })
    resetSessionState(chat.setState, { sessionId: 'other', historyLoading: true }, scope)
    client.emitLocal({ type: 'trimmed', sessionId, activity: 'tool', activityId: 'b', toolKind: 'tool' })
    expect(kind()).toBe('tool')
    client.emitLocal({ type: 'trimmed', sessionId, activity: 'tool', activityId: 'c', toolKind: 'waiting' })
    client.emitLocal({ type: 'trimmed', sessionId, activity: 'tool', activityId: 'c' })
    client.emitLocal({ type: 'trimmed', sessionId, activity: 'none' })
    expect(kind()).toBe('waiting')
    client.emitLocal({ type: 'trimmed', sessionId, activity: 'tool_end', activityId: 'c' })
    expect(kind()).toBe('tool')
    chat.setState({ historyLoading: false })
    client.emitLocal({ type: 'trimmed', sessionId, activity: 'thinking', activityId: 'd' })
    client.emitLocal({ type: 'trimmed', sessionId, activity: 'thought_end', activityId: 'a' })
    expect(kind()).toBe('thinking')
    client.emitLocal({ type: 'trimmed', sessionId, activity: 'thought_end', activityId: 'd' })
    expect(kind()).toBe('tool')
    expect(sessionActivityKind(chat.getState(), 'other')).toBe('waiting')
    chat.setState({ sessionId })
    client.emitLocal({ type: 'tool_call_update', sessionId, toolCallUpdate: { toolCallId: 'b', status: 'completed' } })
    expect(kind()).toBe('waiting')
  })

  it('旧 Host 只有序号时舍弃切走前的状态，概览只能补本会话的缺失阶段', () => {
    const { chat, client, chunk } = pane('open')
    const sessionId = 'run'
    const row = { sessionId, action: 'tool_call', state: 'running', runtimeId: 'grok', agent: 'Grok', title: 'task', cwd: '/', at: 1 } as const
    chunk('回复', sessionId)
    expect(sessionActivityKind(chat.getState(), sessionId, row)).toBe('replying')
    client.emitLocal({ type: 'trimmed', sessionId, seq: 19 })
    expect(sessionActivityKind(chat.getState(), sessionId, row)).toBe('tool')
    expect(sessionActivityKind(chat.getState(), 'another', row)).toBe('waiting')
    client.emitLocal({ type: 'trimmed', sessionId, activity: 'replying' })
    expect(sessionActivityKind(chat.getState(), sessionId, row)).toBe('replying')
    client.emitLocal({ type: 'gen_rate', sessionId, active: false })
    expect(sessionActivityKind(chat.getState(), sessionId, row)).toBe('waiting')
  })

  it('直连首帧用在跑会话的最后动作补齐后台阶段，实时结束后回到等待', () => {
    const { chat, client } = pane('open')
    const sessionId = 'run'
    const row = { sessionId, state: 'active', busy: true, lastAction: 'tool_call', awaitingInput: false } as const
    client.emitLocal({ type: 'hello', hostId: 'one', ready: true, roster: [row] })
    expect(sessionActivityKind(chat.getState(), sessionId)).toBe('tool')
    client.emitLocal({ type: 'tool_call_update', sessionId, toolCallUpdate: { toolCallId: 'a', status: 'completed' } })
    expect(sessionActivityKind(chat.getState(), sessionId)).toBe('waiting')
  })

  it('从历史恢复的长调用切到后台后仍显示工具，收到精简结束事件后回到等待', () => {
    const { chat, client, scope } = pane('run')
    const sessionId = 'run'
    chat.setState({
      sessions: [{ sessionId, status: { state: 'active', busy: true } }],
      entries: [{ id: 't', kind: 'tool', title: 'read', verb: 'Read', toolCallId: 'a', status: 'in_progress' }],
    })
    resetSessionState(chat.setState, { sessionId: 'other' }, scope)
    expect(sessionActivityKind(chat.getState(), sessionId)).toBe('tool')
    client.emitLocal({ type: 'trimmed', sessionId, activity: 'tool_end', activityId: 'a' })
    expect(sessionActivityKind(chat.getState(), sessionId)).toBe('waiting')
  })

  it('并行工具按调用结算，迟到的结束事件不能打断后续输出', () => {
    const { chat, client, chunk } = pane()
    const sessionId = 'other'
    const kind = () => sessionActivityKind(chat.getState(), sessionId)
    const start = (id: string, title: string) => client.emitLocal({
      type: 'tool_call', sessionId, toolCall: { toolCallId: id, title, status: 'pending' },
    })
    const finish = (id: string) => client.emitLocal({
      type: 'tool_call_update', sessionId, toolCallUpdate: { toolCallId: id, status: 'completed' },
    })
    start('a', 'read')
    start('b', 'AwaitShell')
    expect(kind()).toBe('waiting')
    finish('b')
    expect(kind()).toBe('tool')
    finish('a')
    expect(kind()).toBe('waiting')
    start('c', 'edit')
    chunk('新的输出', sessionId)
    finish('c')
    expect(kind()).toBe('replying')
    chat.setState({ sessions: [{ sessionId, status: { state: 'idle' } }] })
    expect(kind()).toBe('waiting')
  })

  it('思考只随匹配的计时尾包结束，重试和压缩结束后回到等待', () => {
    const { chat, client } = pane()
    const sessionId = 'other'
    const kind = () => sessionActivityKind(chat.getState(), sessionId)
    const notify = (sessionUpdate: string) => client.emitLocal({
      type: 'session_notification', params: { sessionId, update: { sessionUpdate } },
    })
    client.emitLocal({ type: 'thought', sessionId, thoughtId: 'new', text: '推理' })
    client.emitLocal({ type: 'thought', sessionId, thoughtId: 'old', text: '' })
    expect(kind()).toBe('thinking')
    client.emitLocal({ type: 'thought', sessionId, thoughtId: 'new', text: '' })
    expect(kind()).toBe('waiting')
    notify('auto_compact_started')
    expect(kind()).toBe('compacting')
    notify('auto_compact_completed')
    expect(kind()).toBe('waiting')
    client.emitLocal({ type: 'status', sessionId, retrying: true, text: '' })
    expect(kind()).toBe('retrying')
    client.emitLocal({ type: 'status', sessionId, retrying: false, text: '' })
    expect(kind()).toBe('waiting')
  })

  it('同设备不同会话交错推流，关掉一屏不会清掉另一屏尚未落库的回答', () => {
    vi.useFakeTimers()
    const first = pane('left')
    const second = pane('right')
    first.chunk('一')
    second.chunk('A')
    first.chunk('别的会话', 'right')
    first.chunk('二')
    vi.advanceTimersToNextFrame()
    expect(first.chat.getState().liveStream?.text).toBe('一二')
    expect(second.chat.getState().liveStream?.text).toBe('A')
    first.chunk('三')
    second.chunk('B')
    stop.pop()?.()
    second.chunk('C')
    vi.advanceTimersToNextFrame()
    expect(first.chat.getState().liveStream?.text).toBe('一二三')
    expect(second.chat.getState().liveStream?.text).toBe('A')
  })

  it('不同设备的同名会话分别维护队列版本、命令弹窗和运行时 RPC', async () => {
    const first = pane()
    const second = pane('same', 'two')
    const changed = (text: string, queueRevision: number) => ({
      type: 'queue_changed', sessionId: 'same', params: { entries: [{ id: 'id', text }], queueRevision },
    }) as AcpEvent
    first.client.emitLocal(changed('左', 10))
    second.client.emitLocal(changed('右', 1))
    expect(first.queue.getState().queue.map(row => row.text)).toEqual(['左'])
    expect(second.queue.getState().queue.map(row => row.text)).toEqual(['右'])
    commandsFor(second.scope).matchSlash('/settings')?.cmd.run('')
    expect(second.ui.getState().overlay?.kind).toBe('settings')
    expect(first.ui.getState().overlay).toBeNull()
    const left = vi.spyOn(first.client.providers.grok, 'restartAgent').mockResolvedValue(undefined)
    const right = vi.spyOn(second.client.providers.grok, 'restartAgent').mockResolvedValue(undefined)
    await feature(second.chat.getState(), 'restart')?.run()
    expect(right).toHaveBeenCalledOnce()
    expect(left).not.toHaveBeenCalled()
  })

  it('审批同时在途时，切换左屏只作废左屏回执', async () => {
    const first = pane()
    const second = pane()
    const request: PendingReq = {
      requestId: 'r', receivedAt: 10, interactionKind: 'plan', sessionId: 'same',
      method: 'x.ai/exit_plan_mode', params: {},
    }
    const send = (view: ReturnType<typeof pane>) => {
      const respond = vi.spyOn(view.client, 'respondClientRequest').mockResolvedValue(undefined)
      view.chat.setState({ xaiRequests: [request], planMode: true })
      const completion = view.chat.getState().respondXai('r', { outcome: 'approved' })
      expect(respond).toHaveBeenCalledOnce()
      return completion
    }
    const stale = send(first)
    const current = send(second)
    first.chat.getState().resetToEmpty()
    expect(await stale).toBe(false)
    expect(await current).toBe(true)
    expect(second.chat.getState().xaiRequests).toHaveLength(0)
    expect(second.chat.getState().planMode).toBe(false)
    expect(second.chat.getState().sessionId).toBe('same')
  })
})
