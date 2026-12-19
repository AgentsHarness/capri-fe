import { paneService } from './paneScope'
import { usePins } from './historyPins'
import type { SettingsSource } from './chat/runtimeFeatures'
import {
  TOOL_CALL_DENSITY_CHOICES,
  TOOL_CALL_DENSITY_DEFAULT,
  type SettingsPayload,
  type ToolCallDensity,
} from '../api/transport'
import { toolDefaultDisplay } from '../scrollback/toolDefault'

// Settings are shared by views of the same provider on the same device.
// Failed or superseded reads must not populate another view's cache.
type UiSection = Record<string, unknown>

const DENSITY_IDS: readonly ToolCallDensity[] = TOOL_CALL_DENSITY_CHOICES.map(
  (c) => c.id,
)

export function densityForRank(rank?: number): ToolCallDensity {
  return rank === undefined ? TOOL_CALL_DENSITY_DEFAULT : DENSITY_IDS[rank] ?? TOOL_CALL_DENSITY_DEFAULT
}

export function toolCallDensity(): ToolCallDensity {
  return densityForRank(usePins.getState().fePrefs.toolDensityRank)
}

/** Level index, 0 = detailed … 4 = compact-all-grouped. Higher = groups more. */
export function toolCallDensityRank(d: ToolCallDensity = toolCallDensity()): number {
  return DENSITY_IDS.indexOf(d)
}

/** grouped 起编辑段成组（grouped 各自成组，compact 与探查段合并）。 */
export function densityGroupsEdits(d: ToolCallDensity = toolCallDensity()): boolean {
  return toolCallDensityRank(d) >= DENSITY_IDS.indexOf('compact-grouped')
}

/** grouped 起连续 shell 命令折成 "Ran N commands"。 */
export function densityGroupsCommands(d: ToolCallDensity = toolCallDensity()): boolean {
  return densityGroupsEdits(d)
}

/** 编辑行默认是否折叠（一行 +N/−M）；detailed / diff focus 显示 diff。 */
export function densityCollapsesEdits(d: ToolCallDensity = toolCallDensity()): boolean {
  return toolDefaultDisplay('edit', d) === 'collapsed'
}

/** shell 行默认是否折叠成一行；detailed 显示输出，diff focus 起收成一行。 */
export function densityCollapsesCommands(d: ToolCallDensity = toolCallDensity()): boolean {
  return toolDefaultDisplay('execute', d) === 'collapsed'
}

export const settingsFor = paneService((pane) => {
  const { transport } = pane

  let settingsScope: string | undefined
  let source: SettingsSource | undefined

  function selectSettingsScope(scope?: string, next?: SettingsSource) {
    if (scope === settingsScope && next === source) return
    settingsScope = scope
    source = next
    pending = null
    cachedUi = undefined
    changeListeners.forEach(cb => cb())
  }

  let cachedUi: UiSection | undefined
  /** cachedUi 读自哪个端点（'' = 无法判定，等价于「只有单一端点」）。 */
  let cachedUiUrl = ''
  const readyCallbacks = new Set<() => void>()
  const changeListeners = new Set<() => void>()

  function settingsUrl(): string {
    return JSON.stringify([settingsScope, source && transport.apiUrl?.(source.path)])
  }

  /** hub 模式还没选中 host：host 级请求不带 ?host= 会打到 hub 根路径（404），
   *  而且多半随即被 setHost 的 abort 风暴取消——直接不发。 */
  function hostlessInHub(): boolean {
    return transport.getConnectionMode?.() === 'hub' && !transport.getHost?.()
  }

  let pending: Promise<SettingsPayload | null> | null = null
  let pendingUrl = ''

  /** 拉一次完整 settings 应答：同端点的并发调用共享这条在途请求；失败返回
   *  null（不留缓存，下次调用重试）。 */
  function loadSettings(): Promise<SettingsPayload | null> {
    const url = settingsUrl()
    if (!settingsScope || !source || hostlessInHub()) return Promise.resolve(null)
    if (pending && pendingUrl === url) return pending
    const p = source.read().then(
      (payload) => {
        if (pending === p) pending = null
        return payload
      },
      () => {
        if (pending === p) pending = null
        return null
      },
    )
    pending = p
    pendingUrl = url
    return p
  }

  function notifyUiSettings(): void {
    readyCallbacks.forEach((cb) => cb())
    readyCallbacks.clear()
    changeListeners.forEach((cb) => cb())
  }

  /** 把应答里的 `[ui]` 落进缓存；拉取失败（payload null）时保持现状并回 null。 */
  function applyUiPayload(payload: SettingsPayload | null, url: string): UiSection | null {
    if (payload === null || url !== settingsUrl()) return null
    const ui = (
      payload.ui && typeof payload.ui === 'object' && !Array.isArray(payload.ui)
        ? payload.ui
        : {}
    ) as UiSection
    cachedUi = ui
    cachedUiUrl = url
    notifyUiSettings()
    return ui
  }

  /** Fetch (once per endpoint) and cache the `[ui]` settings section. Resolves
   *  `{}` on failure; the next call retries. */
  function ensureUiSettings(): Promise<UiSection> {
    const url = settingsUrl()
    if (cachedUi !== undefined && cachedUiUrl === url) return Promise.resolve(cachedUi)
    return loadSettings().then((p) => applyUiPayload(p, url) ?? {})
  }

  /** Sync accessor — `{}` until ensureUiSettings resolves. */
  function uiSettings(): UiSection {
    return cachedUi ?? {}
  }

  /** True once a settings fetch has resolved successfully (even if empty). */
  function uiSettingsLoaded(): boolean {
    return cachedUi !== undefined
  }

  /** Run cb once the ui settings are available (immediately if already). */
  function onUiSettingsReady(cb: () => void): void {
    if (cachedUi !== undefined) {
      cb()
      return
    }
    readyCallbacks.add(cb)
  }

  /** `[ui] <key>` as a boolean with a TUI-matching default. */
  function uiBool(key: string, dflt: boolean): boolean {
    const v = uiSettings()[key]
    return typeof v === 'boolean' ? v : dflt
  }

  /** `[ui] <key>` as a non-empty string, else undefined. */
  function uiString(key: string): string | undefined {
    const v = uiSettings()[key]
    return typeof v === 'string' && v ? v : undefined
  }

  /** Replace the cached `[ui]` section (after a successful settings read or write). */
  function applyUiSettings(ui: UiSection): void {
    cachedUi = ui
    cachedUiUrl = settingsUrl()
    notifyUiSettings()
  }

  /** Subscribe to every cache update (not just the first successful fetch). */
  function onUiSettingsChange(cb: () => void): () => void {
    changeListeners.add(cb)
    return () => {
      changeListeners.delete(cb)
    }
  }

  /** `[ui.notifications]` table (host may or may not ship it). */
  function notificationsSettings(): Record<string, unknown> {
    const v = uiSettings().notifications
    return v && typeof v === 'object' && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : {}
  }

  return {
    selectSettingsScope, ensureUiSettings, uiSettings, uiSettingsLoaded, onUiSettingsReady, uiBool,
    uiString, applyUiSettings, onUiSettingsChange, notificationsSettings,
  }
})

export const {
  selectSettingsScope, ensureUiSettings, uiSettings, uiSettingsLoaded, onUiSettingsReady, uiBool,
  uiString, applyUiSettings, onUiSettingsChange, notificationsSettings,
} = settingsFor()
