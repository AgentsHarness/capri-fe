import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runtimeInfo } from '../../test/runtime'

vi.mock('../../store/chat/store', () => {
  const service = {
    useChatStore: Object.assign(vi.fn((sel?: (s: unknown) => unknown) => sel?.(fakeChat)), {
      getState: vi.fn(() => fakeChat),
      setState: vi.fn((patch: Record<string, unknown>) => {
        Object.assign(fakeChat, patch)
      }),
      subscribe: vi.fn(() => () => {}),
    }),
  }
  return { ...service, chatFor: () => service }
})
vi.mock('../../api/client', () => ({
  transport: {
    onEvent: vi.fn(),
    workspaceSearch: vi.fn(),
  },
}))

import { transport } from '../../api/client'
import type { PasteChip } from './pasteChips'
import { useAtPicker } from './useAtPicker'

const fakeChat = {
  hostId: 'device', runtimeHost: 'device',
  workspace: undefined as { version: number; pathSearch: boolean } | undefined,
  cwd: '/ws/acp-fe',
  runtimeChoice: undefined as string | undefined,
  emptyCwd: undefined as string | undefined,
  sessionId: undefined as string | undefined,
  runtimes: [runtimeInfo('pi', { fileReferences: true })],
}

const mockedTransport = vi.mocked(transport)

function harness() {
  const state = { text: '' }
  const setText = vi.fn((v: string | ((t: string) => string)) => {
    state.text = typeof v === 'function' ? v(state.text) : v
  })
  const setChips = vi.fn((up: (cs: PasteChip[]) => PasteChip[]) => up([]))
  const setPendingCaret = vi.fn()
  const taRef = { current: null }
  const view = renderHook(() =>
    useAtPicker({
      get text() {
        return state.text
      },
      setText,
      setChips,
      setPendingCaret,
      taRef: taRef as never,
      composerChromeRef: { current: null } as never,
      shellMode: false,
      slashOpen: false,
    }),
  )
  /** 真 Composer 每次文本变化都重渲染（hook 在 render 时解构 text），harness 同构。 */
  const type = (text: string, caret: number) => {
    state.text = text
    view.rerender()
    act(() => view.result.current.detectAtToken(text, caret))
  }
  return { view, state, setText, setPendingCaret, type }
}

beforeEach(() => {
  vi.clearAllMocks()
  fakeChat.cwd = '/ws/acp-fe'
  fakeChat.runtimeChoice = undefined
  fakeChat.workspace = { version: 1, pathSearch: true }
  fakeChat.emptyCwd = undefined
  fakeChat.sessionId = undefined
  fakeChat.runtimes = [runtimeInfo('pi', { fileReferences: true })]
  mockedTransport.workspaceSearch.mockReset()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useAtPicker — 工作区搜索', () => {
  const sessionId = 'pi_' + 'a'.repeat(32)
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(150) })

  it('首个 @ 只开浮层，失败后下一次输入可重试', async () => {
    fakeChat.sessionId = 'opaque'
    mockedTransport.workspaceSearch.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ matches: [{ path: 'src/store.ts' }], total: 1 })
    const { view, type, setText, setPendingCaret } = harness()
    type('@', 1)
    await tick()
    expect(view.result.current.atOpen).toBe(true)
    expect(mockedTransport.workspaceSearch).not.toHaveBeenCalled()
    type('see @s', 6)
    await tick()
    expect(view.result.current.fileSearch).toEqual({ matches: [], done: true })
    type('see @sr', 7)
    await tick()
    act(() => view.result.current.pickAtMatch(view.result.current.fileSearch!.matches[0].path))
    expect(setText).toHaveBeenCalledWith('see @src/store.ts ')
    expect(setPendingCaret).toHaveBeenCalledWith(18)
    expect(view.result.current.atOpen).toBe(false)
  })

  it('查询带上原始会话 ID 和目录', async () => {
    fakeChat.runtimes = [runtimeInfo('grok', { fileReferences: true })]
    fakeChat.workspace = { version: 1, pathSearch: true }
    fakeChat.sessionId = 'opaque'
    mockedTransport.workspaceSearch.mockResolvedValue({ matches: [], total: 0 })
    const { type } = harness()
    type('@abc', 4)
    await tick()
    expect(mockedTransport.workspaceSearch).toHaveBeenCalledWith({
      cwd: '/ws/acp-fe', sessionId: 'opaque', query: 'abc', limit: 20,
    }, expect.any(AbortSignal))
  })

  it('空态只查明确选择的目录；复用相对路径插入', async () => {
    fakeChat.runtimeChoice = 'pi'
    mockedTransport.workspaceSearch.mockResolvedValue({ matches: [{ path: 'src/test.ts' }], total: 1 })
    const { type, view, state } = harness()
    type('@te', 3)
    await tick()
    expect(view.result.current.atOpen).toBe(false)
    expect(mockedTransport.workspaceSearch).not.toHaveBeenCalled()
    fakeChat.emptyCwd = '/selected'
    type('@te', 3)
    type('@tes', 4)
    expect(view.result.current.fileSearch).toEqual({ matches: [], done: false })
    await tick()
    expect(mockedTransport.workspaceSearch).toHaveBeenCalledTimes(1)
    expect(mockedTransport.workspaceSearch.mock.calls[0][0]).toEqual({ cwd: '/selected', query: 'tes', limit: 20 })
    expect(view.result.current.fileSearch).toEqual({ matches: [{ path: 'src/test.ts' }], total: 1, done: true })
    act(() => view.result.current.pickAtMatch(view.result.current.fileSearch!.matches[0].path))
    expect(state.text).toBe('@src/test.ts ')
    expect(view.result.current.fileSearch).toBeNull()
  })

  it('相同查询在途后重输，旧响应不能回填；切会话时释放请求', async () => {
    fakeChat.sessionId = sessionId
    let stale!: (v: { matches: { path: string }[]; total: number }) => void
    mockedTransport.workspaceSearch.mockImplementationOnce(() => new Promise((resolve) => { stale = resolve }))
      .mockResolvedValueOnce({ matches: [{ path: 'new.ts' }], total: 1 })
    const { type, view } = harness()
    type('@n', 2)
    await tick()
    const [body, signal] = mockedTransport.workspaceSearch.mock.calls[0]
    expect(body).toMatchObject({ cwd: '/ws/acp-fe', sessionId, query: 'n' })
    type('@', 1)
    expect(signal?.aborted).toBe(true)
    type('@n', 2)
    await tick()
    await act(async () => stale({ matches: [{ path: 'old.ts' }], total: 1 }))
    expect(view.result.current.fileSearch?.matches).toEqual([{ path: 'new.ts' }])
    fakeChat.sessionId = 'pi_' + 'b'.repeat(32)
    view.rerender()
    expect(view.result.current.atOpen).toBe(false)
    expect(view.result.current.fileSearch).toBeNull()
    expect(mockedTransport.workspaceSearch.mock.calls[1][1]?.aborted).toBe(true)
  })

  it('搜索失败清空候选，缺失文件引用能力时停止搜索', async () => {
    fakeChat.sessionId = sessionId
    mockedTransport.workspaceSearch.mockRejectedValue(new Error('offline'))
    const { type, view } = harness()
    type('@s', 2)
    await tick()
    expect(view.result.current.fileSearch).toEqual({ matches: [], done: true })
    fakeChat.runtimes = [runtimeInfo('pi')]
    type('@src', 4)
    await tick()
    expect(view.result.current.atOpen).toBe(false)
    expect(mockedTransport.workspaceSearch).toHaveBeenCalledTimes(1)
  })
})
