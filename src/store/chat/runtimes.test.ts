import { describe, expect, it } from 'vitest'
import { queueCapabilities, chooseRuntime, negotiatedVersion, newRuntime, runtimeCatalog, runtimeOf, sessionCapability, sessionCommand, viewRuntime } from './runtimes'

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

  it('uses the confirmed owner and device for version negotiation, including opaque IDs', () => {
    const catalog = [
      { ...runtimes[0], capabilityVersion: 9 },
      { ...runtimes[1], id: 'custom', capabilityVersion: 10 },
    ]
    const state = { ...runtimeCatalog('a', catalog, 'grok'), hostId: 'a', sessionId: 'opaque' }
    expect(negotiatedVersion(state, 'a')).toBeUndefined()
    const active = { ...state, sessions: [{ sessionId: 'opaque', runtimeId: 'custom' }] }
    expect(negotiatedVersion(active, 'a')).toBe(10)
    expect(negotiatedVersion(active, 'b')).toBeUndefined()
    expect(negotiatedVersion({ ...active, runtimeHost: undefined }, null)).toBeUndefined()
    expect(negotiatedVersion({ ...active, selectedHostId: 'b' }, 'a')).toBeUndefined()
    expect(negotiatedVersion({ ...active, sessionId: undefined }, null)).toBe(9)
  })
})

describe('queue capability version', () => {
  const state = { sessionId: 'opaque', hostId: 'h', runtimeHost: 'h' }
  it('distinguishes unnegotiated, stale, legacy and explicit false', () => {
    expect(queueCapabilities({}).status).toBe('pending')
    expect(queueCapabilities({ ...state, selectedHostId: 'other' }).status).toBe('stale')
    expect(queueCapabilities(state)).toMatchObject({ followUp: true, interject: true, lock: true })
    const catalog = (capabilityVersion: number) => ({ ...state, runtimes: [{
      id: 'grok', name: 'Native', available: true, capabilityVersion, capabilities: { queueEdit: false, followUp: false },
    }] })
    expect(queueCapabilities(catalog(1))).toMatchObject({ edit: false, lock: false, followUp: false, clear: true })
    expect(queueCapabilities(catalog(6))).toMatchObject({ edit: false, lock: false, followUp: false, clear: false, interject: false })
  })
  it.each([[true, false], [false, true], [true, true], [false, false]])('custom driver followUp=%s steer=%s', (followUp, steer) => {
    const view = { ...state, sessions: [{ sessionId: state.sessionId, runtimeId: 'custom' }], runtimes: [{
      id: 'custom', name: 'custom', available: true, capabilityVersion: 6,
      capabilities: { hostQueue: true, followUp, steer, queueEdit: true, queueRemove: false },
    }] }
    expect(queueCapabilities(view)).toMatchObject({ followUp, steer, hosted: true, toggle: followUp && steer, edit: true, remove: false, lock: false })
  })
})
