import { showPaneDialog } from '../../lib/paneDialog'
import { usePane } from '../../hooks/usePane'
import { useId, useState, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { canShowCodexDialog } from '../../store/theme'

type Confirmation = {
  action: string
  message: string
  onConfirm: () => void
  disabled?: boolean
}

/** Keep keyboard focus inside the dialog and restore it to the trigger on close. */
export function ConfirmDialog({
  action,
  message,
  onConfirm,
  onCancel,
  disabled,
  destructive = true,
  children,
}: Confirmation & {
  onCancel: () => void
  destructive?: boolean
  children?: ReactNode
}) {
  const { surface } = usePane()
  const description = useId()
  return createPortal(
    <dialog
      ref={showPaneDialog}
      className="gn-modal-panel gn-confirm m-auto w-full max-w-sm"
      aria-label={action}
      aria-describedby={description}
      onCancel={onCancel}
    >
      <header className="gn-modal-header"><strong>{action}</strong></header>
      <div className="break-words px-5 py-4 text-gn-fg2">
        <p id={description}>{message}</p>
        {children}
      </div>
      <footer className="gn-modal-footer flex justify-end gap-2">
        <button type="button" className="rounded px-3 hover:bg-gn-bg-hover" onClick={onCancel}>
          取消
        </button>
        <button
          type="button"
          className={destructive
            ? 'gn-danger rounded-full bg-gn-red px-4 font-medium text-gn-bg-base disabled:opacity-40'
            : 'gn-primary rounded-full bg-gn-fg px-4 text-gn-bg-base disabled:opacity-40'}
          disabled={disabled}
          onClick={onConfirm}
        >
          {action}
        </button>
      </footer>
    </dialog>,
    surface.portal,
  )
}

export function ConfirmButton({
  action,
  message,
  onConfirm,
  ...button
}: Confirmation & Omit<ComponentPropsWithoutRef<'button'>, 'onClick'>) {
  const [open, setOpen] = useState(false)

  function requestConfirmation() {
    if (canShowCodexDialog()) {
      setOpen(true)
    } else if (window.confirm(message)) {
      onConfirm()
    }
  }

  return (
    <>
      <button {...button} onClick={requestConfirmation} />
      {open && (
        <ConfirmDialog
          action={action}
          message={message}
          disabled={button.disabled}
          onCancel={() => setOpen(false)}
          onConfirm={() => {
            setOpen(false)
            onConfirm()
          }}
        />
      )}
    </>
  )
}
