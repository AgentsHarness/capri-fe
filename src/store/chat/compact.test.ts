import { CAPABILITY_VERSION } from '../../api/types/session.generated'
import { runtimeInfo } from '../../test/runtime'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AcpEvent } from '../../api/types'
import { matchSlash } from '../../commands/registry'
import { useChatStore } from '../chat'
import { runtimeCatalog, sessionCapability } from './runtimes'
import { catalogKey } from './commandCatalog'
import { resetSessionState } from './reset'

const request = vi.hoisted(() => vi.fn())
const cancel = vi.hoisted(() => vi.fn())
vi.mock('../../api/client', async () => {
  const { runtimesRpc } = await import('../../api/rpc/runtimes')
  return { transport: { ...runtimesRpc, url: (path: string) => path, fetch: request, cancel, onEvent: vi.fn() } }
})

const { getState: get, setState: set } = useChatStore
const refresh = vi.fn().mockResolvedValue(undefined)
const success = () => Response.json({ ok: true, result: {} })
function select(id: string, compact?: boolean) {
  const capabilities = { commands: true, ...(compact == null ? {} : { compact }) }
  set({
    ...runtimeCatalog('device', [runtimeInfo(id, capabilities)]),
    sessions: [{ sessionId: 'opaque', runtimeId: id }],
  })
  set({ catalogs: { commands: { key: catalogKey(get(), 'commands')!, data: [{ name: 'COMPACT' }] } } })
}
function event(end: string, extra = {}) {
  const type = `auto_compact_${end}`
  get().handleEvent({ type, hostId: 'device', sessionId: 'opaque',
    update: { sessionUpdate: type, reason: 'manual', tokens_after: 12 }, ...extra } as unknown as AcpEvent)
}

beforeEach(() => {
  request.mockReset().mockImplementation(async () => success())
  refresh.mockClear()
  resetSessionState(set, { hostId: 'device', selectedHostId: 'device', sessionId: 'opaque', cwd: '/repo',
    refreshSessionStats: refresh, guestIdentity: undefined, historyLoading: false })
  select('fifth', true)
})

describe('compact session', () => {
  it('keeps unsupported instructions out of a no-argument compact request', async () => {
    set(runtimeCatalog('device', [runtimeInfo('fifth', { compact: true, compactNoArgs: true })]))
    const command = matchSlash('/compact')!.cmd
    expect(command.argHint).toBeUndefined()
    await command.run('keep tests')
    expect(request).not.toHaveBeenCalled()
    await command.run('')
    expect(request).toHaveBeenCalledTimes(1)
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ sessionId: 'opaque' })
  })

  it.each(['grok', 'pi', 'fifth'])('routes %s using the standard schema', async runtime => {
    select(runtime, true)
    const command = matchSlash('/compact keep tests')!
    await command.cmd.run('keep tests')
    expect(request).toHaveBeenCalledTimes(1)
    const [url, init, options] = request.mock.calls[0]
    expect(url).toBe('/api/session/compact')
    expect(JSON.parse(init.body)).toEqual({ sessionId: 'opaque', customInstructions: 'keep tests' })
    expect(options.idempotencyKey).toBeTruthy()
    expect(get().compaction).toBeUndefined()
    expect(refresh).not.toHaveBeenCalled()
  })

  it('requires an explicit compact grant on the current device', async () => {
    set({ runtimes: undefined, runtimeHost: undefined, sessions: [] })
    expect(sessionCapability(get(), 'compact')).toBe(false)
    set(runtimeCatalog('device'))
    expect(sessionCapability(get(), 'compact')).toBe(false)
    for (const id of ['grok', 'codex', 'dsh', 'fifth']) {
      for (const enabled of [false, undefined]) {
        select(id, enabled)
        expect(matchSlash('/compact')).toBeNull()
        await get().compactSession()
      }
    }
    select('grok', false)
    expect(sessionCapability(get(), 'compact')).toBe(false)
    expect(request).not.toHaveBeenCalled()
  })

  it('guards guests, loading, busy and duplicate actions', async () => {
    set({ guestIdentity: {} as NonNullable<ReturnType<typeof get>['guestIdentity']> })
    expect(matchSlash('/compact')).toBeNull()
    await get().compactSession()
    set({ guestIdentity: undefined, historyLoading: true })
    await get().compactSession()
    set({ historyLoading: false, conn: 'busy' })
    await get().compactSession()
    set({ conn: 'ready' })
    await Promise.all([get().compactSession(), get().compactSession()])
    expect(request).toHaveBeenCalledTimes(1)
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ sessionId: 'opaque' })
  })

  it.each(['completed', 'failed', 'cancelled'])('applies one live %s terminal even before the HTTP reply', async (end) => {
    request.mockImplementationOnce(async () => {
      event('started')
      expect(get().compaction?.sessionId).toBe('opaque')
      event(end)
      return end === 'completed' ? success() : Response.json({ ok: false, error: 'refused' })
    })
    await get().compactSession()
    expect(get().compaction).toBeUndefined()
    expect(get().phaseText).toBe('就绪')
    expect(get().entries.map((e) => e.kind)).toEqual(['session_event', 'session_event'])
    expect(refresh).toHaveBeenCalledTimes(end === 'completed' ? 1 : 0)
    expect(get().statusText).toContain({ completed: '已压缩', failed: '失败', cancelled: '取消' }[end]!)
  })

  it('refreshes once when the response wins, and never for history', async () => {
    await get().compactSession()
    event('started')
    event('completed')
    event('completed', { msgSeq: 8 })
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(get().compaction).toBeUndefined()
  })

  it.each(['host', 'session'])('ignores late replies and events after switching %s', async (by) => {
    request.mockImplementationOnce(async () => {
      const sessionId = by === 'host' ? 'opaque' : 'new-session'
      const hostId = by === 'host' ? 'next' : 'device'
      resetSessionState(set, { hostId, selectedHostId: hostId, sessionId, compaction: { sessionId }, statusText: 'new operation' })
      event('completed')
      return success()
    })
    await get().compactSession()
    expect(get().compaction?.sessionId).toBe(get().sessionId)
    expect(get().statusText).toBe('new operation')
    expect(get().entries).toEqual([])
    expect(refresh).not.toHaveBeenCalled()
  })

  it('stops only the current compaction and waits for its terminal', async () => {
    event('started')
    await get().requestCancelTurn()
    expect(cancel).toHaveBeenCalledWith({ cancelSubagents: false }, 'opaque')
    expect(get().compaction).toBeDefined()
    event('cancelled')
    expect(get().compaction).toBeUndefined()
    expect(refresh).not.toHaveBeenCalled()
  })

  it('restores manual work on reconnect without inventing a prompt turn', async () => {
    set({ cwd: undefined, conn: 'connecting' })
    const hello = (compacting: boolean) => get().handleEvent({ type: 'hello', capabilityVersion: CAPABILITY_VERSION, hostId: 'device', ready: true,
      runtimes: get().runtimes, roster: [{ sessionId: 'opaque', busy: compacting, compacting,
        awaitingInput: false, state: compacting ? 'active' : 'idle' }] })
    hello(true)
    expect(get().compaction?.sessionId).toBe('opaque')
    expect(get().turnStartedAt).toBeUndefined()
    await get().compactSession()
    expect(request).not.toHaveBeenCalled()
    event('completed')
    expect(refresh).toHaveBeenCalledTimes(1)
    hello(true)
    hello(false)
    expect(get().compaction).toBeUndefined()
    await get().compactSession()
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('keeps the live start authoritative if the POST connection drops', async () => {
    request.mockImplementationOnce(async () => {
      event('started')
      throw new Error('disconnected')
    })
    await get().compactSession()
    await get().compactSession()
    expect(request).toHaveBeenCalledTimes(1)
    expect(get().compaction?.sessionId).toBe('opaque')
    event('completed')
    expect(get().compaction).toBeUndefined()
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('never changes route on timeout, invalid response, or a rejected write', async () => {
    select('grok', true)
    request.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(new Response(''))
      .mockResolvedValueOnce(Response.json({ ok: false, error: 'unknown' }, { status: 409 }))
    for (let i = 0; i < 3; i++) {
      await get().compactSession()
      expect(get().compaction).toBeUndefined()
      expect(get().statusText).not.toContain('已压缩')
    }
    expect(request.mock.calls.map(([url]) => url)).toEqual(Array(3).fill('/api/session/compact'))
    expect(refresh).not.toHaveBeenCalled()
  })
})
