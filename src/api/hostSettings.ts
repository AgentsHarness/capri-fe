import { supportsHost, upgradeMessage } from './hostProtocol'
import { SESSION_PATH } from './types/session.generated'
import { transport } from './client'
import { newIdempotencyKey } from './idempotency'
import type { RuntimeInfo } from './rpc/runtimes'
import { detectBinary, type RuntimeID, type RuntimeConfig } from './runtimeBinaries'

export type DetectTarget = RuntimeID | 'pi_approval_extension'

export interface HostConfig extends RuntimeConfig {
  runtime_enabled?: Partial<Record<RuntimeID, boolean>>
  bind?: string
  port?: number
  host_id?: string
  host_name?: string
  hub_url?: string
  fe_token?: string
  pi_sessions_dir?: string
  pi_approval_extension?: string
  proxy?: string
  no_proxy?: string
  agent_proxy?: boolean
  hub_proxy?: boolean
  hub_quic?: boolean
  start_host_on_launch?: boolean
  start_at_login?: boolean
  keep_awake?: boolean
  update_check_hours?: number
  auto_update_when_idle?: boolean
}

interface HostSettings {
  runtimeSwitches?: boolean
  runtimeHotReload?: boolean
  config: HostConfig
  runtimeEnv?: string[]
  running?: { instanceId?: string; port?: number; bind?: string; hostId?: string; hostName?: string }
}

export interface RuntimeStatus {
  installed?: Record<string, boolean>
  hostId?: string
  ready?: boolean
  instanceId?: string
  defaultRuntimeId?: string
  runtimes: RuntimeInfo[]
}

export type RuntimeUpdate = RuntimeID | { detect_runtimes: true } | Required<Pick<HostConfig, 'runtime_enabled'>>

export async function hostSettings(patch?: HostConfig | { detect_runtimes: true }, client = transport): Promise<HostSettings> {
  const response = patch
    ? await client.apiFetch(SESSION_PATH.HostConfig, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
      }, { idempotencyKey: newIdempotencyKey() })
    : await client.apiFetch(SESSION_PATH.HostConfig)
  const data = await response.json()
  if (!response.ok || !data.ok || !data.config) throw new Error(data.error || 'Host 配置读写失败')
  if (!supportsHost(data)) throw new Error(upgradeMessage)
  const { running, config } = data as HostSettings
  // Display process defaults without writing them back during unrelated edits.
  if (running) {
    config.host_name ||= running.hostName
    config.host_id ||= running.hostId
    config.port ||= running.port
    config.bind ||= running.bind
  }
  return data
}

export async function detectRuntime(target: DetectTarget, client = transport): Promise<string> {
  if (target !== 'pi_approval_extension') return detectBinary(target, undefined, client)
  const response = await client.apiFetch(SESSION_PATH.DetectRuntime, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target }),
  })
  const data = await response.json()
  if (!response.ok || !data.ok || typeof data.path !== 'string' || !data.path) {
    throw new Error(data.error || '没有找到可用路径')
  }
  return data.path
}

export async function runtimeStatus(signal: AbortSignal | undefined, refresh = false, client = transport): Promise<RuntimeStatus> {
  const path = SESSION_PATH.Runtimes + (refresh ? '?refresh=1' : '')
  const response = await client.apiFetch(path, { cache: 'no-store' }, { signal })
  const data = await response.json()
  if (!response.ok || !Array.isArray(data.runtimes)) throw new Error(data.error || '运行时目录不可用')
  if (!supportsHost(data)) throw new Error(upgradeMessage)
  return data
}
