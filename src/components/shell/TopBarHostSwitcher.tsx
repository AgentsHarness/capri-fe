import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Gauge, LogOut, Plus, Server, ShieldQuestion, X } from 'lucide-react'
import { usePane } from '../../hooks/usePane'
import { showPaneDialog } from '../../lib/paneDialog'
import { deferredPanel } from '../panels/DeferredPanel'
import { HostSessions } from './HostSessions'
import {
  hostSignal,
  hostTime,
  hostSignalLabel,
  hostState,
  hostStateLabel,
  otherHostsSignal,
  type HostSignal,
  type HostState,
} from '../../lib/hostState'
import { pickLayerError } from '../../lib/layerErr'
import type { HostInfo } from '../../api/types'

const HostPerformancePanelDeferred = deferredPanel(() => import('../panels/host/HostPerformancePanel'))
const HostActionsDeferred = deferredPanel(() => import('../panels/host/HostActions'))

/**
 * Hub 模式下列表行的通路标记（transport.activeRouteFor 的三态文案）：
 * - 直连 —— 本机近路可用，API/SSE 不绕 hub；
 * - 待验证 —— 探到了本机候选，但还差这台自己的钥匙，此刻仍走中继；
 * - 中继 —— 只有 hub 一条路（同机之外的一切机器，或用户显式选了中继）。
 * 没有近路候选（不能直连本机）的行不显示通道——只有中继一条路可走，
 * 标了也是噪声；对应 host 的操作菜单里「通路」区块也一并隐去。
 */
const HOST_ROUTE = {
  direct: { label: '直连', color: 'text-gn-green' },
  pending: { label: '待验证', color: 'text-gn-yellow' },
  relay: { label: '中继', color: 'text-gn-gutter' },
}

/** 菜单打开位置边缘夹取：菜单宽 208px（w-52）、高 ~200px，贴着视口边缘。 */
function clampMenuPos(bounds: DOMRect, x: number, y: number): { x: number; y: number } {
  return {
    x: Math.max(4, Math.min(x - bounds.left, bounds.width - 212)),
    y: Math.max(4, Math.min(y - bounds.top, bounds.height - 136)),
  }
}

/** Host 列表行的实时状态点配色（离线/旧 hub 无状态字段 → 沿用绿/灰）。 */
function hostDotClass(h: HostInfo): string {
  switch (hostState(h)) {
    case 'thinking':
      return 'bg-gn-blue animate-pulse'
    case 'pending':
      return 'bg-gn-orange'
    case 'booting':
      return 'bg-gn-yellow'
    case 'idle':
      return 'bg-gn-green'
    default:
      return h.online ? 'bg-gn-green' : 'bg-gn-muted'
  }
}

const HOST_STATE_TEXT_CLASS: Record<HostState, string> = {
  thinking: 'text-gn-cyan',
  pending: 'text-gn-orange',
  booting: 'text-gn-yellow',
  idle: 'text-gn-green1',
}

/** 顶栏 host 名称前的两个点：左 = 其他 Host 聚合，右 = 当前 Host。 */
const HOST_SIGNAL_DOT_CLASS: Record<HostSignal, string> = {
  error: 'bg-gn-red',
  warning: 'bg-gn-warning',
  pending: 'bg-gn-orange',
  busy: 'bg-gn-blue animate-pulse',
  idle: 'bg-gn-green',
  offline: 'bg-gn-muted',
}

export function TopBarHostSwitcher({
  desktop,
  onEnterGuest,
  onLogout,
}: {
  desktop: boolean
  onEnterGuest?: () => void
  onLogout?: () => void
}) {
  const { surface, transport, useChatStore } = usePane()
  const hostName = useChatStore((s) => s.hostName)
  const hostId = useChatStore((s) => s.hostId)
  const hosts = useChatStore((s) => s.hosts)
  const mode = useChatStore((s) => s.mode)
  const selectedHostId = useChatStore((s) => s.selectedHostId)
  const switchHost = useChatStore((s) => s.switchHost)
  const setHostRoute = useChatStore((s) => s.setHostRoute)
  const conn = useChatStore((s) => s.conn)
  const layerErrors = useChatStore((s) => s.layerErrors)
  const guest = useChatStore((s) => !!s.guestIdentity)
  const actionable = (host: HostInfo) => !guest && host.online && !host.upgradeRequired ? host.pendingCount ?? 0 : 0
  const waiting = hosts.reduce((sum, host) => sum + actionable(host), 0)

  const [openHosts, setOpenHosts] = useState(false)
  const [performanceOpen, setPerformanceOpen] = useState(false)
  const [menuHost, setMenuHost] = useState<{ host: HostInfo; pos: { x: number; y: number }; portal: HTMLElement } | null>(null)
  // 添加 Host（配对码）模态框。
  const [addHostOpen, setAddHostOpen] = useState(false)
  // 修改名称 / 删除 / 重启确认的目标 host。
  const [renameTarget, setRenameTarget] = useState<HostInfo | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<HostInfo | null>(null)
  const [restartTarget, setRestartTarget] = useState<HostInfo | null>(null)

  // 面板覆盖整页，内部菜单也必须挂到原生 dialog 内；按钮右键仍用所在窗格。
  const openActions = (host: HostInfo, target: HTMLElement, x: number, y: number) => {
    const dialog = target.closest('dialog')
    const bounds = dialog ? new DOMRect(0, 0, window.innerWidth, window.innerHeight) : surface.bounds
    setMenuHost({ host, pos: clampMenuPos(bounds, x, y), portal: dialog ?? surface.portal })
  }
  const closePicker = () => {
    setMenuHost(null)
    setOpenHosts(false)
  }

  const currentHost =
    hosts.find((h) => h.hostId === selectedHostId) ??
    (hosts.length ? hosts[0] : null)
  const layerErr = pickLayerError(layerErrors)
  // 名称前的两个状态点：左点汇总其他 Host（正忙优先 > 在线 > 离线），
  // 右点只看当前 Host。分层错误/警告覆盖在右点上，优先级高于正忙；
  // 注册表还没有当前 Host 时按连接状态兜底。
  const otherHosts = hosts.filter((h) => h.hostId !== currentHost?.hostId)
  const othersSignal = otherHostsSignal(hosts, currentHost?.hostId)
  const currentSignal: HostSignal =
    layerErr?.err.level === 'error' || conn === 'error'
      ? 'error'
      : layerErr
        ? 'warning'
        : currentHost
          ? hostSignal(currentHost)
          : conn === 'busy'
            ? 'busy'
            : conn === 'ready'
              ? 'idle'
              : 'offline'
  // 只有一台 Host 时左点没有意义：只画当前 Host 一个点。
  const hostSignalsTitle =
    otherHosts.length > 0
      ? `其他 Host：${hostSignalLabel(othersSignal)} · 当前 Host：${hostSignalLabel(currentSignal)}`
      : `当前 Host：${hostSignalLabel(currentSignal)}`

  // Host label reflects connection health: abnormal → "connecting" / "error".
  // 分层错误（hub/host 层）不改写这里的文案：host 名字保持原样，错误/警告
  // 由名称前的状态点与右侧 LayerErrNotice 指示——错误既不挤掉 host 名字，
  // 也不另占一整条。
  const hostLabel = layerErr
    ? hostName || 'Local Host'
    : conn === 'connecting'
      ? 'connecting'
      : conn === 'error' || conn === 'offline'
        ? 'error'
        : hostName || 'Local Host'
  const hostLabelColor = layerErr
    ? ''
    : conn === 'connecting'
      ? 'text-gn-muted'
      : conn === 'error' || conn === 'offline'
        ? 'text-gn-red'
        : ''

  return (
        <div className="gn-host relative min-w-0 shrink">
          {mode === 'local' ? (
            // 本地模式：锁定本机 —— 静态 Localhost 标签，不可点击、无下拉。
            <div
              className="flex min-h-8 max-w-[40cqw] items-center gap-1.5 truncate rounded px-2 py-0.5 sm:max-w-xs"
              title="本地模式（仅本机 capri-host，无 host 切换）"
            >
              <span className="min-w-0 truncate text-gn-fg">Localhost</span>
            </div>
          ) : (
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={openHosts}
              onClick={() => setOpenHosts(true)}
              onContextMenu={(e) => {
                // 网页端：右键当前 host 直接弹操作菜单（修改 / 删除）。
                e.preventDefault()
                if (currentHost) {
                  openActions(currentHost, e.currentTarget, e.clientX, e.clientY)
                } else {
                  setOpenHosts(true)
                }
              }}
              className={`flex min-h-8 max-w-[40cqw] cursor-pointer items-center gap-1.5 truncate rounded px-2 py-0.5 hover:bg-gn-bg-highlight sm:max-w-xs ${hostLabelColor || 'text-gn-fg'}`}
              title={
                conn === 'connecting' || conn === 'error' || conn === 'offline'
                  ? `连接状态: ${conn}${hostName ? ` · ${hostName}` : ''} · ${hostSignalsTitle}`
                  : `${hostName || 'Local Host'}（右键可管理 Host） · ${hostSignalsTitle}`
              }
            >
              <span className="mr-0.5 flex shrink-0 items-center gap-1" aria-hidden>
                {otherHosts.length > 0 && (
                  <span
                    data-host-dot="others"
                    className={`h-1.5 w-1.5 rounded-full ${HOST_SIGNAL_DOT_CLASS[othersSignal]}`}
                  />
                )}
                <span
                  data-host-dot="current"
                  className={`h-1.5 w-1.5 rounded-full ${HOST_SIGNAL_DOT_CLASS[currentSignal]}`}
                />
              </span>
              <span className="min-w-0 truncate">{hostLabel}</span>
              {waiting > 0 && (
                <span className="shrink-0 rounded bg-gn-orange/15 px-1.5 text-[11px] font-semibold text-gn-orange"
                  aria-label={`${waiting} 项待处理`}>{waiting}</span>
              )}
            </button>
          )}
          {openHosts && createPortal(
            <dialog
              ref={showPaneDialog}
              aria-label="切换 Host"
              className="gn-host-dialog m-auto max-h-none max-w-none overflow-visible bg-transparent"
              onCancel={closePicker}
              onClick={event => {
                if (event.target === event.currentTarget) closePicker()
              }}
            >
              <div
                className={`gn-menu gn-modal-panel max-h-[85cqh] overscroll-contain touch-pan-y ${desktop ? 'flex max-w-[calc(100cqw-2rem)] flex-col' : 'max-w-[90cqw] overflow-y-auto!'}`}
                style={{ width: desktop ? Math.max(384, hosts.length * 344) : 384 }}
              >
                <div className="gn-host-header sticky top-0 z-10 flex shrink-0 items-center gap-3 border-b border-gn-prompt-border bg-inherit py-1 pl-3 pr-1 text-[12px] text-gn-muted">
                  <Server size={16} className="hidden text-gn-blue" aria-hidden />
                  <span className="mr-auto"><strong className="font-semibold text-gn-fg">Host</strong> · {hosts.filter(host => host.online).length}/{hosts.length} 在线</span>
                  {waiting > 0 && <span className="text-gn-orange">{waiting} 项等我处理</span>}
                  <button type="button" aria-label="关闭" title="关闭 (Esc)" onClick={closePicker}
                    className="grid size-8 shrink-0 place-items-center rounded hover:bg-gn-bg-highlight hover:text-gn-fg">
                    <X size={16} aria-hidden />
                  </button>
                </div>
                <div className={desktop ? 'gn-host-grid' : 'divide-y divide-gn-prompt-border/50'}>
                  {(hosts.length
                    ? [...hosts].sort((left, right) => actionable(right) - actionable(left) || Number(right.online) - Number(left.online) || Number(right.busy) - Number(left.busy))
                    : [{ hostId: hostId || 'local', hostName: hostName || 'Local Host', online: true }]
                  ).map((h) => {
                    const current = h.hostId === selectedHostId
                    // 空列表时的合成行只是渲染占位，没有实时数据；别把它标成「空闲」。
                    const state = hosts.length ? hostState(h) : undefined
                    const stateLabel = hostStateLabel(state)
                    // 每次渲染读 transport：discoverLocalHost / refreshHosts 后
                    // hosts 更新会带动重绘，通路标记随之刷新。近路是按 hostId 逐台
                    // 验证的（同机可能有多台 host，也可能一台都没有）。
                    const localRoute = transport.getLocalRoute(h.hostId)
                    // 不能直连本机的（无近路候选）不显示通道：行内标记与悬停
                    // 提示都省掉——反正只有 Hub 中继一条路，标了也是噪声。
                    const hasCandidate = transport.hasLocalCandidate(h.hostId)
                    const routeState = transport.activeRouteFor(h.hostId)
                    const route = HOST_ROUTE[routeState]
                    const routeLabel = hasCandidate && (
                      <span className={`shrink-0 text-[10px] ${route.color}`}>{route.label}</span>
                    )
                    const routeHint =
                      routeState === 'direct'
                        ? `API/SSE 直连 ${localRoute?.base || '本机'}`
                        : routeState === 'pending'
                          ? '已探到本机这台，等它的钥匙（现在走 Hub 中继）'
                          : '经 Hub 中继'
                    return (
                      <div key={h.hostId} className={desktop ? 'min-w-0 pb-1' : 'min-w-0'}>
                        <div
                          className="relative"
                          onContextMenu={(e) => {
                            // 网页端：右键任意 host 行弹操作菜单。
                            e.preventDefault()
                            openActions(h, e.currentTarget, e.clientX, e.clientY)
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              closePicker()
                              void switchHost(h.hostId)
                            }}
                            aria-current={current || undefined}
                            className={`flex w-full items-center gap-2 pl-3 ${desktop ? 'py-2' : 'py-2.5'} text-left text-[12px] hover:bg-gn-bg-highlight ${current ? 'pr-16 bg-gn-bg-highlight' : 'pr-9'}`}
                            title={
                              h.online
                                ? stateLabel
                                  ? `切换到 ${h.hostName}（${stateLabel}${hasCandidate ? ` · ${routeHint}` : ''}，右键可管理）`
                                  : hasCandidate
                                    ? `切换到 ${h.hostName}（${routeHint}，右键可管理）`
                                    : `切换到 ${h.hostName}（右键可管理）`
                                : `${h.hostName}（离线${hasCandidate ? ` · ${routeHint}` : ''}）`
                            }
                          >
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${hostDotClass(h)}`}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 text-gn-fg">
                                <span className="truncate lg:text-sm lg:font-semibold">{h.hostName}</span>
                                {current && <span className="shrink-0 text-[10px] text-gn-cyan">当前</span>}
                                {!desktop && routeLabel}
                              </div>
                              <div className="flex items-center gap-1.5 font-mono text-[10px] text-gn-muted">
                                <span className="truncate" title={h.hostId}>{h.hostId}</span>
                                {!h.online && <span className="truncate">离线 · 最后确认 {hostTime(Date.parse(h.lastSeen ?? ''))}</span>}
                                {state && <span className={`shrink-0 ${HOST_STATE_TEXT_CLASS[state]}`}>{stateLabel}</span>}
                                {desktop && routeLabel}
                              </div>
                            </div>
                          </button>
                          {current && (
                            <button
                              type="button"
                              aria-label={`${h.hostName} 性能面板`}
                              title="性能面板"
                              aria-haspopup="dialog"
                              onClick={() => {
                                closePicker()
                                setPerformanceOpen(true)
                              }}
                              className="absolute right-8 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-gn-muted hover:text-gn-fg focus-visible:outline-2 focus-visible:outline-gn-muted"
                            >
                              <Gauge size={15} aria-hidden />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              const r = e.currentTarget.getBoundingClientRect()
                              openActions(h, e.currentTarget, r.right - 208, r.bottom + 2)
                            }}
                            aria-label={`${h.hostName} 操作`}
                            title="修改 / 删除"
                            className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded text-gn-gutter hover:bg-gn-bg-highlight hover:text-gn-fg"
                          >
                            <svg
                              width="13"
                              height="13"
                              viewBox="0 0 16 16"
                              fill="currentColor"
                              aria-hidden
                            >
                              <circle cx="3.2" cy="8" r="1.4" />
                              <circle cx="8" cy="8" r="1.4" />
                              <circle cx="12.8" cy="8" r="1.4" />
                            </svg>
                          </button>
                        </div>
                        {hosts.length > 0 && h.online && !h.upgradeRequired && <HostSessions host={h} close={closePicker} />}
                      </div>
                    )
                  })}
                </div>
                <div className={desktop ? 'gn-host-footer' : 'border-t border-gn-prompt-border'}>
                  <button
                    type="button"
                    onClick={() => {
                      closePicker()
                      setAddHostOpen(true)
                    }}
                    className="flex w-full min-h-9 items-center gap-2 px-3 py-2 text-left text-[12px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
                    title="获取新配对码，在另一台机器上接入 hub"
                  >
                    <Plus size={13} strokeWidth={2} aria-hidden />
                    添加 Host
                  </button>
                  {/* 切换到访客模式：只读分享视图。纯 local 没有 hub 承载
                      白名单，不给入口；管理员未登录时也没有可切的身份。 */}
                  {onEnterGuest && transport.getAccessToken() && (
                    <button
                      type="button"
                      onClick={() => {
                        closePicker()
                        onEnterGuest()
                      }}
                      className="flex w-full min-h-9 items-center gap-2 px-3 py-2 text-left text-[12px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
                      title="切换到访客模式（只读分享视图；本地没有存过访客令牌时会要求输入）"
                    >
                      <ShieldQuestion size={13} strokeWidth={2} aria-hidden />
                      切换到访客模式
                    </button>
                  )}
                  {onLogout && transport.getAccessToken() && (
                    <button
                      type="button"
                      onClick={() => {
                        closePicker()
                        onLogout()
                      }}
                      className="flex w-full min-h-9 items-center gap-2 px-3 py-2 text-left text-[12px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
                      title="退出登录（清掉本机保存的 Hub 密钥；各台 Host 的近路钥匙保留）"
                    >
                      <LogOut size={13} strokeWidth={2} aria-hidden />
                      退出登录
                    </button>
                  )}
                </div>
              </div>
            </dialog>,
            document.body,
          )}
          {/* 单个 host 的操作菜单：右键（网页）/ ⋮ 图标（移动端）打开。 */}
          {menuHost && createPortal(
            <HostActionsDeferred onClose={() => setMenuHost(null)}>
              {({ HostActionsMenu }) => (
                <HostActionsMenu
                  host={menuHost.host}
                  pos={menuHost.pos}
                  onClose={() => setMenuHost(null)}
                  onRename={(h) => {
                    closePicker()
                    setRenameTarget(h)
                  }}
                  onDelete={(h) => {
                    closePicker()
                    setDeleteTarget(h)
                  }}
                  onRestart={(h) => {
                    closePicker()
                    setRestartTarget(h)
                  }}
                  routeState={transport.activeRouteFor(menuHost.host.hostId)}
                  onRoute={(h, choice) => {
                    closePicker()
                    void setHostRoute(h.hostId, choice)
                  }}
                  // 重启作用于当前选中 host 的 agent（transport 按选中
                  // host 路由）；非当前 host 行不显示重启项，避免误解。
                  canRestart={menuHost.host.hostId === selectedHostId}
                />
              )}
            </HostActionsDeferred>,
            menuHost.portal,
          )}
          {performanceOpen && mode === 'hub' && currentHost && currentHost.hostId === selectedHostId && (
            <HostPerformancePanelDeferred onClose={() => setPerformanceOpen(false)}>
              {({ HostPerformancePanel }) => (
                <HostPerformancePanel
                  key={currentHost.hostId}
                  host={currentHost}
                  onClose={() => setPerformanceOpen(false)}
                />
              )}
            </HostPerformancePanelDeferred>
          )}
          {renameTarget && (
            <HostActionsDeferred onClose={() => setRenameTarget(null)}>
              {({ RenameHostModal }) => (
                <RenameHostModal host={renameTarget} onClose={() => setRenameTarget(null)} />
              )}
            </HostActionsDeferred>
          )}
          {deleteTarget && (
            <HostActionsDeferred onClose={() => setDeleteTarget(null)}>
              {({ DeleteHostModal }) => (
                <DeleteHostModal host={deleteTarget} onClose={() => setDeleteTarget(null)} />
              )}
            </HostActionsDeferred>
          )}
          {restartTarget && (
            <HostActionsDeferred onClose={() => setRestartTarget(null)}>
              {({ RestartAgentModal }) => (
                <RestartAgentModal host={restartTarget} onClose={() => setRestartTarget(null)} />
              )}
            </HostActionsDeferred>
          )}
          {addHostOpen && (
            <HostActionsDeferred onClose={() => setAddHostOpen(false)}>
              {({ AddHostModal }) => (
                <AddHostModal onClose={() => setAddHostOpen(false)} />
              )}
            </HostActionsDeferred>
          )}
        </div>
  )
}
