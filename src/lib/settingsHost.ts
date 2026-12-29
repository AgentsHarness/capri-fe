import { binaryKeys } from '../api/runtimeBinaries'
import type { HostConfig, RuntimeUpdate } from '../api/hostSettings'

/**
 * `/settings` 页固定操作的 Host。
 *
 * - 页面 origin 本身就是这台 capri-host 时（tray 打开的内嵌页面），以它为准；
 * - 页面没有自身近路（例如从 hub 域名打开）时，用托盘通过 `?host=` 显式带上
 *   的目标兜底。
 *
 * 返回 null 表示无从确定，只能保持现状。hub 的默认 Host 是「最近心跳的那台」，
 * 多台在线时会漂移，绝不能把「没选 Host」当成「交给 hub 默认 Host」。
 */
export function settingsHostTarget(search: string, pageHostId: string | null): string | null {
  const fromUrl = new URLSearchParams(search).get('host')?.trim()
  return pageHostId || fromUrl || null
}

const commandKeys = ['default_runtime', ...binaryKeys] as const
export const runtimeKeys = [...commandKeys, 'pi_sessions_dir', 'pi_approval_extension'] as const

// Merge saved paths without committing unrelated edits in the form.
export function mergeRuntimeUpdate(current: HostConfig, before: HostConfig, saved: HostConfig, update: RuntimeUpdate): HostConfig {
  const next = { ...current, runtime_enabled: saved.runtime_enabled }
  for (const key of binaryKeys) {
    if (current[key] === before[key] || (typeof update === 'string' && key === update + '_bin')) next[key] = saved[key]
  }
  return next
}

export function runtimeCommandsChanged(before: HostConfig, after: HostConfig): boolean {
  return commandKeys.some(key => (before[key] ?? '') !== (after[key] ?? ''))
}

/** 这几项写进文件后，要等 Host 进程重新起来才生效。 */
export function saveNeedsRestart(before: HostConfig, after: HostConfig, runtimeHotReload = false): boolean {
  return (
    (before.port ?? 8765) !== (after.port ?? 8765) ||
    (before.bind ?? '127.0.0.1') !== (after.bind ?? '127.0.0.1') ||
    (before.fe_token ?? '') !== (after.fe_token ?? '') ||
    (before.proxy ?? '') !== (after.proxy ?? '') ||
    (before.no_proxy ?? '') !== (after.no_proxy ?? '') ||
    (before.agent_proxy ?? true) !== (after.agent_proxy ?? true) ||
    (before.hub_proxy ?? true) !== (after.hub_proxy ?? true) ||
    (before.hub_quic ?? false) !== (after.hub_quic ?? false) ||
    (before.pi_sessions_dir ?? '') !== (after.pi_sessions_dir ?? '') ||
    (before.pi_approval_extension ?? '') !== (after.pi_approval_extension ?? '') ||
    (!runtimeHotReload && runtimeCommandsChanged(before, after))
  )
}

export function configFingerprint(c: HostConfig): string {
  return JSON.stringify([
    c.bind ?? '',
    c.port ?? 8765,
    c.host_id ?? '',
    c.host_name ?? '',
    c.hub_url ?? '',
    c.fe_token ?? '',
    ...runtimeKeys.map(key => c[key] ?? ''),
    c.proxy ?? '',
    c.no_proxy ?? '',
    c.agent_proxy ?? true,
    c.hub_proxy ?? true,
    c.hub_quic ?? false,
    c.start_host_on_launch ?? true,
    c.start_at_login ?? false,
    c.keep_awake ?? false,
    c.update_check_hours ?? 24,
    c.auto_update_when_idle ?? false,
  ])
}

/** Bare host means https. Path and query are dropped, matching the host. */
export function normalizeHubURL(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const s = trimmed.includes('://') ? trimmed : `https://${trimmed}`
  try {
    const u = new URL(s)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    if (!u.hostname) return ''
    return `${u.protocol}//${u.host}`
  } catch {
    return ''
  }
}

/** Reuse is offered only when the field is the address the stored credential is bound to. */
export function credentialMatchesField(typed: string, stored: string | undefined): boolean {
  const a = normalizeHubURL(typed)
  const b = normalizeHubURL(stored ?? '')
  return a !== '' && a === b
}

export function saveStatusText(needsRestart: boolean): string {
  if (!needsRestart) return '已保存。'
  return '已保存。请在托盘菜单里点「重启 Host」，或手动重启命令行进程以应用更改。'
}
