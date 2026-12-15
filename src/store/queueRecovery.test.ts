// @vitest-environment node
import { connectedRuntime } from '../test/runtime'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { transport } from '../api/client'
import { AgentTurnError } from '../api/transport'
import { registerQueueView, rowActions, queueAccess } from './chat/queueAccess'
import type { ChatState } from './chat/types'
import { applyQueueChanged, reconcileQueue, usePromptQueue } from './promptQueue'

vi.mock('../api/client', () => ({ transport: {
  onEvent: vi.fn(), prompt: vi.fn(), queueStatus: vi.fn(), queueRemove: vi.fn(), queueHoldEdit: vi.fn(),
  queueEdit: vi.fn(), queueReleaseEdit: vi.fn(),
} }))

const view = { ...connectedRuntime('grok', { followUp: true, queueEdit: true, queueEditLock: true, images: true }), sessionId: 's', cwd: '/tmp', conn: 'busy' } as ChatState
const row = { id: 'a', text: 'alpha', version: 0 }
const item = { text: row.text, blocks: [{ type: 'text', text: row.text }, { type: 'image', data: 'AA', mimeType: 'image/png' }] }
const queue = usePromptQueue.getState
beforeEach(() => {
  vi.clearAllMocks()
  registerQueueView(() => view)
  queue().switchSession('s', true)
})

describe('queue reconciliation', () => {
  it('keeps native edits pending until the version changes and ignores stale revisions', async () => {
    applyQueueChanged({ entries: [row], queueRevision: 1 })
    vi.mocked(transport.queueHoldEdit).mockResolvedValueOnce()
    vi.mocked(transport.queueEdit).mockResolvedValueOnce()
    vi.mocked(transport.queueStatus).mockResolvedValueOnce({ queue: { entries: [row], queueRevision: 1 } })
    queue().startEdit(0)
    queue().setEditDraft('changed')
    queue().saveEdit()
    await vi.waitFor(() => expect(transport.queueStatus).toHaveBeenCalledTimes(1))
    expect(transport.queueEdit).toHaveBeenCalledWith({ id: 'a', newText: 'changed', expectedVersion: 0 }, 's')
    applyQueueChanged({ entries: [row], queueRevision: 2 })
    expect(queue().queue[0]).toMatchObject({ ...row, pending: '修改队列消息' })
    applyQueueChanged({ entries: [{ ...row, text: 'changed', version: 1 }], queueRevision: 3 })
    applyQueueChanged({ entries: [], queueRevision: 1 })
    expect(queue().queue[0]).toMatchObject({ id: 'a', text: 'changed', version: 1 })
    expect(queue().queue[0].pending).toBeUndefined()
  })

  it('never edits or releases after the hold was rejected', async () => {
    applyQueueChanged({ entries: [row] })
    vi.mocked(transport.queueHoldEdit).mockRejectedValueOnce(new Error('conflict'))
    queue().startEdit(0)
    queue().setEditDraft('rejected')
    queue().saveEdit()
    await vi.waitFor(() => expect(queue().queue[0].pending).toBeUndefined())
    expect(transport.queueReleaseEdit).not.toHaveBeenCalled()
    expect(transport.queueEdit).not.toHaveBeenCalled()
  })

  it('pulls after timeout, retains images, and only accepts an exact ID or explicit settlement', async () => {
    vi.mocked(transport.prompt).mockRejectedValueOnce(new Error('timeout'))
    vi.mocked(transport.queueStatus).mockResolvedValueOnce({ queue: { entries: [{ ...row, id: 'other' }] } })
    queue().enqueue(item, 's', { promptId: row.id })
    await vi.waitFor(() => expect(queue().queue).toHaveLength(2))
    const local = queue().queue[1]
    expect(local).toMatchObject({ id: 'a', uncertain: true, blocks: item.blocks })
    expect(rowActions(local, queueAccess(view), true).promote).toBe(false)
    applyQueueChanged({ entries: [], settledPromptIds: ['a'] })
    expect(queue().queue).toHaveLength(0)
    expect(transport.prompt).toHaveBeenCalledTimes(1)
  })

  it('only explicit refusal enables local recovery', async () => {
    vi.mocked(transport.prompt).mockRejectedValueOnce(new AgentTurnError('rejected', 'conflict', 409))
    queue().enqueue(item, 's', { promptId: 'a' })
    await vi.waitFor(() => expect(queue().queue[0].degraded).toBe(true))
    expect(rowActions(queue().queue[0], queueAccess(view), false).edit).toBe(true)
    expect(transport.queueStatus).not.toHaveBeenCalled()
  })

  it('rejects old status responses after switching away and back, even on the same device', async () => {
    applyQueueChanged({ entries: [row] })
    let finish!: (value: { queue: { entries: unknown[] } }) => void
    vi.mocked(transport.queueStatus).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const read = reconcileQueue()
    queue().switchSession('other')
    queue().switchSession('s')
    finish({ queue: { entries: [] } })
    await read
    expect(queue().queue[0]).toMatchObject(row)
    expect(queue().snapshotReady).toBe(false)
    queue().removeAt('a')
    expect(transport.queueRemove).not.toHaveBeenCalled()
    vi.mocked(transport.queueStatus).mockResolvedValueOnce({ queue: null })
    await reconcileQueue()
    expect(queue().snapshotReady).toBe(false)
    queue().switchSession('s', true)
    expect(queue().queue).toEqual([])
  })
})
