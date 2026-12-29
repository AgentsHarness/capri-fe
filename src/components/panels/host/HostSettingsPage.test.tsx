import { CAPABILITY_VERSION } from '../../../api/types/session.generated'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, waitFor } from '@testing-library/react'
import { HostSettingsPage } from './HostSettingsPage'
import {
  configFingerprint,
  credentialMatchesField,
  normalizeHubURL,
  saveNeedsRestart,
  saveStatusText,
} from '../../../lib/settingsHost'

const { transportMock } = vi.hoisted(() => ({
  transportMock: {
    onEvent: vi.fn(),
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
  it('内嵌设置只操作当前选择的设备，不会切回页面所在的 Host', async () => {
    transportMock.getHost.mockReturnValue('remote')
    const view = render(<HostSettingsPage embedded={{ hostId: 'remote', active: true }} />)
    const input = await view.findByLabelText('设备显示名')
    expect(transportMock.setHost).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: 'Studio' } })
    transportMock.getHost.mockReturnValue('other')
    transportMock.apiFetch.mockClear()
    fireEvent.click(view.getByRole('button', { name: '保存' }))
    expect(transportMock.apiFetch).not.toHaveBeenCalled()
  })

  it('Hub 未选设备时不向默认 Host 请求配置', () => {
    render(<HostSettingsPage embedded={{ hostId: null, active: true }} />)
    expect(transportMock.apiFetch).not.toHaveBeenCalled()
    expect(transportMock.setHost).not.toHaveBeenCalled()
  })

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

  it('探测和开关单独落盘，刷新保留正在编辑的路径，关闭失败不改变开关', async () => {
    const patches: unknown[] = []
    const config = { pi_bin: '/old/pi', codex_bin: '', dsh_bin: '', runtime_enabled: { codex: false } }
    transportMock.apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/api/host/detect-runtime') return json({ ok: true, path: '/bin/codex' })
      if (path === '/api/host/config') {
        if (init?.method === 'POST') {
          const patch = JSON.parse(String(init.body))
          patches.push(patch)
          if (patch.runtime_enabled?.codex === false) return json({ ok: false, error: '任务执行中' })
          if (patch.detect_runtimes) config.dsh_bin = '/bin/dsh'
          else Object.assign(config, patch)
        }
        return json({ ok: true, capabilityVersion: CAPABILITY_VERSION, runtimeHotReload: true, runtimeSwitches: true, config })
      }
      if (path === '/api/runtimes') return json({ capabilityVersion: CAPABILITY_VERSION, installed: { codex: true }, runtimes: [] })
      return json({ ok: true })
    })
    const view = render(<HostSettingsPage />)
    const toggle = await view.findByRole('switch', { name: '启用 Codex' })
    expect(toggle).not.toBeChecked()
    expect(view.queryByRole('option', { name: 'Codex' })).toBeNull()
    fireEvent.click(view.getByRole('button', { name: '探测 codex' }))
    await waitFor(() => expect(view.getByLabelText(/codex_bin/)).toHaveValue('/bin/codex'))
    expect(toggle).not.toBeChecked()
    expect(view.getByRole('button', { name: '保存' })).toBeDisabled()
    fireEvent.change(view.getByLabelText(/pi_bin/), { target: { value: '/custom/pi' } })
    fireEvent.click(toggle)
    expect(await view.findByRole('option', { name: 'Codex' })).toBeInTheDocument()
    fireEvent.click(toggle)
    expect(await view.findByText('任务执行中')).toBeInTheDocument()
    expect(toggle).toBeChecked()
    fireEvent.click(view.getByRole('button', { name: '刷新能力' }))
    await waitFor(() => expect(view.getByLabelText(/dsh_bin/)).toHaveValue('/bin/dsh'))
    expect(view.getByLabelText(/pi_bin/)).toHaveValue('/custom/pi')
    fireEvent.click(view.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(patches).toEqual([
      { codex_bin: '/bin/codex' }, { runtime_enabled: { codex: true } }, { runtime_enabled: { codex: false } },
      { detect_runtimes: true }, { pi_bin: '/custom/pi' },
    ]))
  })

  it('probes the selected runtime and only saves the edited path and default', async () => {
    const fallback = transportMock.apiFetch.getMockImplementation()!
    let patch: unknown
    transportMock.apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/api/host/detect-runtime') {
        expect(JSON.parse(String(init?.body))).toEqual({ target: 'dsh' })
        return json({ ok: true, path: '/opt/dsh' })
      }
      if (path === '/api/host/config') {
        if (init?.method === 'POST') patch = JSON.parse(String(init.body))
        return json({ ok: true, capabilityVersion: CAPABILITY_VERSION, runtimeHotReload: true, config: patch ?? {}, running: { instanceId: 'same' } })
      }
      if (path === '/api/runtimes') return json({
        capabilityVersion: CAPABILITY_VERSION, instanceId: 'same', defaultRuntimeId: patch ? 'dsh' : '',
        runtimes: [{ id: 'dsh', name: 'DSH', available: !!patch, capabilityVersion: CAPABILITY_VERSION, capabilities: {} }],
      })
      return fallback(path, init)
    })
    const view = render(<HostSettingsPage />)
    fireEvent.click(await view.findByRole('button', { name: '探测 dsh' }))
    await waitFor(() => expect(view.getByLabelText(/dsh_bin/)).toHaveValue('/opt/dsh'))
    expect(patch).toBeUndefined()
    expect(await view.findByText(/当前 Host 默认运行时为 无可用项/)).toBeInTheDocument()
    fireEvent.change(view.getByRole('combobox', { name: /默认运行时/ }), { target: { value: 'dsh' } })
    expect(view.queryByText(/手动重启 Host/)).toBeNull()
    fireEvent.click(view.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(patch).toEqual({ dsh_bin: '/opt/dsh', default_runtime: 'dsh' }))
    expect(await view.findByText(/当前 Host 默认运行时为 DSH/)).toBeInTheDocument()
    expect(view.getByText('当前可用 · 默认')).toBeInTheDocument()
    expect(view.queryByText(/托盘菜单里点/)).toBeNull()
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
  it('更新偏好可即时保存，缺省每天检查、手动安装', () => {
    expect(configFingerprint({})).toBe(configFingerprint({ update_check_hours: 24, auto_update_when_idle: false }))
    for (const change of [{ update_check_hours: 0 }, { auto_update_when_idle: true }]) {
      expect(configFingerprint(change)).not.toBe(configFingerprint({}))
      expect(saveNeedsRestart({}, change)).toBe(false)
    }
  })

  it('显示名改动不要求重启', () => {
    expect(saveNeedsRestart({ host_name: 'a' }, { host_name: 'b' })).toBe(false)
  })

  it('端口、绑定、钥匙、代理和旧 Host 的 grok 路径要求重启', () => {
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

  it('QUIC 默认关闭，切换后要求重启', () => {
    expect(saveNeedsRestart({}, { hub_quic: false })).toBe(false)
    expect(saveNeedsRestart({}, { hub_quic: true })).toBe(true)
    expect(saveNeedsRestart({ hub_quic: true }, { hub_quic: false })).toBe(true)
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

describe('Host 运行时设置', () => {
  it.each(['pi_bin', 'agy_bin', 'codex_bin', 'grok_bin', 'opencode_bin', 'dsh_bin', 'default_runtime'])(
    '%s 在支持热更新的 Host 上填写和清空后直接生效', key => {
      const edited = { [key]: 'pi' }
      expect(configFingerprint(edited)).not.toBe(configFingerprint({}))
      expect(saveNeedsRestart({}, edited, true)).toBe(false)
      expect(saveNeedsRestart(edited, { [key]: '' }, true)).toBe(false)
      expect(saveNeedsRestart({}, edited, false)).toBe(true)
      expect(saveNeedsRestart({}, { ...edited, port: 9888 }, true)).toBe(true)
    },
  )

  it.each(['pi_sessions_dir', 'pi_approval_extension'])('%s 仍需重启', key => {
    expect(saveNeedsRestart({}, { [key]: '/path', pi_bin: '/bin/pi' }, true)).toBe(true)
  })

  it('Hub 页面没有设备目标时不会向上次在线的 Host 发出请求', () => {
    transportMock.pageHostId.mockReturnValue(null)
    const view = render(<HostSettingsPage />)
    expect(transportMock.apiFetch).not.toHaveBeenCalled()
    expect(view.queryByRole('button', { name: '保存' })).toBeNull()
  })

  it('随包审批需显式填入，保存只提交修改项，重启后按新进程回读', async () => {
    let restarted = false
    let patch: Record<string, unknown> | undefined
    const before = { host_id: 'mba', keep_awake: true, agent_env: { KEY: 'private' }, codex_bin: '/old/codex' }
    const fallback = transportMock.apiFetch.getMockImplementation()!
    transportMock.apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/api/host/config') {
        if (init?.method === 'POST') patch = JSON.parse(String(init.body))
        return json({ ok: true, config: { ...before, ...patch }, running: { instanceId: 'i1', port: 9988 }, capabilityVersion: CAPABILITY_VERSION })
      }
      if (path === '/api/runtimes' || path === '/api/runtimes?refresh=1') return json({
        capabilityVersion: CAPABILITY_VERSION, instanceId: restarted ? 'i2' : 'i1', defaultRuntimeId: restarted ? 'pi' : 'grok',
        runtimes: [{ id: 'pi', name: 'Pi', capabilityVersion: CAPABILITY_VERSION, available: true, capabilities: { permissions: restarted } },
          { id: 'grok', name: 'Grok Build', capabilityVersion: CAPABILITY_VERSION, available: true, capabilities: {} }],
      })
      if (path === '/api/host/detect-runtime') {
        const { target } = JSON.parse(String(init?.body))
        return target === 'pi_approval_extension' ? json({ ok: true, path: '/app/pi-approval.ts' }) : json({ ok: false })
      }
      return fallback(path, init)
    })
    const view = render(<HostSettingsPage />)
    const approval = await view.findByLabelText(/pi_approval_extension/)
    expect(approval).toHaveValue('')
    fireEvent.click(view.getByRole('button', { name: '填入随包扩展' }))
    await waitFor(() => expect(approval).toHaveValue('/app/pi-approval.ts'))
    expect(patch).toBeUndefined()
    fireEvent.change(view.getByRole('combobox', { name: /默认运行时/ }), { target: { value: 'pi' } })
    fireEvent.change(view.getByLabelText(/codex_bin/), { target: { value: '' } })
    fireEvent.click(view.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(patch).toEqual({ pi_approval_extension: '/app/pi-approval.ts', default_runtime: 'pi', codex_bin: '' }))
    expect(await view.findByText(/当前 Host 沿用 Pi 本机策略/)).toBeInTheDocument()
    expect(await view.findByText(/已保存。请在托盘菜单/)).toBeInTheDocument()
    const scans = () => transportMock.apiFetch.mock.calls.filter(([path]) => path === '/api/runtimes?refresh=1')
    expect(scans()).toHaveLength(0)
    restarted = true
    fireEvent.click(view.getByRole('button', { name: '刷新能力' }))
    expect(await view.findByText(/当前 Host 已配置 Pi 工具审批扩展/)).toBeInTheDocument()
    expect(await view.findByText(/当前 Host 默认运行时为 Pi/)).toBeInTheDocument()
    expect(view.queryByText(/已保存。请在托盘菜单/)).toBeNull()
    expect(scans()).toHaveLength(1)
  })

  it('探测和保存失败会保留编辑值并显示 Host 诊断', async () => {
    const fallback = transportMock.apiFetch.getMockImplementation()!
    transportMock.apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/api/host/config') {
        if (init?.method === 'POST') return json({ ok: false, error: '无效的 pi_bin' })
        return json({ ok: true, config: {}, capabilityVersion: CAPABILITY_VERSION })
      }
      if (path === '/api/runtimes') return json({ capabilityVersion: CAPABILITY_VERSION, runtimes: [] })
      if (path === '/api/host/detect-runtime') return json({ ok: false, error: '无法定位 pi' })
      return fallback(path, init)
    })
    const view = render(<HostSettingsPage />)
    const input = await view.findByLabelText(/pi_bin/)
    fireEvent.change(input, { target: { value: '/missing' } })
    fireEvent.click(view.getByRole('button', { name: '探测 pi' }))
    expect(await view.findByText('无法定位 pi')).toBeInTheDocument()
    fireEvent.click(view.getByRole('button', { name: '保存' }))
    expect(await view.findByText(/无效的 pi_bin/)).toBeInTheDocument()
    expect(input).toHaveValue('/missing')
    expect(view.getByRole('button', { name: '保存' })).toBeEnabled()
  })
})
