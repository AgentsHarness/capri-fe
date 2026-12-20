import type { ReactNode } from 'react'
import { RefreshCw, X, type LucideIcon } from 'lucide-react'
import { useCodexTheme } from '../../store/theme'

const iconButton = 'inline-flex size-8 shrink-0 items-center justify-center rounded text-gn-fg2 hover:bg-gn-bg-highlight hover:text-gn-fg disabled:opacity-50'

export type ModalRefresh = {
  onClick: () => void
  loading: boolean
  disabled?: boolean
  label?: string
  title?: string
}

export function ModalHeader({
  icon: Icon, title, children, actions, refresh, onClose, closeLabel = '关闭', showCodexIcon,
}: {
  icon: LucideIcon
  title: string
  children?: ReactNode
  actions?: ReactNode
  refresh?: ModalRefresh
  onClose: () => void
  closeLabel?: string
  showCodexIcon?: boolean
}) {
  const codex = useCodexTheme()
  const refreshLabel = refresh?.label ?? '刷新'
  return (
    <header className="gn-modal-header justify-between">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="flex min-w-0 items-center gap-2 text-[14px] font-bold text-gn-fg">
          {(!codex || showCodexIcon) && <Icon size={16} aria-hidden className="shrink-0 text-gn-blue" />}
          <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
        </span>
        {children}
      </div>
      <div className="gn-modal-actions flex shrink-0 items-center gap-1">
        {actions}
        {refresh && (
          <button type="button" onClick={refresh.onClick} disabled={refresh.loading || refresh.disabled}
            aria-label={refreshLabel} title={refresh.title ?? refreshLabel} className={iconButton}>
            <RefreshCw size={15} className={refresh.loading ? 'animate-spin' : ''} aria-hidden />
          </button>
        )}
        <button type="button" onClick={() => onClose()} className={iconButton} aria-label={closeLabel} title="关闭 (Esc)">
          <X size={16} aria-hidden />
        </button>
      </div>
    </header>
  )
}
