import { describe, expect, it } from 'vitest'
import { chooseRuntime, newRuntime, runtimeCatalog, runtimeOf, sessionCapability, sessionCommand, viewRuntime } from './runtimes'

const runtimes = ['grok', 'pi', 'codex'].map((id) => ({
  id, name: id, available: id !== 'codex', capabilities: {},
}))

describe('runtime routing', () => {
  it('uses the workspace declaration before falling back to legacy ID prefixes', () => {
    const state = {
      hostId: 'h', runtimeHost: 'h', sessionId: 'opaque',
      workspaces: [{ cwd: '/repo', label: 'repo', sessions: [{ cwd: '/repo', sessionId: 'opaque', runtimeId: 'example' }] }],
      runtimes: [{ id: 'example', name: 'Example', available: true, capabilities: { steer: true } }],
    }
    expect(viewRuntime(state)).toBe('example')
    expect(sessionCapability(state, 'steer')).toBe(true)
  })
  it('routes common commands by capability even for an opaque ID and an unfamiliar adapter', () => {
    const state = {
      hostId: 'h', runtimeHost: 'h', sessionId: 'opaque',
      sessions: [{ sessionId: 'opaque', runtimeId: 'example' }],
      runtimes: [{ id: 'example', name: 'Example', available: true, capabilities: { sessionInfo: true, contextUsage: true } }],
    }
    expect(sessionCommand(state, '/context')).toBe('context')
    expect(sessionCommand(state, '/session-info')).toBe('session-info')
    expect(sessionCommand(state, '/usage')).toBeUndefined()
    expect(sessionCommand(state, '/context detail')).toBeUndefined()
    expect(sessionCommand(state, ' /context')).toBeUndefined()
  })

  it('scopes preferences to the current host and drops unavailable runtimes', () => {
    const home = { hostId: 'home', ...runtimeCatalog('home', runtimes, 'grok') }
    chooseRuntime(home, 'pi')
    expect(runtimeCatalog('home', runtimes, 'grok').runtimeChoice).toBe('pi')
    expect(runtimeCatalog('office', runtimes, 'grok').runtimeChoice).toBe('grok')
    expect(newRuntime({ ...home, hostId: 'office' })).toBeUndefined()
    expect(runtimeCatalog('home', runtimes.slice(0, 1), 'pi').runtimeChoice).toBe('grok')
    expect(chooseRuntime(home, 'codex')).toEqual({})
  })

  it('an existing conversation keeps its original runtime', () => {
    const selection = { hostId: 'pc', runtimeHost: 'pc', runtimeChoice: 'pi' }
    expect(viewRuntime(selection)).toBe('pi')
    expect(viewRuntime({ ...selection, sessionId: 'legacy' })).toBe('grok')
    expect(viewRuntime({ ...selection, sessionId: `codex_${'4'.repeat(32)}` })).toBe('codex')
    expect(runtimeOf('pi_legacy')).toBe('grok')
  })
})
