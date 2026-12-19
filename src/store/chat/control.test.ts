// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { sendControlPrompt } from './control'
import type { ChatState } from './types'

const mocks = vi.hoisted(() => ({
  enqueue: vi.fn(),
}))

vi.mock('../promptQueue', () => {
  const service = {
    usePromptQueue: {
      getState: () => ({
        enqueue: mocks.enqueue,
        queue: [],
      }),
    },
  }
  return { ...service, queueFor: () => service }
})

describe('sendControlPrompt', () => {
  it('忙时通过队列统一处理', () => {
    mocks.enqueue.mockClear()
    const send = vi.fn()
    const state = { conn: 'busy', sessionId: 's1', send } as unknown as ChatState
    sendControlPrompt(
      () => state,
      vi.fn() as never,
      'workflow "x"',
      '已发送控制指令',
    )
    expect(mocks.enqueue).toHaveBeenCalledWith(
      { text: 'workflow "x"', blocks: [{ type: 'text', text: 'workflow "x"' }] },
      's1',
    )
    expect(send).not.toHaveBeenCalled()
  })

  it('空闲时直接 send + 即时反馈', () => {
    const send = vi.fn()
    const set = vi.fn()
    const state = { conn: 'ready', sessionId: 's1', send } as unknown as ChatState
    sendControlPrompt(() => state, set as never, 'go', 'GO')
    expect(send).toHaveBeenCalledWith('go')
    expect(set).toHaveBeenCalledWith({ statusText: 'GO' })
  })

  it('无 sessionId 时不投递控制消息', () => {
    mocks.enqueue.mockClear()
    const send = vi.fn()
    const state = { conn: 'busy', send } as unknown as ChatState
    sendControlPrompt(() => state, vi.fn() as never, 'x', 'f')
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })
})
