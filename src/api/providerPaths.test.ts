import { SESSION_PATH } from './types/session.generated'
import { afterEach, expect, it, vi } from 'vitest'
import { LocalTransport } from './localTransport'

afterEach(() => vi.unstubAllGlobals())

it('chooses the provider path before dispatch and keeps session, directory and device distinct', async () => {
  const http = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ ok: true, personas: [] }))
  vi.stubGlobal('fetch', http)
  const api = new LocalTransport('https://device.test')
  api.setConnectionMode('hub', 'https://hub.test')
  await api.setHost('new host')
  await api.providers.grok.personasList('/a & b', 's?&')
  const url = new URL(http.mock.calls[0][0])
  expect(url.pathname).toBe('/api/extensions/grok/personas')
  expect(Object.fromEntries(url.searchParams)).toEqual({ host: 'new host', sessionId: 's?&', cwd: '/a & b' })
  expect(api.apiUrl('/api/session/commands')).toBe('https://hub.test/api/session/commands?host=new%20host')
  expect(api.urlForHost('other', SESSION_PATH.GrokModelsList)).toBe('https://hub.test/api/extensions/grok/models/list?host=other')
  api.setGuestMode({ role: 'guest', guest: { id: 'guest', label: 'guest', expiresAt: 0 }, sessions: [] })
  expect(new URL(api.apiUrl(SESSION_PATH.GrokPlan)).pathname).toBe('/api/extensions/grok/plan')
})

it('sends one mutation with its key, even if the reply is lost', async () => {
  const http = vi.fn(async (_url: string, _init?: RequestInit): Promise<Response> => { throw new Error('lost') })
  vi.stubGlobal('fetch', http)
  const api = new LocalTransport('https://device.test')
  expect(api.apiUrl(SESSION_PATH.HostGoalSet)).toBe('https://device.test/api/host/goal/set')
  await expect(api.providers.grok.memoryToggle('s1', false, 'one')).rejects.toThrow('lost')
  expect(http).toHaveBeenCalledOnce()
  const [url, init] = http.mock.calls[0]
  expect(url).toBe('https://device.test/api/extensions/grok/memory/toggle')
  expect(new Headers(init?.headers).get('Idempotency-Key')).toBe('one')
  expect(JSON.parse(String(init?.body))).toEqual({ sessionId: 's1', enabled: false })
})

it('isolates provider methods from the shared API and binds them to one connection', async () => {
  const http = vi.fn(async (_url: string) => Response.json({ ok: true, personas: [] }))
  vi.stubGlobal('fetch', http)
  const first = new LocalTransport('https://one.test')
  const second = new LocalTransport('https://two.test')
  expect(first).not.toHaveProperty('personasList')
  expect(first.providers.grok).not.toHaveProperty('setModel')
  const { personasList } = first.providers.grok
  await second.providers.grok.personasList('/two', 's2')
  await personasList('/one', 's1')
  expect(http.mock.calls.map(([url]) => new URL(url).origin)).toEqual(['https://two.test', 'https://one.test'])
})
