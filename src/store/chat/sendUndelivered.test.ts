// @vitest-environment node
import { connectedRuntime } from '../../test/runtime'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import { usePromptQueue } from '../promptQueue'
import { useChatStore } from '../chat'

vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/transport')>(
    '../../api/transport',
  )
  return {
    AgentTurnError: actual.AgentTurnError,
    transport: {
      prompt: vi.fn(),
      status: vi.fn(),
      cancel: vi.fn(),
      onEvent: vi.fn(() => () => {}),
      getConnectionMode: vi.fn(() => 'hub'),
      lastLiveEventAt: vi.fn(() => undefined),
      setLayerErrorSource: undefined,
    },
  }
})

vi.mock('../toast', () => {
  const service = { pushToast: vi.fn(), dismissToast: vi.fn() }
  return { ...service, toastFor: () => service }
})

describe('host 离线时发出的消息可重试', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    usePromptQueue.setState({
      queues: {},
      queue: [],
      sending: false,
      deletedRows: new Map(),
      editIndex: null,
      editDraft: '',
      editImages: [],
      sessionId: undefined,
    })
    useChatStore.setState({
      sessionId: 's1', ...connectedRuntime('grok', { followUp: true, images: true }),
      cwd: '/repo',
      conn: 'ready',
      entries: [],
      historyLoading: false,
      currentPromptId: undefined,
      lastSentPromptId: undefined,
      turnStartedAt: undefined,
      layerErrors: {},
      pending: [],
    })
  })

  it('明确未投递时保留用户行和重试身份', async () => {
    const { AgentTurnError } = await import('../../api/transport')
    vi.mocked(transport.prompt).mockRejectedValue(
      new AgentTurnError('unreachable', 'host mba 当前离线', 503, 'not_delivered'),
    )

    await useChatStore.getState().send('这条没送出去')

    const state = useChatStore.getState()
    const userRow = state.entries.find((e) => e.kind === 'user')
    expect(userRow).toMatchObject({ delivery: 'not_delivered' })
    const errRow = state.entries.find((e) => e.kind === 'error')
    expect(errRow).toMatchObject({ action: 'resend' })
    // 身份留着：重发要用同一个 promptId，host 侧同号去重。
    expect(state.currentPromptId).toBeTruthy()
    expect(state.lastSentPromptId).toBe(userRow?.id)
  })

  it('以 not_delivered 为准，不依赖文案或错误分类', async () => {
    const { AgentTurnError } = await import('../../api/transport')
    vi.mocked(transport.prompt).mockRejectedValue(
      new AgentTurnError('rejected', 'host 正在重连', 503, 'not_delivered'),
    )

    await useChatStore.getState().send('重连时发的')

    const state = useChatStore.getState()
    const userRow = state.entries.find((e) => e.kind === 'user')
    expect(userRow).toMatchObject({ delivery: 'not_delivered' })
    const errRow = state.entries.find((e) => e.kind === 'error')
    expect(errRow).toMatchObject({ action: 'resend' })
    expect(errRow && 'text' in errRow ? errRow.text : '').toContain('消息未送达')
    const promptId = state.currentPromptId
    expect(promptId).toBeTruthy()

    expect(useChatStore.getState().resendUndeliveredPrompt()).toBe(true)
    await vi.waitFor(() => {
      expect(vi.mocked(transport.prompt)).toHaveBeenCalledTimes(2)
    })
    // 两次发送用同一条 promptId（prompt() 把它原样作为 Idempotency-Key）。
    expect(vi.mocked(transport.prompt).mock.calls[0]?.[1]).toMatchObject({
      promptId,
    })
    expect(vi.mocked(transport.prompt).mock.calls[1]?.[1]).toMatchObject({
      promptId,
    })
  })

  it.each([
    [503, 'unknown'], [503, undefined], [504, undefined], [409, 'idempotency_outcome_unknown'],
  ] as const)('回执丢失 %s %s 只标未知，保留图片块并禁止猜测重试', async (status, code) => {
    const { AgentTurnError } = await import('../../api/transport')
    vi.mocked(transport.prompt).mockRejectedValueOnce(new AgentTurnError('rejected', '断线', status, code))
    const blocks = [{ type: 'image', data: 'AA==', mimeType: 'image/png' }]
    await useChatStore.getState().send('', blocks)
    const state = useChatStore.getState()
    const row = state.entries.find((e) => e.kind === 'user')
    expect(row).toMatchObject({ delivery: 'unknown' })
    expect(state.statusText).toContain('送达状态未知')
    expect(state.resendUndeliveredPrompt('older')).toBe(false)
    expect(state.resendUndeliveredPrompt(row?.id)).toBe(false)
    expect(row?.retryBlocks).toEqual(blocks)
    expect(transport.prompt).toHaveBeenCalledTimes(1)
  })

  it('网络超时只标未知，迟到的 503 不能覆盖已结束的回合', async () => {
    const { AgentTurnError } = await import('../../api/transport')
    // hosts_changed 等非回合事件也会刷新 lastLiveEventAt。
    vi.mocked(transport.lastLiveEventAt).mockReturnValueOnce(Date.now() + 1000)
    vi.mocked(transport.prompt).mockRejectedValueOnce(new Error('timeout'))
    await useChatStore.getState().send('hello')
    expect(useChatStore.getState().entries[0]).toMatchObject({ delivery: 'unknown' })
    vi.mocked(transport.prompt).mockImplementationOnce(async () => {
      useChatStore.setState({ conn: 'ready', turnStartedAt: undefined, currentPromptId: undefined })
      throw new AgentTurnError('rejected', '断线', 503, 'unknown')
    })
    await useChatStore.getState().send('next')
    expect(useChatStore.getState().currentPromptId).toBeUndefined()
    expect(useChatStore.getState().entries.at(-1)?.kind).toBe('user')
  })

  it.each([true, false])('回放已有回执后按目标会话的 busy=%s 同步', async (busy) => {
    const loadHistory = vi.fn().mockResolvedValue(undefined)
    useChatStore.setState({ loadHistory })
    vi.mocked(transport.prompt).mockResolvedValueOnce('replayed')
    vi.mocked(transport.status).mockResolvedValueOnce({
      roster: [
        { sessionId: 'other', busy: !busy, awaitingInput: false, state: busy ? 'idle' : 'active' },
        { sessionId: 's1', busy, awaitingInput: false, state: busy ? 'active' : 'idle' },
      ],
    })
    await useChatStore.getState().send('重试')
    expect(useChatStore.getState().conn).toBe(busy ? 'busy' : 'ready')
    expect(loadHistory).toHaveBeenCalledTimes(busy ? 0 : 1)
  })

  it('重发把那一条回收重画，标记随之消失', async () => {
    const { AgentTurnError } = await import('../../api/transport')
    vi.mocked(transport.prompt)
      .mockRejectedValueOnce(
        new AgentTurnError('unreachable', 'host mba 当前离线', 503, 'not_delivered'),
      )
      .mockResolvedValue(undefined as never)

    await useChatStore.getState().send('这条没送出去')
    expect(
      useChatStore.getState().entries.some(
        (e) => e.kind === 'user' && e.delivery === 'not_delivered',
      ),
    ).toBe(true)

    expect(useChatStore.getState().resendUndeliveredPrompt()).toBe(true)
    // 重发是 fire-and-forget 的 send()，让它跑完。
    await vi.waitFor(() => {
      expect(vi.mocked(transport.prompt)).toHaveBeenCalledTimes(2)
    })
    await vi.waitFor(() => {
      const rows = useChatStore
        .getState()
        .entries.filter((e) => e.kind === 'user')
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ text: '这条没送出去' })
      expect(rows[0]?.kind === 'user' && rows[0].delivery === 'not_delivered').toBeFalsy()
    })
  })

  it('agent 拒绝（400）不是未送达：不留重试标记', async () => {
    const { AgentTurnError } = await import('../../api/transport')
    vi.mocked(transport.prompt).mockRejectedValue(
      new AgentTurnError('rejected', 'bad request', 400),
    )

    await useChatStore.getState().send('会被拒')

    const state = useChatStore.getState()
    expect(
      state.entries.some((e) => e.kind === 'user' && e.delivery === 'not_delivered'),
    ).toBe(false)
    expect(state.entries.some((e) => e.kind === 'error')).toBe(true)
  })

  it('忙时重发：队列行沿用原 promptId（幂等键不换）', async () => {
    const { AgentTurnError } = await import('../../api/transport')
    vi.mocked(transport.prompt).mockRejectedValueOnce(
      new AgentTurnError('unreachable', 'host 不在线', 503, 'not_delivered'),
    )
    await useChatStore.getState().send('忙时重发')

    const promptId = useChatStore.getState().currentPromptId
    expect(promptId).toBeTruthy()

    // 原回合在 host 侧仍在跑：重发走忙时入队。
    useChatStore.setState({ conn: 'busy', turnStartedAt: Date.now() })
    vi.mocked(transport.prompt).mockResolvedValue(undefined as never)
    expect(useChatStore.getState().resendUndeliveredPrompt()).toBe(true)

    const q = usePromptQueue.getState().queue
    expect(q).toHaveLength(1)
    expect(q[0]?.id).toBe(promptId)
    expect(vi.mocked(transport.prompt).mock.calls[1]?.[1]).toMatchObject({
      promptId,
    })
  })
})
