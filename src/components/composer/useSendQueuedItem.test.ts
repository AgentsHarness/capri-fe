import { renderHook } from '@testing-library/react'
import { connectedRuntime } from '../../test/runtime'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import { usePromptQueue } from '../../store/promptQueue'
import { registerQueueView } from '../../store/chat/queueAccess'
import type { ChatState } from '../../store/chat/types'
import { useToastStore } from '../../store/toast'
import { useSendQueuedItem } from './useSendQueuedItem'

const chat = vi.hoisted(() => ({
  sessionId: 's', conn: 'busy', xaiRequests: [] as unknown[], pending: [] as unknown[], cancel: vi.fn(),
}))
vi.mock('../../store/chat/store', () => {
  const service = { useChatStore: { getState: () => chat } }
  return { ...service, chatFor: () => service }
})
vi.mock('../../api/client', () => ({ transport: { onEvent: vi.fn(), queueInterject: vi.fn(async () => undefined) } }))
vi.mock('../../commands/registry', () => ({ escapeSlash: (t: string) => t }))

const row = { id: 'a', text: 'first', blocks: [], version: 2, ts: 1, behavior: 'followUp' as const }
const options = { sendLocal: vi.fn(async () => undefined), pushHistory: vi.fn(), setInterjectTarget: vi.fn() }

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(chat, connectedRuntime('pi', { hostQueue: true, steer: true, queueInterject: true }))
  chat.pending = []
  registerQueueView(() => chat as unknown as ChatState)
  usePromptQueue.setState({ sessionId: chat.sessionId, queue: [row], sending: false, snapshotReady: true })
  useToastStore.setState({ toasts: [] })
})

describe('立即发送 Host 队列行', () => {
  it.each([{ behavior: 'steer' as const }, { behavior: undefined, retrySteer: true }])('引导重试保留身份、方式、附件和超时，不能取消原回合 %o', async source => {
    const blocks = [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }]
    const failed = { ...row, blocks, degraded: true, ...source, questionTimeoutSecs: 90 }
    usePromptQueue.setState({ queue: [failed] })
    let remaining = -1
    options.sendLocal.mockImplementationOnce(async () => {
      remaining = usePromptQueue.getState().queue.length
    })
    const send = renderHook(() => useSendQueuedItem(options)).result.current
    await send()
    expect(chat.cancel).not.toHaveBeenCalled()
    expect(options.sendLocal).toHaveBeenCalledWith('first', blocks, expect.objectContaining({
      promptId: 'a', questionTimeoutSecs: 90, steer: true,
    }))
    expect(remaining).toBe(0)
    expect(usePromptQueue.getState().queue).toEqual([failed])
  })

  it('版本冲突保留主机所有权，不会变成取消回合后重发的本地行', async () => {
    vi.mocked(transport.queueInterject).mockRejectedValueOnce(Object.assign(new Error('conflict'), { httpStatus: 409 }))
    const send = renderHook(() => useSendQueuedItem(options)).result.current
    await send()
    expect(transport.queueInterject).toHaveBeenCalledWith({ id: 'a', expectedVersion: 2 }, 's')
    expect(usePromptQueue.getState().queue).toEqual([row])
    expect(useToastStore.getState().toasts.at(-1)?.text).toContain('conflict')
    await send()
    expect(chat.cancel).not.toHaveBeenCalled()
    expect(options.sendLocal).not.toHaveBeenCalled()
  })
  it('按队首触发确认后即使已出队，也不能套用到新队首或原生引导', () => {
    chat.pending = [{}]
    const send = renderHook(() => useSendQueuedItem(options)).result.current
    expect(send()).toBeNull()
    const target = options.setInterjectTarget.mock.calls[0]?.[0]
    expect(target).toMatchObject({ id: 'a', version: 2 })
    usePromptQueue.setState({ queue: [{ ...row, id: 'b' }] })
    expect(send(target.id, true)).toBeNull()
    usePromptQueue.setState({ queue: [{ ...row, behavior: 'steer' }] })
    expect(send('a', true)).toBeNull()
    expect(transport.queueInterject).not.toHaveBeenCalled()
  })
})
