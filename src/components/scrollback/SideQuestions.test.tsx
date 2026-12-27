import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { transport } from '../../api/client'
import { useChatStore } from '../../store/chat'
import type { SideQuestion } from '../../store/chat/sideQuestion'
import { connectedRuntime } from '../../test/runtime'
import { SideAction, SideQuestions } from './SideQuestions'

vi.mock('../../api/client', () => ({
  transport: {
    onEvent: vi.fn(),
    providers: {
      dsh: { native: vi.fn() },
    },
  },
}))

vi.mock('../../store/toast', () => {
  const service = { pushToast: vi.fn() }
  return { ...service, toastFor: () => service }
})

const initialChat = useChatStore.getState()
const dshNative = vi.mocked(transport.providers.dsh.native)

function seedDsh(capabilities: Record<string, boolean>, entries: SideQuestion[]) {
  useChatStore.setState({
    ...initialChat,
    ...connectedRuntime('dsh', capabilities),
    sessionId: 'dsh_1',
    cwd: '/repo',
    conn: 'ready',
    workspace: { version: 1, mkdir: true },
    historyLoading: false,
    newSessionPending: false,
    entries,
  }, true)
}

function SideHarness({ entryId }: { entryId: string }) {
  const entry = useChatStore(s => s.entries.find(e => e.id === entryId)) as SideQuestion | undefined
  return (
    <>
      <SideQuestions />
      {entry && <SideAction entry={entry} />}
    </>
  )
}

describe('SideQuestions & SideAction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
    useChatStore.setState(initialChat, true)
  })

  it('shows 重新读取 after stopping a streaming /btw sidechat and refreshes its reply on click', async () => {
    const entry: SideQuestion = {
      id: 'btw-1',
      kind: 'btw',
      sideId: 'side-1',
      question: '检查当前状态',
      open: true,
      streaming: true,
    }
    seedDsh({ 'dsh.sidechat': true, 'dsh.sidechat.manage': true }, [entry])
    dshNative.mockImplementation(async (item) => {
      if (item.action === 'list') return []
      if (item.action === 'cancel') return { ok: true }
      if (item.action === 'read') {
        return {
          status: 'idle',
          total: 2,
          items: [
            { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '检查当前状态' }] } },
            { type: 'assistant/message', data: { content: [{ type: 'text', text: '已恢复最新回答' }] } },
            { type: 'turn/end', data: { reason: { kind: 'aborted' } } },
          ],
        }
      }
      return {}
    })

    // Start in streaming state with readSide hanging until stopped so stop path is deterministic.
    let resolveInitialRead!: (v: unknown) => void
    dshNative.mockImplementationOnce(async () => []) // list
    dshNative.mockImplementationOnce(() => new Promise(resolve => { resolveInitialRead = resolve })) // initial readSide

    render(<SideHarness entryId="btw-1" />)
    const stopBtn = screen.getByRole('button', { name: '停止侧问' })
    fireEvent.click(stopBtn)

    // Stopping transitions the card to 已停止 and exposes 重新读取.
    const reloadBtn = await screen.findByRole('button', { name: '重新读取' })
    expect(useChatStore.getState().entries[0]).toMatchObject({
      id: 'btw-1',
      streaming: false,
      answer: '已停止',
    })
    resolveInitialRead({ status: 'running', total: 0, items: [] })

    // Clicking 重新读取 calls readSide and populates the refreshed transcript.
    fireEvent.click(reloadBtn)
    await waitFor(() => {
      expect(useChatStore.getState().entries[0]).toMatchObject({
        id: 'btw-1',
        streaming: false,
        answer: '已恢复最新回答',
      })
    })
    expect(dshNative).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'read' }),
      { sessionId: 'dsh_1', cwd: '/repo' },
      { id: 'side-1', limit: 100, visibleOnly: true },
      expect.any(AbortSignal),
    )
    expect(screen.getByRole('button', { name: '重新读取' })).toBeVisible()
  })

  it('renders 重新读取 on errored or stopped sidechat with read-only dsh.sidechat grant, and hides 停止侧问 without manage grant', () => {
    const stopped: SideQuestion = {
      id: 'btw-stopped',
      kind: 'btw',
      sideId: 'side-2',
      question: '只读侧问',
      answer: '已停止',
      open: true,
      streaming: false,
    }
    const streaming: SideQuestion = {
      id: 'btw-live',
      kind: 'btw',
      sideId: 'side-3',
      question: '进行中侧问',
      open: true,
      streaming: true,
    }
    seedDsh({ 'dsh.sidechat': true }, [stopped, streaming])

    const { rerender } = render(<SideAction entry={stopped} />)
    expect(screen.getByRole('button', { name: '重新读取' })).toBeVisible()

    // Errored sidechat also shows 重新读取 and clears error on click.
    const errored: SideQuestion = { ...stopped, error: 'HTTP 502' }
    rerender(<SideAction entry={errored} />)
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }))
    expect(useChatStore.getState().entries[0]).toMatchObject({ id: 'btw-stopped', error: undefined, streaming: true })

    // Without dsh.sidechat.manage, streaming sidechat does not render 停止侧问.
    rerender(<SideAction entry={streaming} />)
    expect(screen.queryByRole('button', { name: '停止侧问' })).toBeNull()
  })
})
