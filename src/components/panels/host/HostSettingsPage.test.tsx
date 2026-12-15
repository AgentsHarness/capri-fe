import { CAPABILITY_VERSION } from '../../../api/types/session.generated'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, waitFor } from '@testing-library/react'
import {
  HostSettingsPage,
  credentialMatchesField,
  normalizeHubURL,
  saveNeedsRestart,
  saveStatusText,
} from './HostSettingsPage'

const { transportMock } = vi.hoisted(() => ({
  transportMock: {
    pageHostId: vi.fn(() => 'mba' as string | null),
    getHost: vi.fn(() => null as string | null),
    setHost: vi.fn(),
    getConnectionMode: vi.fn(() => 'hub'),
    apiFetch: vi.fn(),
  },
}))
vi.mock('../../../api/client', () => ({ transport: transportMock }))

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })

beforeEach(() => {
  vi.clearAllMocks()
  transportMock.pageHostId.mockReturnValue('mba')
  transportMock.getHost.mockReturnValue(null)
  transportMock.apiFetch.mockImplementation(async (path: string) => {
    if (path === '/api/host/config') {
      return json({
        ok: true,
        capabilityVersion: CAPABILITY_VERSION,
        config: { host_name: 'MacBook Air', host_id: 'mba' },
        running: { port: 8765, bind: '127.0.0.1', hostId: 'mba', hostName: 'MacBook Air' },
      })
    }
    if (path === '/api/hub/state') {
      return json({
        ok: true,
        hub: { configured: true, paired: true, connected: true, transport: 'ws', uptimeSec: 5 },
      })
    }
    if (path === '/api/probe') return json({ ok: true, version: 'dev' })
    return json({ ok: false })
  })
})

describe('设置页固定目标 Host', () => {
  it('旧 Host 的设置页提示升级并阻止写入和探测', async () => {
    const fallback = transportMock.apiFetch.getMockImplementation()!
    transportMock.apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/api/host/config') return json({ ok: true, config: {} })
      return fallback(path, init)
    })
    const view = render(<HostSettingsPage />)
    expect(await view.findByText(/请升级 Host/)).toBeInTheDocument()
    expect(view.queryByRole('button', { name: '保存' })).toBeNull()
    expect(view.queryByRole('button', { name: '探测 grok' })).toBeNull()
  })

  it('probes the selected runtime and only saves the edited path and default', async () => {
    const fallback = transportMock.apiFetch.getMockImplementation()!
    let patch: unknown
    transportMock.apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/api/host/detect-runtime') {
        expect(JSON.parse(String(init?.body))).toEqual({ target: 'dsh' })
        return json({ ok: true, path: '/opt/dsh' })
      }
      if (path === '/api/host/config' && init?.method === 'POST') patch = JSON.parse(String(init.body))
      return fallback(path, init)
    })
    const view = render(<HostSettingsPage />)
    fireEvent.click(await view.findByRole('button', { name: '探测 dsh' }))
    await waitFor(() => expect(view.getByLabelText(/dsh_bin/)).toHaveValue('/opt/dsh'))
    expect(patch).toBeUndefined()
    fireEvent.change(view.getByRole('combobox'), { target: { value: 'dsh' } })
    fireEvent.click(view.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(patch).toEqual({ dsh_bin: '/opt/dsh', default_runtime: 'dsh' }))
  })

  it('挂载后先把目标 Host 钉住，再发第一个请求', async () => {
    render(<HostSettingsPage />)
    await waitFor(() => expect(transportMock.apiFetch).toHaveBeenCalled())
    expect(transportMock.setHost).toHaveBeenCalledWith('mba')
    expect(transportMock.setHost.mock.invocationCallOrder[0]).toBeLessThan(
      transportMock.apiFetch.mock.invocationCallOrder[0],
    )
  })
})

describe('Host 设置保存', () => {
  it('显示名改动不要求重启', () => {
    expect(saveNeedsRestart({ host_name: 'a' }, { host_name: 'b' })).toBe(false)
  })

  it('端口、绑定、钥匙、代理、grok 路径要求重启', () => {
    expect(saveNeedsRestart({ port: 8765 }, { port: 8766 })).toBe(true)
    expect(saveNeedsRestart({ bind: '127.0.0.1' }, { bind: '0.0.0.0' })).toBe(true)
    expect(saveNeedsRestart({ fe_token: '' }, { fe_token: 'k' })).toBe(true)
    expect(saveNeedsRestart({ proxy: '' }, { proxy: 'http://127.0.0.1:7890' })).toBe(true)
    expect(saveNeedsRestart({ no_proxy: '' }, { no_proxy: 'localhost' })).toBe(true)
    expect(saveNeedsRestart({ grok_bin: '' }, { grok_bin: '/usr/bin/grok' })).toBe(true)
  })

  it('登录自启与休眠偏好由托盘即时应用，不要求重启 Host', () => {
    expect(saveNeedsRestart({ start_at_login: false }, { start_at_login: true })).toBe(false)
    expect(saveNeedsRestart({ keep_awake: false }, { keep_awake: true })).toBe(false)
  })

  it('两个代理开关各自变更都要重启，缺省视为开启', () => {
    expect(saveNeedsRestart({ agent_proxy: true }, { agent_proxy: false })).toBe(true)
    expect(saveNeedsRestart({ hub_proxy: true }, { hub_proxy: false })).toBe(true)
    // 未写过该键与显式 true 等价：不因为「缺省 vs 显式」误判成需要重启。
    expect(saveNeedsRestart({}, { agent_proxy: true })).toBe(false)
    expect(saveNeedsRestart({}, { hub_proxy: true })).toBe(false)
  })

  it('不写协议的地址和已存的 https 地址算同一个 Hub', () => {
    expect(normalizeHubURL('hub.example.com')).toBe('https://hub.example.com')
    expect(credentialMatchesField('hub.example.com', 'https://hub.example.com')).toBe(true)
    expect(credentialMatchesField('https://other.example', 'https://hub.example.com')).toBe(false)
  })

  it('保存成功后提示手动重启，不声称 Host 正在重启', () => {
    expect(saveStatusText(false)).toBe('已保存。')
    const text = saveStatusText(true)
    expect(text).toContain('已保存')
    expect(text).toContain('托盘菜单')
    expect(text).not.toContain('正在重启')
  })
})
