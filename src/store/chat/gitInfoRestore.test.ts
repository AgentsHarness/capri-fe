import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import { useChatStore } from '../chat'
import { clearContinueSessionTimer } from './globals'

vi.mock('../../api/client', () => ({
  transport: {
    sessionResume: vi.fn(),
    gitInfo: vi.fn(),
    sessionStats: vi.fn(),
    loadSessionHistory: vi.fn(),
    goalStatus: vi.fn().mockResolvedValue({ goal: null }),
    queueStatus: vi.fn(),
    status: vi.fn(),
    onEvent: vi.fn(() => () => {}),
    getConnectionMode: vi.fn(() => 'local'),
    connect: vi.fn(),
    disconnect: vi.fn(),
  },
}))

const SID = 's-git-restore'
const CWD = '/repo'
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * 状态栏 git 分支在"回放老对话"后消失的回归。
 *
 * 分支来源：agent 的 git_head_changed（HEAD 真变了才发）与 refreshGitInfo
 * （会话切换补拉 + 可见时 TTL 探盘，对齐 TUI cwd_git_info_lazy）。continueSession 在
 * resume 返回后立即 fire refreshGitInfo（不 await），而 loadHistory 的
 * 快照复位里也清 gitInfo——host 实测 git-info ~25ms、它前面的
 * session/activity ~24ms，两者同量级，轮询结果常常先落地、随后被
 * 复位抹掉，且此后无人再取。
 */
describe('会话切换后恢复状态栏 git 分支', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      hostId: 'local',
      runtimeHost: 'local', workspace: { version: 1, gitRead: true },
      sessionId: SID,
      cwd: CWD,
      entries: [],
      pending: [],
      historyLoading: false,
      gitInfo: undefined,
    })
    vi.mocked(transport.loadSessionHistory).mockResolvedValue({
      updates: [],
      promptStarts: [],
      totalCount: 0,
      hasMore: false,
    } as never)
    vi.mocked(transport.queueStatus).mockResolvedValue({ queue: {} } as never)
    vi.mocked(transport.status).mockResolvedValue({} as never)
    vi.mocked(transport.sessionStats).mockResolvedValue({} as never)
    vi.mocked(transport.gitInfo).mockResolvedValue({
      branch: 'main',
      isWorktree: false,
      mainRepo: '',
    } as never)
  })

  afterEach(() => {
    clearContinueSessionTimer()
    useChatStore.getState().stopTopTaskPolling()
  })

  it('loadHistory 快照复位不再清掉本会话已取到的分支', async () => {
    useChatStore.setState({ gitInfo: { branch: 'main', isWorktree: false } })

    await useChatStore.getState().loadHistory(SID, CWD)

    expect(useChatStore.getState().gitInfo?.branch).toBe('main')
  })

  it('换会话先清掉上一个会话的分支（同步锚定阶段，不等任何往返）', async () => {
    let releaseResume: (() => void) | undefined
    vi.mocked(transport.sessionResume).mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseResume = () => resolve({})
        }),
    )
    useChatStore.setState({ gitInfo: { branch: 'stale-branch' } })

    const loading = useChatStore.getState().continueSession('other-sid', '/other')
    // resume 尚未返回：视图已锚定到新会话，旧分支必须已经消失。
    await wait(0)
    expect(useChatStore.getState().gitInfo).toBeUndefined()

    releaseResume?.()
    await loading
  })

  it('轮询早于历史快照落地时，回放完成后仍显示分支（真实丢分支时序）', async () => {
    vi.mocked(transport.sessionResume).mockResolvedValue({} as never)
    // 任务探测是可选能力，直接控制快照返回，让 git-info 确定先落地。
    let releaseHistory!: () => void
    vi.mocked(transport.loadSessionHistory).mockImplementationOnce(() => new Promise(resolve => {
      releaseHistory = () => resolve({ updates: [], promptStarts: [], totalCount: 0, hasMore: false })
    }))

    const loading = useChatStore.getState().continueSession(SID, CWD)
    await vi.waitFor(() => expect(useChatStore.getState().gitInfo?.branch).toBe('main'))
    expect(useChatStore.getState().historyLoadedAt).toBeUndefined()
    releaseHistory()
    await loading
    expect(useChatStore.getState().historyLoadedAt).toBeDefined()

    expect(useChatStore.getState().historyLoadError).toBeUndefined()
    expect(useChatStore.getState().gitInfo?.branch).toBe('main')
  })

  it('探盘在飞时 git_head_changed 先到，旧探盘结果不得盖掉新分支', async () => {
    let release: ((v: { branch: string }) => void) | undefined
    vi.mocked(transport.gitInfo).mockImplementation(
      () =>
        new Promise((resolve) => {
          release = (v) => resolve(v as never)
        }),
    )
    const pulling = useChatStore.getState().refreshGitInfo()
    useChatStore.getState().handleEvent({
      type: 'git_head_changed',
      params: { sessionId: SID, branch: 'new-from-event' },
    } as never)
    expect(useChatStore.getState().gitInfo?.branch).toBe('new-from-event')
    release?.({ branch: 'stale-from-probe' })
    await pulling
    expect(useChatStore.getState().gitInfo?.branch).toBe('new-from-event')
  })
})
