import { describe, expect, it } from 'vitest'
import { queueCapabilities, chooseRuntime, currentRuntime, newRuntime, runtimeCatalog, runtimeOf, sessionCapability, sessionCommand, viewRuntime } from './runtimes'

const runtimes = ['grok', 'pi', 'codex'].map((id) => ({
  id, name: id, available: id !== 'codex', capabilities: {},
}))

describe('runtime routing', () => {
  it('uses an explicit workspace declaration', () => {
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
    // 切草稿运行时清空残留的 /help 等系统条目；已有会话时不清空。
    expect(chooseRuntime(home, 'pi').entries).toEqual([])
    expect(chooseRuntime({ ...home, sessionId: 's1' }, 'pi').entries).toBeUndefined()
  })

  it('keeps opaque IDs pending until an owner can be identified', () => {
    const state = { ...runtimeCatalog('a', runtimes), hostId: 'a', sessionId: 'opaque' }
    for (const id of ['opaque', 'pi_legacy', `codex_${'4'.repeat(32)}`]) {
      expect(runtimeOf(id, state)).toBe('')
      expect(currentRuntime({ ...state, sessionId: id })).toBeUndefined()
    }
    expect(runtimeOf('opaque', { runtimes: [runtimes[1]] })).toBe('pi')
    const active = { ...state, sessions: [{ sessionId: 'opaque', runtimeId: 'pi' }] }
    expect(currentRuntime(active)?.id).toBe('pi')
    expect(currentRuntime({ ...active, runtimeHost: undefined })).toBeUndefined()
    expect(currentRuntime({ ...active, selectedHostId: 'b' })).toBeUndefined()
    expect(currentRuntime({ ...active, runtimes: [{ ...runtimes[1], available: false }] })).toBeUndefined()
    expect(currentRuntime({ ...active, sessionId: undefined })?.id).toBe(state.runtimeChoice)
  })
})

describe('queue capabilities', () => {
  const state = { sessionId: 'opaque', hostId: 'h', runtimeHost: 'h' }
  it('requires explicit grants from the selected device', () => {
    expect(queueCapabilities({}).status).toBe('pending')
    expect(queueCapabilities({ ...state, selectedHostId: 'other' }).status).toBe('stale')
    expect(queueCapabilities(state)).toMatchObject({ followUp: false, interject: false, lock: false })
    const view = { ...state, runtimes: [{ ...runtimes[0], capabilities: { queueEdit: false, queueEditLock: true } }] }
    expect(queueCapabilities(view)).toMatchObject({ edit: false, lock: false, followUp: false, clear: false })
  })
  it.each([[true, false], [false, true], [true, true], [false, false]])('custom driver followUp=%s steer=%s', (followUp, steer) => {
    const view = { ...state, sessions: [{ sessionId: state.sessionId, runtimeId: 'custom' }], runtimes: [{
      id: 'custom', name: 'custom', available: true,
      capabilities: { hostQueue: true, followUp, steer, queueEdit: true, queueRemove: false },
    }] }
    expect(queueCapabilities(view)).toMatchObject({ followUp, steer, hosted: true, toggle: followUp && steer, edit: true, remove: false, lock: false })
  })
})
