import { agentPresetDescription, agentPresetLabel } from '../../store/chat/modeView'
import type { useModeMenu } from './useModeMenu'

type AgentModeMenuProps = {
  pos: NonNullable<ReturnType<typeof useModeMenu>['agentMenuPos']>
  menu: ReturnType<typeof useModeMenu>
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

/** Agent 模式菜单弹出层（Build / Plan / DSH 预设 / 自定义模式）。 */
export function AgentModeMenu({ pos, menu }: AgentModeMenuProps) {
  return (
    <div
      role="dialog"
      aria-label="切换模式"
      className="pointer-events-auto fixed z-50 flex flex-col gn-modal-panel gn-mode-menu"
      style={{
        bottom: pos.bottom,
        right: pos.right,
        maxHeight: pos.maxH,
        width: pos.width,
      }}
    >
      {menu.agentError || menu.agentEmpty ? (
        <div className="flex items-center gap-2 px-3 py-2 text-xs">
          <span role="alert" className="min-w-0 flex-1 break-words text-gn-muted">{menu.agentError || '没有可用的对话模式'}</span>
          <button
            type="button"
            className="shrink-0 rounded px-2 py-1 text-gn-cyan hover:bg-gn-bg-highlight"
            onClick={menu.retryAgent}
          >
            重试
          </button>
        </div>
      ) : menu.agentNotice && (
        <div role="status" className="px-3 py-2 text-xs text-gn-muted">{menu.agentNotice}</div>
      )}
      {menu.agentPresets.length > 0 && (
        <div className="min-h-0 flex-1 overflow-y-auto touch-pan-y overscroll-contain">
          {menu.agentPresets.map((item) => {
            const active = menu.currentAgentId === item.id
            const isPlan = item.id === 'plan'
            const description = agentPresetDescription(item.id, item)
            const dotColor = item.color && HEX_COLOR.test(item.color)
              ? item.color
              : isPlan
                ? 'var(--color-gn-orange)'
                : undefined
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                disabled={menu.agentDisabled || (menu.live && !item.duringTurn)}
                onClick={() => menu.switchAgent(item)}
                className={`block w-full cursor-pointer border-b border-gn-prompt-border/30 px-3 py-2 text-left transition-colors last:border-b-0 hover:bg-gn-bg-highlight/80 disabled:cursor-default disabled:opacity-50 ${
                  active ? 'bg-gn-bg-highlight/60' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`inline-flex min-w-0 items-center gap-1.5 truncate text-[12px] ${
                      active ? 'font-semibold text-gn-fg' : 'font-medium text-gn-fg2'
                    }`}
                  >
                    {dotColor && (
                      <span
                        aria-hidden
                        className="size-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: dotColor }}
                      />
                    )}
                    <span className="truncate">{agentPresetLabel(item.id, item)}</span>
                  </span>
                  {active && (
                    <span className={`shrink-0 font-mono text-[10px] ${isPlan ? 'text-gn-orange' : 'text-gn-cyan'}`}>
                      生效中
                    </span>
                  )}
                </div>
                {description && (
                  <div className="mt-0.5 line-clamp-2 text-[11px] leading-[1.3] text-gn-muted">
                    {description}
                  </div>
                )}
                {menu.draftPlanOn && !item.supportsPlan && (
                  <div className="mt-0.5 text-[11px] text-gn-orange">选择后会关闭 Plan</div>
                )}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
