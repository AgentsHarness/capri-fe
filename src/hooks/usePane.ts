import { createContext, useContext } from 'react'
import { chatFor } from '../store/chat/store'
import { desktopPane, paneService } from '../store/paneScope'
import { queueFor } from '../store/promptQueue'
import { toastFor } from '../store/toast'
import { uiFor } from '../store/ui'

export const PaneContext = createContext({ paneScope: desktopPane, compactPane: false })

export const surfaceFor = paneService(() => ({
  root: null as HTMLElement | null,
  focus() {
    this.root?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    this.root?.focus({ preventScroll: true })
  },
  get active() { return !this.root || this.root.dataset.active === 'true' },
  ownsKeys(event: KeyboardEvent) {
    if (!this.root) return true
    if (!this.active || this.root.querySelector('dialog[open]')) return false
    const target = event.target
    return !(target instanceof Element) || target === document.body ||
      (this.root.contains(target) && !target.closest('[data-pane-header]'))
  },
  get portal() { return this.root ?? document.body },
  get bounds() {
    return this.root?.getBoundingClientRect() ?? new DOMRect(0, 0, window.innerWidth, window.innerHeight)
  },
  rect(element: Element) {
    const rect = element.getBoundingClientRect()
    if (!this.root) return rect
    const bounds = this.bounds
    return new DOMRect(rect.left - bounds.left, rect.top - bounds.top, rect.width, rect.height)
  },
  query<ElementType extends Element>(selector: string) {
    return (this.root ?? document).querySelector<ElementType>(selector)
  },
}))

const viewFor = paneService(paneScope => ({
  paneScope,
  surface: surfaceFor(paneScope),
  transport: paneScope.transport,
  ...chatFor(paneScope),
  ...uiFor(paneScope),
  ...toastFor(paneScope),
  ...queueFor(paneScope),
}))

export function usePane() {
  const { paneScope, compactPane } = useContext(PaneContext)
  return { ...viewFor(paneScope), compactPane }
}
