import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { LucideIcon } from 'lucide-react'
import { ModalHeader, type ModalRefresh } from '../../ui/ModalHeader'
import { usePane } from '../../../hooks/usePane'

/** 通用模态外壳（TUI 平面边框，与 sidebar / 滚动区同款；portaled 到 body）。 */
export function ModalShell({
  icon,
  refresh,
  title,
  onClose,
  children,
}: {
  icon: LucideIcon
  refresh?: ModalRefresh
  title: string
  onClose: () => void
  children: ReactNode
}) {
  const { surface } = usePane()
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start justify-center gn-modal-dim p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="mt-8 w-full max-w-[480px] gn-modal-panel">
        <ModalHeader icon={icon} title={title} refresh={refresh} onClose={onClose} />
        {children}
      </div>
    </div>,
    surface.portal,
  )
}
