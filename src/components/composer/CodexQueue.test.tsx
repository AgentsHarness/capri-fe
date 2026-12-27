import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import { CodexQueue } from './CodexQueue'
import { useChatStore } from '../../store/chat'
import { transport } from '../../api/client'
import { connectedRuntime } from '../../test/runtime'

vi.mock('../../api/client', () => ({
  transport: {
    onEvent: vi.fn(),
    providers: {
      codex: {
        native: vi.fn(),
      },
    },
  },
}))

const codexNative = () => vi.mocked(transport.providers.codex.native)

beforeEach(() => {
  vi.clearAllMocks()
  useChatStore.setState({
    ...connectedRuntime('codex', { 'codex.submissions': true, 'codex.submissions.manage': true }),
    sessionId: 'codex_s1',
    cwd: '/project',
    conn: 'ready',
    historyLoading: false,
    newSessionPending: false,
    historyLoadError: undefined,
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('CodexQueue 运行时隔离与切换中止', () => {
  it('非 Codex 运行时（OpenCode）永不请求 codex/submissions/read', () => {
    useChatStore.setState({
      ...connectedRuntime('opencode', { commands: true, hostQueue: true }),
      sessionId: 'opencode_s1',
      cwd: '/project',
      conn: 'ready',
    })
    const { container } = render(<CodexQueue />)
    expect(container.firstChild).toBeNull()
    window.dispatchEvent(new Event('focus'))
    expect(codexNative()).not.toHaveBeenCalled()
  })

  it('从 Codex 切换到 OpenCode 时立即中止在飞请求、清掉轮询并不再触发 submissions/read', async () => {
    vi.useFakeTimers()
    let capturedSignal: AbortSignal | undefined
    codexNative().mockImplementationOnce(async (_action, _target, _params, signal) => {
      capturedSignal = signal
      return { data: [{ id: 'sub-1', input: [{ type: 'text', text: 'codex item' }] }] }
    })

    render(<CodexQueue />)
    await act(async () => {
      await Promise.resolve()
    })
    expect(codexNative()).toHaveBeenCalledTimes(1)
    expect(screen.getByText('codex item')).toBeInTheDocument()
    expect(capturedSignal?.aborted).toBe(false)

    // 切到 OpenCode：组件卸载、signal 中止、15s 轮询和 window.focus 均不再发请求
    act(() => {
      useChatStore.setState({
        ...connectedRuntime('opencode', { commands: true, hostQueue: true }),
        sessionId: 'opencode_s2',
        cwd: '/project',
        conn: 'ready',
      })
    })
    expect(capturedSignal?.aborted).toBe(true)
    expect(screen.queryByText('codex item')).toBeNull()

    window.dispatchEvent(new Event('focus'))
    await act(async () => {
      vi.advanceTimersByTime(30_000)
      await Promise.resolve()
    })
    expect(codexNative()).toHaveBeenCalledTimes(1)
  })

  it('Codex 请求在飞期间切换到 OpenCode 时立即 abort 且忽略迟到返回', async () => {
    let resolveLate!: (value: unknown) => void
    let capturedSignal: AbortSignal | undefined
    codexNative().mockImplementationOnce((_action, _target, _params, signal) => {
      capturedSignal = signal
      return new Promise(resolve => { resolveLate = resolve })
    })

    const { container } = render(<CodexQueue />)
    await waitFor(() => expect(codexNative()).toHaveBeenCalledTimes(1))
    expect(capturedSignal?.aborted).toBe(false)

    act(() => {
      useChatStore.setState({
        ...connectedRuntime('opencode', { commands: true }),
        sessionId: 'opencode_s3',
        cwd: '/project',
        conn: 'ready',
      })
    })
    expect(capturedSignal?.aborted).toBe(true)

    await act(async () => {
      resolveLate({ data: [{ id: 'late-1', input: [{ type: 'text', text: 'ghost' }] }] })
      await Promise.resolve()
    })
    expect(container.firstChild).toBeNull()
    expect(codexNative()).toHaveBeenCalledTimes(1)
  })
})
