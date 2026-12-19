import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalTransport } from '../../api/localTransport'
import type { AcpEvent, PendingReq } from '../../api/types'
import { commandsFor } from '../../commands/registry'
import { connectedRuntime } from '../../test/runtime'
import { PaneScope } from '../paneScope'
import { queueFor } from '../promptQueue'
import { uiFor } from '../ui'
import { feature } from './extensions'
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
