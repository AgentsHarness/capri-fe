export function showPaneDialog(dialog: HTMLDialogElement) {
  const root = dialog.closest('.gn-pane-surface')
  if (!root) {
    dialog.showModal()
    return () => dialog.close()
  }

  const siblings = Array.from(root.children).filter((element): element is HTMLElement =>
    element instanceof HTMLElement && !element.inert && !element.contains(dialog))
  const previous = document.activeElement
  const cancel = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.isComposing) return
    event.preventDefault()
    event.stopPropagation()
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
  }
  for (const sibling of siblings) sibling.inert = true
  dialog.addEventListener('keydown', cancel)
  dialog.show()
  return () => {
    dialog.removeEventListener('keydown', cancel)
    dialog.close()
    for (const sibling of siblings) sibling.inert = false
    if (previous instanceof HTMLElement && root.contains(previous) && root.matches('[data-active]')) {
      previous.focus({ preventScroll: true })
    }
  }
}
