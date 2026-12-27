// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import { useChatStore } from '../chat'
import { connectedRuntime } from '../../test/runtime'
import { archiveMaskFor } from './archiveMask'
import { changeArchive } from './archive'

vi.mock('../../api/client', () => ({
  transport: {
    onEvent: vi.fn(),
    getConnectionMode: vi.fn(() => 'local'),
    getHost: vi.fn(() => null),
    changeArchive: vi.fn(),
    listSessions: vi.fn(),
    workspaceListRecent: vi.fn(),
    workspaceList: vi.fn(),
    reportViewingSession: vi.fn(),
  },
}))

vi.mock('../toast', () => {
  const service = { pushToast: vi.fn() }
  return { ...service, toastFor: () => service }
})

const get = useChatStore.getState
const set = useChatStore.setState

function seedGrokSessions() {
  const sessions = [
    { sessionId: 'g1', runtimeId: 'grok', cwd: '/ws', title: 'One' },
    { sessionId: 'g2', runtimeId: 'grok', cwd: '/ws', title: 'Two' },
    { sessionId: 'g3', runtimeId: 'grok', cwd: '/ws', title: 'Three' },
  ]
  const workspaces = [{
    cwd: '/ws',
    label: 'ws',
    sessions: sessions.map(s => ({ ...s })),
  }]
  set({
    ...connectedRuntime('grok', { nativeArchive: true, nativeDelete: true }),
    hostId: 'h',
    runtimeHost: 'h',
    selectedHostId: undefined,
    conn: 'ready',
    sessionId: 'g1',
    cwd: '/ws',
    sessions,
    workspaces,
    workspaceListMode: 'recent',
    workspaceRecentLimit: 50,
    completedNotices: { g2: 1 },
  })
}

describe('archive sidebar count sync', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    archiveMaskFor().clearHost()
    get().resetListRefreshGates()
    seedGrokSessions()
  })

  it('immediately removes archived session from sessions and workspaces and stays decremented even when workspaceListRecent is stale or 502', async () => {
    let resolveWorkspaces!: (v: { groups: ReturnType<typeof get>['workspaces']; count: number }) => void
    vi.mocked(transport.changeArchive).mockResolvedValueOnce({
      sessionId: 'g2', runtimeId: 'grok', cwd: '/ws', summary: 'Two', updatedAt: '2026-12-27T12:00:00Z',
    })
    vi.mocked(transport.listSessions).mockResolvedValue({
      sessions: [
        { sessionId: 'g1', runtimeId: 'grok', cwd: '/ws', title: 'One' },
        { sessionId: 'g3', runtimeId: 'grok', cwd: '/ws', title: 'Three' },
      ],
    })
    vi.mocked(transport.workspaceListRecent).mockImplementationOnce(
      () => new Promise(resolve => { resolveWorkspaces = resolve }),
    )

    const ok = await changeArchive('h', { action: 'archive', runtimeId: 'grok', sessionId: 'g2', cwd: '/ws' })
    expect(ok).toBe(true)

    // Synchronously decremented before background refresh resolves.
    expect(get().sessions.map(s => s.sessionId)).toEqual(['g1', 'g3'])
    expect(get().workspaces[0].sessions.map(s => s.sessionId)).toEqual(['g1', 'g3'])
    expect(get().completedNotices.g2).toBeUndefined()

    // Even if Grok workspaceListRecent still returns g2, archive mask filters it out.
    resolveWorkspaces({
      groups: [{
        cwd: '/ws',
        label: 'ws',
        sessions: [
          { sessionId: 'g1', runtimeId: 'grok', cwd: '/ws', title: 'One' },
          { sessionId: 'g2', runtimeId: 'grok', cwd: '/ws', title: 'Two' },
          { sessionId: 'g3', runtimeId: 'grok', cwd: '/ws', title: 'Three' },
        ],
      }],
      count: 3,
    })
    await vi.waitFor(() => expect(get().workspaceLoading).toBe(false))
    expect(get().workspaces[0].sessions.map(s => s.sessionId)).toEqual(['g1', 'g3'])

    // Even if a subsequent workspaceListRecent fails with 502, count stays 2.
    vi.mocked(transport.workspaceListRecent).mockRejectedValueOnce(new Error('502 Bad Gateway'))
    await get().refreshWorkspaces(0, { immediate: true })
    expect(get().workspaces[0].sessions.map(s => s.sessionId)).toEqual(['g1', 'g3'])

    // Restoring clears the archive mask so g2 reappears immediately on refresh.
    vi.mocked(transport.changeArchive).mockResolvedValueOnce({
      sessionId: 'g2', runtimeId: 'grok', cwd: '/ws', summary: 'Two', updatedAt: '2026-12-27T12:00:00Z',
    })
    vi.mocked(transport.listSessions).mockResolvedValueOnce({
      sessions: [
        { sessionId: 'g1', runtimeId: 'grok', cwd: '/ws', title: 'One' },
        { sessionId: 'g2', runtimeId: 'grok', cwd: '/ws', title: 'Two' },
        { sessionId: 'g3', runtimeId: 'grok', cwd: '/ws', title: 'Three' },
      ],
    })
    vi.mocked(transport.workspaceListRecent).mockResolvedValueOnce({
      groups: [{
        cwd: '/ws',
        label: 'ws',
        sessions: [
          { sessionId: 'g1', runtimeId: 'grok', cwd: '/ws', title: 'One' },
          { sessionId: 'g2', runtimeId: 'grok', cwd: '/ws', title: 'Two' },
          { sessionId: 'g3', runtimeId: 'grok', cwd: '/ws', title: 'Three' },
        ],
      }],
      count: 3,
    })
    expect(await changeArchive('h', { action: 'restore', runtimeId: 'grok', sessionId: 'g2', cwd: '/ws' })).toBe(true)
    await vi.waitFor(() => expect(get().workspaces[0].sessions.map(s => s.sessionId)).toEqual(['g1', 'g3', 'g2']))
  })

  it('drops empty workspace group and resets active session when archiving the only active session', async () => {
    set({
      sessionId: 'g1',
      sessions: [{ sessionId: 'g1', runtimeId: 'grok', cwd: '/ws', title: 'Only' }],
      workspaces: [{ cwd: '/ws', label: 'ws', sessions: [{ sessionId: 'g1', runtimeId: 'grok', cwd: '/ws', title: 'Only' }] }],
    })
    vi.mocked(transport.changeArchive).mockResolvedValueOnce({
      sessionId: 'g1', runtimeId: 'grok', cwd: '/ws', summary: 'Only', updatedAt: '2026-12-27T12:00:00Z',
    })
    vi.mocked(transport.listSessions).mockResolvedValueOnce({ sessions: [] })
    vi.mocked(transport.workspaceListRecent).mockResolvedValueOnce({ groups: [], count: 0 })

    expect(await changeArchive('h', { action: 'archive', runtimeId: 'grok', sessionId: 'g1', cwd: '/ws' })).toBe(true)
    expect(get().sessionId).toBeUndefined()
    expect(get().sessions).toEqual([])
    expect(get().workspaces).toEqual([])
  })

  it('reconciles external restore when a fresh listSessions includes the archived id again, while ignoring stale pre-archive listSessions', async () => {
    let resolveStaleSessions!: (v: { sessions: ReturnType<typeof get>['sessions'] }) => void
    vi.mocked(transport.listSessions).mockImplementationOnce(
      () => new Promise(resolve => { resolveStaleSessions = resolve }),
    )
    const staleRefresh = get().refreshSessions(0, { immediate: true })

    vi.mocked(transport.changeArchive).mockResolvedValueOnce({
      sessionId: 'g2', runtimeId: 'grok', cwd: '/ws', summary: 'Two', updatedAt: '2026-12-27T12:00:00Z',
    })
    vi.mocked(transport.listSessions).mockResolvedValueOnce({
      sessions: [
        { sessionId: 'g1', runtimeId: 'grok', cwd: '/ws', title: 'One' },
        { sessionId: 'g3', runtimeId: 'grok', cwd: '/ws', title: 'Three' },
      ],
    })
    vi.mocked(transport.workspaceListRecent).mockResolvedValue({
      groups: [{
        cwd: '/ws',
        label: 'ws',
        sessions: [
          { sessionId: 'g1', runtimeId: 'grok', cwd: '/ws', title: 'One' },
          { sessionId: 'g2', runtimeId: 'grok', cwd: '/ws', title: 'Two' },
          { sessionId: 'g3', runtimeId: 'grok', cwd: '/ws', title: 'Three' },
        ],
      }],
      count: 3,
    })

    await changeArchive('h', { action: 'archive', runtimeId: 'grok', sessionId: 'g2', cwd: '/ws' })
    // Stale listSessions started before archive arrives with g2 -> must NOT resurrect g2.
    resolveStaleSessions({
      sessions: [
        { sessionId: 'g1', runtimeId: 'grok', cwd: '/ws', title: 'One' },
        { sessionId: 'g2', runtimeId: 'grok', cwd: '/ws', title: 'Two' },
        { sessionId: 'g3', runtimeId: 'grok', cwd: '/ws', title: 'Three' },
      ],
    })
    await staleRefresh
    expect(get().sessions.map(s => s.sessionId)).toEqual(['g1', 'g3'])
    expect(archiveMaskFor().hiddenFor('h')?.has('g2')).toBe(true)

    // Fresh listSessions after external restore includes g2 -> clears mask and restores workspaces.
    vi.mocked(transport.listSessions).mockResolvedValueOnce({
      sessions: [
        { sessionId: 'g1', runtimeId: 'grok', cwd: '/ws', title: 'One' },
        { sessionId: 'g2', runtimeId: 'grok', cwd: '/ws', title: 'Two' },
        { sessionId: 'g3', runtimeId: 'grok', cwd: '/ws', title: 'Three' },
      ],
    })
    await get().refreshSessions(0, { immediate: true })
    expect(archiveMaskFor().hiddenFor('h')?.has('g2')).toBeFalsy()
    await vi.waitFor(() => expect(get().workspaces[0].sessions.map(s => s.sessionId)).toContain('g2'))
  })
})
