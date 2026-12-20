// @vitest-environment node
import { buildComposerBlocks } from '../../lib/composerBlocks'
import { connectedRuntime } from '../../test/runtime'
import { CAPABILITY_VERSION } from '../../api/types/session.generated'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContentBlock, ScrollEntry } from '../../api/types'
import { transport } from '../../api/client'
import { queueRowText, usePromptQueue } from '../promptQueue'
import { adoptTurn } from './turnLifecycle'
import { useChatStore } from '../chat'
import { pushToast } from '../toast'
import { sessionInUse } from './workspace'

vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/transport')>(
    '../../api/transport',
  )
  return {
    AgentTurnError: actual.AgentTurnError,
    transport: {
      prompt: vi.fn(),
      newSession: vi.fn(),
      gitInfo: vi.fn(),
      sessionResume: vi.fn(),
      sessionStats: vi.fn(),
      loadSessionHistory: vi.fn(),
      goalStatus: vi.fn().mockResolvedValue({ goal: null }),
      queueStatus: vi.fn(),
      status: vi.fn(),
      onEvent: vi.fn(() => () => {}),
      getConnectionMode: vi.fn(() => 'local'),
      lastLiveEventAt: vi.fn(() => undefined),
    },
  }
})

vi.mock('../toast', () => {
  const service = {
    pushToast: vi.fn(),
    dismissToast: vi.fn(),
  }
  return { ...service, toastFor: () => service }
})

describe('sendPrompt 切换会话守卫', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      sessionId: 'sess-test-1', ...connectedRuntime('grok', { followUp: true, images: true }),
      cwd: '/workspace',
      entries: [],
      pending: [],
      historyLoading: false,
      conn: 'ready',
    })
  })

  it.each(['http', 'live'])('首次发送时才发现占用（%s），保留未发送的内容并停止等待', async (path) => {
    const get = useChatStore.getState
    useChatStore.setState({ ...connectedRuntime('codex'), sessionInUseScope: undefined, turnStartedAt: undefined })
    const error = { code: 'session_in_use', message: 'writer conflict' }
    if (path === 'http') vi.mocked(transport.prompt).mockRejectedValueOnce(error)
    else vi.mocked(transport.prompt).mockResolvedValueOnce(undefined)
    await get().send('我的提问')
    if (path === 'live') {
      get().handleEvent({ type: 'error', sessionId: 'other', ...error })
      expect(sessionInUse(get())).toBe(false)
      get().handleEvent({ type: 'error', sessionId: get().sessionId, ...error, meta: { promptId: get().currentPromptId } })
    }
    expect(sessionInUse(get())).toBe(true)
    expect(get()).toMatchObject({ conn: 'ready', turnStartedAt: undefined, currentPromptId: undefined })
    expect(get().entries).toMatchObject([{ kind: 'user', text: '我的提问', delivery: undefined }, { kind: 'status' }])
    await get().send('再试一次')
    expect(transport.prompt).toHaveBeenCalledTimes(1)
  })

  it('握手要求升级时，发送、新建和恢复入口都保留现有会话', async () => {
    useChatStore.setState({ hostUpgradeRequired: true })
    try {
      const state = useChatStore.getState()
      await state.send('hello')
      await state.newSession('/workspace')
      await state.continueSession('other', '/workspace')
      expect(transport.prompt).not.toHaveBeenCalled()
      expect(transport.newSession).not.toHaveBeenCalled()
      expect(transport.sessionResume).not.toHaveBeenCalled()
      expect(transport.loadSessionHistory).not.toHaveBeenCalled()
      expect(useChatStore.getState().sessionId).toBe('sess-test-1')
    } finally {
      useChatStore.setState({ hostUpgradeRequired: false })
    }
  })

  it('正在切换会话（historyLoading 为 true）时阻止发送并弹出 toast 提示', async () => {
    useChatStore.setState({ historyLoading: true })

    await useChatStore.getState().send('hello world')

    expect(pushToast).toHaveBeenCalledWith('正在切换会话，请稍候再发送')
    expect(transport.prompt).not.toHaveBeenCalled()
  })

  it('非切换会话中（historyLoading 为 false）时正常发送 prompt', async () => {
    vi.mocked(transport.prompt).mockResolvedValue(undefined as never)

    await useChatStore.getState().send('hello world')

    expect(pushToast).not.toHaveBeenCalled()
    expect(transport.prompt).toHaveBeenCalled()
  })
})

describe('无会话发送：建会话与 prompt 复用同一次操作身份', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      ...connectedRuntime(), sessionId: undefined,
      cwd: undefined,
      emptyCwd: '/selected',
      emptyWorktree: false,
      emptyWorktreeBusy: false,
      entries: [],
      pending: [],
      historyLoading: false,
      conn: 'ready',
      turnStartedAt: undefined,
      pendingOptimisticUserId: undefined,
      openAssistantId: undefined,
      openThoughtId: undefined,
    })
    vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'sess-new' } as never)
    vi.mocked(transport.prompt).mockResolvedValue(undefined as never)
  })

  it.each([undefined, '', '  '])('工作目录为 %j 时阻止发送，忽略上一个会话的 cwd', async (emptyCwd) => {
    useChatStore.setState({ emptyCwd, cwd: '/stale' })
    await useChatStore.getState().send('第一条消息')
    expect(transport.newSession).not.toHaveBeenCalled()
    expect(transport.prompt).not.toHaveBeenCalled()
    expect(useChatStore.getState().sessionId).toBeUndefined()
  })

  it('创建期间再次提交并收到旧会话快照，只向新会话发送一次首条消息', async () => {
    const get = useChatStore.getState
    get().resetToEmpty('/selected')
    const first = get().send('首条消息')
    const repeat = get().send('首条消息')
    get().handleEvent({ type: 'hello', hostId: 'h', capabilityVersion: CAPABILITY_VERSION, ready: true,
      sessionId: 'old', cwd: '/old', busy: true, runtimes: connectedRuntime().runtimes })
    await Promise.all([first, repeat])
    expect(transport.newSession).toHaveBeenCalledTimes(1)
    expect(transport.prompt).toHaveBeenCalledTimes(1)
    expect(transport.prompt).toHaveBeenCalledWith([{ type: 'text', text: '首条消息' }], expect.objectContaining({ sessionId: 'sess-new' }))
    expect(get()).toMatchObject({ sessionId: 'sess-new', cwd: '/selected', newSessionPending: false })
  })

  it('newSession 用 promptId:session，prompt 用同一个 promptId', async () => {
    await useChatStore.getState().send('第一条消息')

    const nsOpts = vi.mocked(transport.newSession).mock.calls[0]?.[0] as
      | { idempotencyKey?: string }
      | undefined
    const promptOpts = vi.mocked(transport.prompt).mock.calls[0]?.[1] as
      | { promptId?: string; sessionId?: string }
      | undefined

    expect(promptOpts?.promptId).toEqual(expect.any(String))
    expect(promptOpts?.sessionId).toBe('sess-new')
    expect(nsOpts?.idempotencyKey).toBe(`${promptOpts?.promptId}:session`)
  })

  it('重发沿用同一个 promptId（以及同一个 newSession 键）', async () => {
    const { AgentTurnError } = await import('../../api/transport')
    vi.mocked(transport.prompt).mockRejectedValueOnce(
      new AgentTurnError('unreachable', 'host 离线', 503, 'not_delivered'),
    )
    await useChatStore.getState().send('会失败的一条')

    const promptId = useChatStore.getState().currentPromptId
    expect(promptId).toEqual(expect.any(String))
    expect(useChatStore.getState().resendUndeliveredPrompt()).toBe(true)
    await vi.waitFor(() => {
      expect(vi.mocked(transport.prompt)).toHaveBeenCalledTimes(2)
    })

    expect(transport.newSession).toHaveBeenCalledTimes(1)
    expect(vi.mocked(transport.prompt).mock.calls[1]).toEqual(vi.mocked(transport.prompt).mock.calls[0])
    expect(vi.mocked(transport.prompt).mock.calls[1]?.[1]).toMatchObject({ promptId })
    expect(vi.mocked(transport.newSession).mock.calls[0]?.[0]).toMatchObject({
      idempotencyKey: `${promptId}:session`,
    })
  })
})

describe('忙时入队复用调用方 promptId', () => {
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
      sessionId: 'sess-busy',
      cwd: '/workspace',
      conn: 'busy', ...connectedRuntime('grok', { followUp: true, images: true }),
      turnStartedAt: Date.now(),
      historyLoading: false,
      entries: [],
      pending: [],
      pendingOptimisticUserId: undefined,
      openAssistantId: undefined,
      openThoughtId: undefined,
    })
    vi.mocked(transport.prompt).mockResolvedValue(undefined as never)
  })

  it('重发送的 promptId 成为队列行 id 与 wire promptId（不换幂等键）', async () => {
    await useChatStore.getState().send('忙时重发', undefined, { promptId: 'pid-resend' })

    const q = usePromptQueue.getState().queue
    expect(q).toHaveLength(1)
    expect(q[0]?.id).toBe('pid-resend')
    expect(transport.prompt).toHaveBeenCalledWith(
      [{ type: 'text', text: '忙时重发' }],
      { sessionId: 'sess-busy', promptId: 'pid-resend', questionTimeoutSecs: 1800 },
    )
  })
})

describe('纯图片 prompt（正文为空，图片只在 blocks 里）', () => {
  const IMG = { type: 'image', data: 'AAAA', mimeType: 'image/png' }
  const IMG2 = { type: 'image', data: 'BBBB', mimeType: 'image/jpeg' }
  const textless = (extra: ContentBlock[]) => [{ type: 'text', text: '' }, ...extra] as ContentBlock[]

  beforeEach(() => {
    vi.clearAllMocks()
    usePromptQueue.setState({
      queues: {},
      queue: [],
      sending: false,
      deletedRows: new Map(),
      editIndex: null,
      editDraft: '',
      sessionId: undefined,
    })
    useChatStore.setState({
      sessionId: 'sess-test-1', ...connectedRuntime('grok', { followUp: true, images: true }),
      cwd: '/workspace',
      entries: [],
      pending: [],
      historyLoading: false,
      conn: 'ready',
      turnStartedAt: undefined,
      openAssistantId: undefined,
      openThoughtId: undefined,
      pendingOptimisticUserId: undefined,
    })
    vi.mocked(transport.prompt).mockResolvedValue(undefined as never)
  })

  it('空闲直发：用户行用 [image] 标记兜底，wire 仍是真 blocks', async () => {
    await useChatStore.getState().send('', textless([IMG]))

    const user = useChatStore
      .getState()
      .entries.find((e) => e.kind === 'user') as Extract<ScrollEntry, { kind: 'user' }>
    expect(user?.text).toBe('[image]')
    // 标记只是显示层：发给 agent 的正文块保持空串，图另走 image block。
    expect(transport.prompt).toHaveBeenCalledWith(
      textless([IMG]),
      expect.objectContaining({ sessionId: 'sess-test-1' }),
    )
  })

  it('本地文件名和路径只用于预览，正文先回传后两张相同图片各吸收一次', async () => {
    const text = '检查 @My File.ts'
    const { blocks } = buildComposerBlocks(text, ['a.png', 'b.png'].map(name => ({
      id: name, label: name, content: '', image: { data: 'AAAA', mimeType: 'image/png', name, size: 3 },
    })), ['My File.ts'])
    const get = useChatStore.getState
    await get().send(text, blocks)
    expect(transport.prompt).toHaveBeenCalledWith([{ type: 'text', text }, IMG, IMG], expect.anything())
    expect(get().entries[0]).toMatchObject({ filePaths: ['My File.ts'], images: [{ name: 'a.png' }, { name: 'b.png' }] })
    get().handleEvent({ type: 'user_chunk', text })
    get().handleEvent({ type: 'image', role: 'user', data: 'AAAA', mimeType: 'image/png' })
    get().handleEvent({ type: 'image', data: 'AAAA', mimeType: 'image/png' })
    get().handleEvent({ type: 'image', role: 'assistant', data: 'AAAA', mimeType: 'image/png' })
    expect(get().entries).toMatchObject([
      { kind: 'user', images: [{ name: 'a.png' }, { name: 'b.png' }] },
      { kind: 'image', role: 'assistant' },
    ])
  })

  it('纯图片的回显先于正文时不追加副本，助手的图片独立显示', async () => {
    const get = useChatStore.getState
    await get().send('', textless([IMG]))
    get().handleEvent({ type: 'image', role: 'user', data: 'AAAA', mimeType: 'image/png' })
    get().handleEvent({ type: 'image', role: 'assistant', data: 'BBBB', mimeType: 'image/jpeg' })
    expect(get().entries).toMatchObject([
      { kind: 'user', imageOnly: true, images: [{ data: 'data:image/png;base64,AAAA' }] },
      { kind: 'image', role: 'assistant', data: 'data:image/jpeg;base64,BBBB' },
    ])
  })

  it('忙时入队：行正文留空 + 图片 blocks，队列行按标记展示', async () => {
    useChatStore.setState({ conn: 'busy', turnStartedAt: Date.now() })

    await useChatStore.getState().send('', textless([IMG, IMG2]))

    const q = usePromptQueue.getState().queue
    expect(q).toHaveLength(1)
    expect(q[0]?.text).toBe('')
    expect(queueRowText(q[0]!)).toBe('[image 1] [image 2]')
    // 排队消息不进 transcript（由队列条展示）。
    expect(useChatStore.getState().entries).toEqual([])
  })

  it('出队收养：纯图片行的用户行带 [image N] 标记', () => {
    adoptTurn(
      useChatStore.setState as never,
      useChatStore.getState,
      { id: 'p1', text: '', blocks: textless([IMG, IMG2]) },
    )

    const user = useChatStore
      .getState()
      .entries.find((e) => e.kind === 'user') as Extract<ScrollEntry, { kind: 'user' }>
    expect(user?.text).toBe('[image 1] [image 2]')
  })
})
