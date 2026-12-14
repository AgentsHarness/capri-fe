import { describe, expect, it } from 'vitest'
import type { ChatState } from './types'
import { canReferenceFiles, canResumeWorktree, workspaceCan, workspaceMode, workspaceScope } from './workspace'

function device(patch: Partial<ChatState> = {}) {
  return { hostId: 'A', runtimeHost: 'A', emptyCwd: '/selected', ...patch } as ChatState
}

describe('workspace negotiation', () => {
  it('distinguishes pending, stale, guest and pre-workspace handshakes', () => {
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
    const legacy = device({ runtimes: [{ id: 'grok', name: 'Grok', available: true,
      capabilityVersion: 1, capabilities: { gitDiff: false } }] })
    expect(workspaceMode(legacy)).toBe('legacy-native')
    expect(workspaceCan(legacy, 'gitWrite')).toBe(false)
    expect(workspaceCan(legacy, 'pathSearch')).toBe(true)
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
