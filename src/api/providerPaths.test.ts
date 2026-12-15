import { afterEach, expect, it, vi } from 'vitest'
import { LocalTransport } from './localTransport'

afterEach(() => vi.unstubAllGlobals())

it('chooses the provider path before dispatch and keeps session, directory and device distinct', async () => {
  const http = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ ok: true, agents: [] }))
  vi.stubGlobal('fetch', http)
  const api = new LocalTransport('https://device.test')
  api.setConnectionMode('hub', 'https://hub.test')
  await api.setHost('new host')
  api.setRuntimeVersionSource(host => host === 'new host' ? 10 : 9)
  await api.agentsList('/a & b', 's?&')
  const url = new URL(http.mock.calls[0][0])
  expect(url.pathname).toBe('/api/extensions/grok/agents')
  expect(Object.fromEntries(url.searchParams)).toEqual({ host: 'new host', sessionId: 's?&', cwd: '/a & b' })
  expect(api.apiUrl('/api/session/commands')).toBe('https://hub.test/api/session/commands?host=new%20host')
  expect(api.urlForHost('old', '/api/custom-models')).toBe('https://hub.test/api/custom-models?host=old')
  await api.setHost('old')
  expect(api.apiUrl('/api/memory-list')).toBe('https://hub.test/api/memory-list?host=old')
  await api.setHost('new host')
  api.setGuestMode({ role: 'guest', guest: { id: 'guest', label: 'guest', expiresAt: 0 }, sessions: [] })
  expect(new URL(api.apiUrl('/api/memory-list')).pathname).toBe('/api/memory-list')
})

it('sends one v10 mutation with its key, even if the reply is lost', async () => {
  const http = vi.fn(async (_url: string, _init?: RequestInit): Promise<Response> => { throw new Error('lost') })
  vi.stubGlobal('fetch', http)
  const api = new LocalTransport('https://device.test')
  expect(api.apiUrl('/api/goal/set')).toBe('https://device.test/api/goal/set')
  api.setRuntimeVersionSource(() => 10)
  expect(api.apiUrl('/api/goal/set')).toBe('https://device.test/api/host/goal/set')
  await expect(api.memoryToggle('s1', false, 'one')).rejects.toThrow('lost')
  expect(http).toHaveBeenCalledOnce()
  const [url, init] = http.mock.calls[0]
  expect(url).toBe('https://device.test/api/extensions/grok/memory/toggle')
  expect(new Headers(init?.headers).get('Idempotency-Key')).toBe('one')
  expect(JSON.parse(String(init?.body))).toEqual({ sessionId: 's1', enabled: false })
  api.setRuntimeVersionSource(undefined)
  expect(api.apiUrl('/api/goal/set')).toBe('https://device.test/api/goal/set')
})
