import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileSearchState } from '../../store/chat/typesPublic'

// chat store 用可变替身（hook 既读 selector 也读 getState/写 setState），
// Grok 走 fuzzy 三件套，Pi 直接取快照。
vi.mock('../../store/chat', () => ({
  useChatStore: Object.assign(vi.fn((sel?: (s: unknown) => unknown) => sel?.(fakeChat)), {
    getState: vi.fn(() => fakeChat),
    setState: vi.fn((patch: Record<string, unknown>) => {
      Object.assign(fakeChat, patch)
    }),
    subscribe: vi.fn(() => () => {}),
  }),
}))
vi.mock('../../api/client', () => ({
  transport: {
    workspaceSearch: vi.fn(),
    searchFuzzyOpen: vi.fn(() => Promise.resolve({ searchId: 'sr-1', sessionId: 'agent' })),
    searchFuzzyChange: vi.fn(() => Promise.resolve({})),
    searchFuzzyClose: vi.fn(() => Promise.resolve({ closed: true })),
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
  runtimes: [{ id: 'pi', capabilities: { fileSearch: true } }],
  fileSearch: null as FileSearchState | null,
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
  fakeChat.fileSearch = null
  fakeChat.runtimeChoice = undefined
  fakeChat.workspace = undefined
  fakeChat.emptyCwd = undefined
  fakeChat.sessionId = undefined
  fakeChat.runtimes[0].capabilities.fileSearch = true
  mockedTransport.workspaceSearch.mockReset()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useAtPicker — @ 触发与 fuzzy 引擎', () => {
  it('首个 @ 只开浮层不发请求（引擎要求非空 query）', async () => {
    const { view, type } = harness()
    type('@', 1)
    expect(view.result.current.atOpen).toBe(true)
    expect(view.result.current.atQuery).toBe('')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    expect(mockedTransport.searchFuzzyOpen).not.toHaveBeenCalled()
  })

  it('@query 防抖后开引擎会话并下发 query，root 记进 fileSearch', async () => {
    const { view, type } = harness()
    type('@sr', 3)
    expect(view.result.current.atOpen).toBe(true)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(mockedTransport.searchFuzzyOpen).toHaveBeenCalledWith({ cwd: '/ws/acp-fe' })
    expect(mockedTransport.searchFuzzyChange).toHaveBeenCalledWith({
      searchId: 'sr-1',
      query: 'sr',
      limit: 20,
    })
    expect(fakeChat.fileSearch).toMatchObject({
      searchId: 'sr-1',
      root: '/ws/acp-fe',
      // 快照未到 → pending，浮层画“搜索中…”而不是假的“没有匹配的文件”
      done: false,
    })
  })

  it('open 在飞时继续打字：最后一发 query 仍然下发（旧实现直接丢弃该次按键）', async () => {
    let resolveOpen: (v: { searchId: string }) => void = () => {}
    mockedTransport.searchFuzzyOpen.mockImplementationOnce(
      () => new Promise<{ searchId: string }>((r) => (resolveOpen = r)),
    )
    const { view, type } = harness()
    type('@s', 2)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(mockedTransport.searchFuzzyOpen).toHaveBeenCalledTimes(1)
    // open 还没回来，用户又敲了一个字符
    type('@sr', 3)
    expect(view.result.current.atQuery).toBe('sr')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    resolveOpen({ searchId: 'sr-1' })
    await act(async () => {
      await Promise.resolve()
    })
    expect(mockedTransport.searchFuzzyChange).toHaveBeenCalledTimes(1)
    expect(mockedTransport.searchFuzzyChange).toHaveBeenCalledWith({
      searchId: 'sr-1',
      query: 'sr',
      limit: 20,
    })
  })

  it('Enter 命中：@token 换成 @<相对路径> 并关掉浮层', async () => {
    const { view, type, setText, setPendingCaret } = harness()
    type('see @sr', 7)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    act(() => view.result.current.pickAtMatch('src/store.ts'))
    expect(setText).toHaveBeenCalledWith('see @src/store.ts ')
    expect(setPendingCaret).toHaveBeenCalledWith(18)
    expect(view.result.current.atOpen).toBe(false)
    expect(mockedTransport.searchFuzzyClose).toHaveBeenCalledWith({ searchId: 'sr-1' })
    expect(fakeChat.fileSearch).toBeNull()
  })

  it('引擎不可用（open 抛错）时浮层保持空态，下一按键可重试', async () => {
    mockedTransport.searchFuzzyOpen.mockImplementationOnce(() => Promise.reject(new Error('404')))
    const { view, type } = harness()
    type('@sr', 3)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(fakeChat.fileSearch).toBeNull()
    expect(mockedTransport.searchFuzzyChange).not.toHaveBeenCalled()
    // 引擎缺席时浮层不关，只是空态（区别于「匹配不到」）
    expect(view.result.current.atOpen).toBe(true)
    // 失败的 open 不缓存：再敲一个字符会重新尝试 open
    type('@sro', 4)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(mockedTransport.searchFuzzyOpen).toHaveBeenCalledTimes(2)
    expect(mockedTransport.searchFuzzyChange).toHaveBeenCalledWith({
      searchId: 'sr-1',
      query: 'sro',
      limit: 20,
    })
  })
})

describe('useAtPicker — 工作区搜索', () => {
  const sessionId = 'pi_' + 'a'.repeat(32)
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(150) })

  it('已协商的 Grok 会话也用 Host 快照，带上原始会话 ID 和目录', async () => {
    fakeChat.workspace = { version: 1, pathSearch: true }
    fakeChat.sessionId = 'opaque'
    mockedTransport.workspaceSearch.mockResolvedValue({ matches: [], total: 0 })
    const { type } = harness()
    type('@abc', 4)
    await tick()
    expect(mockedTransport.workspaceSearch).toHaveBeenCalledWith({
      cwd: '/ws/acp-fe', sessionId: 'opaque', query: 'abc', limit: 20,
    }, expect.any(AbortSignal))
    expect(mockedTransport.searchFuzzyOpen).not.toHaveBeenCalled()
  })

  it('空态只查明确选择的目录；复用相对路径插入，不开 Grok 引擎', async () => {
    fakeChat.runtimeChoice = 'pi'
    mockedTransport.workspaceSearch.mockResolvedValue({ matches: [{ path: 'src/test.ts' }], total: 1 })
    const { type, view, state } = harness()
    type('@te', 3)
    await tick()
    expect(view.result.current.atOpen).toBe(false)
    expect(mockedTransport.workspaceSearch).not.toHaveBeenCalled()
    fakeChat.emptyCwd = '/selected'
    fakeChat.fileSearch = { searchId: 'other', matches: [{ path: 'old' }], done: true }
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
    expect(mockedTransport.searchFuzzyOpen).not.toHaveBeenCalled()
    expect(mockedTransport.searchFuzzyClose).not.toHaveBeenCalled()
    expect(fakeChat.fileSearch?.searchId).toBe('other')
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

  it('搜索失败清空候选，运行时禁用后不回退到 Grok', async () => {
    fakeChat.sessionId = sessionId
    mockedTransport.workspaceSearch.mockRejectedValue(new Error('offline'))
    const { type, view } = harness()
    type('@s', 2)
    await tick()
    expect(view.result.current.fileSearch).toEqual({ matches: [], done: true })
    fakeChat.runtimes[0].capabilities.fileSearch = false
    type('@src', 4)
    await tick()
    expect(view.result.current.atOpen).toBe(false)
    expect(mockedTransport.workspaceSearch).toHaveBeenCalledTimes(1)
    expect(mockedTransport.searchFuzzyOpen).not.toHaveBeenCalled()
  })
})
