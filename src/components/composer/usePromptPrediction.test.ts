import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { transport } from '../../api/client'
import { useChatStore } from '../../store/chat'
import { applyPromptPrediction } from '../../store/chat/followUps'
import { workspaceScope } from '../../store/chat/workspace'
import { usePins } from '../../store/historyPins'
import { connectedRuntime } from '../../test/runtime'
import { usePromptPrediction } from './usePromptPrediction'

vi.mock('../../api/client', () => ({
  transport: {
    onEvent: vi.fn(),
    providers: {
      codex: { native: vi.fn() },
    },
  },
}))

const initialChat = useChatStore.getState()
const initialPins = usePins.getState()
const nativeMock = vi.mocked(transport.providers.codex.native)

function seedCodexTurn(extra: Partial<ReturnType<typeof useChatStore.getState>> = {}) {
  useChatStore.setState({
    ...initialChat,
    ...connectedRuntime('codex', { 'codex.turns': true, 'codex.turns.manage': true, inputPrediction: true }),
    sessionId: 's1',
    cwd: '/repo',
    conn: 'ready',
    historyLoading: false,
    historyLoadingMore: false,
    newSessionPending: false,
    modelWriting: undefined,
    compaction: undefined,
    pendingBranch: undefined,
    pending: [],
    xaiRequests: [],
    turnStartedAt: undefined,
    openThoughtId: undefined,
    lastCompletedTurn: { endMs: Date.now(), prediction: { sourceTurnId: 'turn-1' } },
    ...extra,
  }, true)
}

describe('usePromptPrediction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    nativeMock.mockResolvedValue({})
    usePins.setState({ ...initialPins, fePrefs: { ...initialPins.fePrefs, codexPrediction: true } }, true)
    seedCodexTurn()
  })

  afterEach(() => {
    cleanup()
    useChatStore.setState(initialChat, true)
    usePins.setState(initialPins, true)
  })

  it('does not erase pending prediction during transient busy or Plan state, and triggers once idle/non-plan', async () => {
    const scope = workspaceScope(useChatStore.getState())
    useChatStore.setState({
      modelWriting: scope,
      runtimeModeSnapshot: { scope, plan: true },
    })
    nativeMock.mockResolvedValueOnce({ sourceTurnId: 'turn-1', prediction: '运行测试' })

    const { result } = renderHook(() => usePromptPrediction(false))
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(nativeMock).not.toHaveBeenCalled()
    expect(useChatStore.getState().lastCompletedTurn?.prediction).toEqual({ sourceTurnId: 'turn-1' })

    // Clear transient modelWriting and turn Plan mode off -> prediction triggers cleanly.
    act(() => {
      useChatStore.setState({
        modelWriting: undefined,
        runtimeModeSnapshot: { scope, plan: false },
      })
    })
    await waitFor(() => expect(nativeMock).toHaveBeenCalledTimes(1))
    expect(nativeMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'prediction' }),
      { sessionId: 's1', cwd: '/repo' },
      { sourceTurnId: 'turn-1' },
      undefined,
    )
    await waitFor(() => expect(result.current.text).toBe('运行测试'))
  })

  it('triggers when codexPrediction preference is enabled after turn completion', async () => {
    usePins.setState({ fePrefs: { ...usePins.getState().fePrefs, codexPrediction: false } })
    nativeMock.mockResolvedValueOnce({ sourceTurnId: 'turn-1', prediction: '检查构建' })

    const { result } = renderHook(() => usePromptPrediction(false))
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(nativeMock).not.toHaveBeenCalled()
    expect(result.current.text).toBeUndefined()

    act(() => {
      usePins.setState({ fePrefs: { ...usePins.getState().fePrefs, codexPrediction: true } })
    })
    await waitFor(() => expect(result.current.text).toBe('检查构建'))
    expect(nativeMock).toHaveBeenCalledTimes(1)
  })

  it('preserves in-flight prediction across transient scope flicker without sending duplicate requests', async () => {
    nativeMock.mockResolvedValue({})
    const { result } = renderHook(() => usePromptPrediction(false))
    await waitFor(() => expect(nativeMock).toHaveBeenCalledTimes(1))

    const scope = workspaceScope(useChatStore.getState())
    act(() => { useChatStore.setState({ modelWriting: scope }) })
    act(() => { useChatStore.setState({ modelWriting: undefined }) })
    await act(async () => { await new Promise(r => setTimeout(r, 20)) })
    expect(nativeMock).toHaveBeenCalledTimes(1)

    // Delayed async follow_ups still lands on the preserved prediction.
    act(() => {
      const state = useChatStore.getState()
      applyPromptPrediction(useChatStore.setState, state, 'turn-1', '继续下一步')
    })
    expect(result.current.text).toBe('继续下一步')
  })

  it('dismisses on permanent rejection in the same idle scope and on explicit dismiss()', async () => {
    nativeMock.mockRejectedValueOnce(new Error('conflict'))
    renderHook(() => usePromptPrediction(false))
    await waitFor(() => expect(useChatStore.getState().lastCompletedTurn?.prediction).toBeUndefined())
    expect(nativeMock).toHaveBeenCalledTimes(1)

    // Explicit dismiss prevents follow-up resurrection.
    seedCodexTurn({ lastCompletedTurn: { endMs: Date.now(), prediction: { sourceTurnId: 'turn-2', text: '旧建议' } } })
    const { result } = renderHook(() => usePromptPrediction(false))
    expect(result.current.text).toBe('旧建议')
    act(() => result.current.dismiss())
    expect(result.current.text).toBeUndefined()
    expect(useChatStore.getState().lastCompletedTurn?.prediction).toBeUndefined()
  })
})
