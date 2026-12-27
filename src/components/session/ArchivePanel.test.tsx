import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { transport } from '../../api/client'
import { useChatStore } from '../../store/chat'
import { useUiStore } from '../../store/ui'
import { connectedRuntime } from '../../test/runtime'
import { ArchivePanel } from './ArchivePanel'

vi.mock('../../api/client', () => ({
  transport: {
    onEvent: vi.fn(),
    archivedSessions: vi.fn(),
    changeArchive: vi.fn(),
  },
}))

vi.mock('../../store/toast', () => {
  const service = { pushToast: vi.fn() }
  return { ...service, toastFor: () => service }
})

const initialChat = useChatStore.getState()
const initialUi = useUiStore.getState()

describe('ArchivePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      ...initialChat,
      ...connectedRuntime('codex', { nativeArchive: true, nativeDelete: true }),
      hostId: 'h',
      runtimeHost: 'h',
      guestIdentity: undefined,
      refreshSessionLists: vi.fn().mockResolvedValue(undefined),
    }, true)
    useUiStore.setState({ ...initialUi, overlay: { kind: 'archive', hostId: 'h' } }, true)
  })

  afterEach(() => {
    cleanup()
    useChatStore.setState(initialChat, true)
    useUiStore.setState(initialUi, true)
  })

  it('deduplicates duplicate sessionId rows keeping the newest updatedAt and avoiding React duplicate key errors', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(transport.archivedSessions).mockResolvedValueOnce([
      { sessionId: 'codex_dup', runtimeId: 'codex', cwd: '/repo', summary: 'Older duplicate', updatedAt: '2026-12-27T10:00:00Z' },
      { sessionId: 'codex_keep', runtimeId: 'codex', cwd: '/repo', summary: 'Unique session', updatedAt: '2026-12-27T11:00:00Z' },
      { sessionId: 'codex_dup', runtimeId: 'codex', cwd: '/repo', summary: 'Newer duplicate', updatedAt: '2026-12-27T12:00:00Z' },
    ])
    vi.mocked(transport.changeArchive).mockResolvedValueOnce({
      sessionId: 'codex_dup', runtimeId: 'codex', cwd: '/repo', summary: 'Newer duplicate', updatedAt: '2026-12-27T12:00:00Z',
    })

    try {
      render(<ArchivePanel />)
      expect(await screen.findByText('Newer duplicate')).toBeVisible()
      expect(screen.queryByText('Older duplicate')).toBeNull()
      expect(screen.getByText('Unique session')).toBeVisible()
      expect(screen.getAllByRole('listitem')).toHaveLength(2)
      expect(errorSpy).not.toHaveBeenCalled()

      // Restoring the deduplicated row removes it completely with no stuck ghost row.
      fireEvent.click(screen.getAllByRole('button', { name: '恢复' })[0])
      await waitFor(() => expect(screen.queryByText('Newer duplicate')).toBeNull())
      expect(screen.getAllByRole('listitem')).toHaveLength(1)
      expect(screen.getByText('Unique session')).toBeVisible()
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('keeps the earlier row when duplicate timestamps tie or the earlier entry is newer', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(transport.archivedSessions).mockResolvedValueOnce([
      { sessionId: 's1', runtimeId: 'codex', cwd: '/a', summary: 'First newer', updatedAt: '2026-12-27T15:00:00Z' },
      { sessionId: 's1', runtimeId: 'codex', cwd: '/a', summary: 'Second older', updatedAt: '2026-12-27T14:00:00Z' },
      { sessionId: 's2', runtimeId: 'codex', cwd: '/a', summary: 'Tie first', updatedAt: '2026-12-27T14:00:00Z' },
      { sessionId: 's2', runtimeId: 'codex', cwd: '/a', summary: 'Tie second', updatedAt: '2026-12-27T14:00:00Z' },
    ])
    try {
      render(<ArchivePanel />)
      expect(await screen.findByText('First newer')).toBeVisible()
      expect(screen.getByText('Tie first')).toBeVisible()
      expect(screen.queryByText('Second older')).toBeNull()
      expect(screen.queryByText('Tie second')).toBeNull()
      expect(screen.getAllByRole('listitem')).toHaveLength(2)
      expect(errorSpy).not.toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
  })
})
