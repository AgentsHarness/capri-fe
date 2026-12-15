import { describe, expect, it } from 'vitest'
import type { ChatState } from './types'
import { canReferenceFiles, canResumeWorktree, workspaceCan, workspaceMode, workspaceScope } from './workspace'

function device(patch: Partial<ChatState> = {}) {
  return { hostId: 'A', runtimeHost: 'A', emptyCwd: '/selected', ...patch } as ChatState
}

describe('workspace negotiation', () => {
  it('distinguishes pending, stale, guest and missing workspace handshakes', () => {
    for (const [mode, state] of [
      ['pending', device({ runtimeHost: undefined })],
      ['stale', device({ selectedHostId: 'B' })],
      ['stale', device({ runtimeHost: 'B' })],
      ['guest', device({ guestIdentity: {} as ChatState['guestIdentity'] })],
      ['unsupported', device({ workspace: { version: 0, gitRead: true } })],
    ] as const) {
      expect(workspaceMode(state)).toBe(mode)
      expect(workspaceCan(state, 'gitRead')).toBe(false)
      expect(workspaceCan(state, 'dirs')).toBe(false)
    }
    const absent = device()
    expect(workspaceMode(absent)).toBe('unsupported')
    expect(workspaceCan(absent, 'pathSearch')).toBe(false)
  })

  it.each(['grok', 'pi', 'codex', 'dsh', 'example'])('%s uses Host flags and a separate composer policy', (id) => {
    const state = device({ sessionId: 'opaque', cwd: '/repo', sessions: [{ sessionId: 'opaque', runtimeId: id, cwd: '/repo' }],
      runtimes: [{ id, name: id, available: true, capabilities: { fileReferences: false, gitDiff: false, worktreeResume: true } }],
      workspace: { version: 1, pathSearch: true, gitRead: true, gitWrite: true, worktree: false } })
    expect(workspaceCan(state, 'gitRead')).toBe(true)
    expect(workspaceCan(state, 'gitSync')).toBe(false)
    expect(workspaceCan(state, 'pathSearch')).toBe(true)
    expect(workspaceCan(state, 'contentSearch')).toBe(false)
    expect(canReferenceFiles(state)).toBe(false)
    expect(canResumeWorktree(state)).toBe(false)
    expect(canResumeWorktree({ ...state, workspace: { version: 1, gitWrite: true, worktree: true } })).toBe(true)
    expect(workspaceScope(state)).not.toBe(workspaceScope({ ...state, workspaceEpoch: 2 }))
  })
})
