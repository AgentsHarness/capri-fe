import type { ShareTarget } from '../lib/shareGuestTarget'
import { paneService } from './paneScope'
import { create } from 'zustand'
import type { ExtensionsTab } from './chat/typesPublic'

/**
 * Everything that is purely view visibility, kept apart from ChatState so
 * chat/session state never re-renders because a modal opened. Business
 * entry points that need a request or a guard (openMemory / openRewind /
 * openExtensions / openContentSearch) stay on the chat store and only set
 * this overlay.
 *
 * All modal-like surfaces share one `overlay` slot: opening any of them
 * replaces the previous one (the session-info / context / session-usage
 * family was already mutually exclusive; the single slot makes that the
 * rule for every modal/panel).
 */
export type Overlay =
  | { kind: 'session-action'; action: 'delete' | 'rename'; scope: string; title: string }
  | { kind: 'archive'; hostId: string }
  | { kind: 'session-info'; memory?: boolean }
  | { kind: 'schedule'; scope: string; seconds: number; prompt: string }
  | { kind: 'context' }
  | { kind: 'session-usage' }
  | { kind: 'plan-viewer' }
  | { kind: 'rewind'; scope: string }
  | { kind: 'branches'; scope: string; tab: 'tree' | 'list'; sessionId: string }
  | { kind: 'memory' }
  | { kind: 'diff-review' }
  | { kind: 'extensions'; tab: ExtensionsTab }
  | { kind: 'settings' }
  | { kind: 'magpie' }
  | { kind: 'content-search'; prefill: string }
  | { kind: 'goal-panel' }
  | { kind: 'dsh-team' }
  | { kind: 'workflow-panel' }

export type OverlayKind = Overlay['kind']

type UiState = {
  shareTarget?: ShareTarget
  setShareTarget: (target?: ShareTarget) => void
  /** Mutually exclusive modal/detail-panel slot; null = none open. */
  overlay: Overlay | null
  /** usage-info tab 之间切换时置真：同一窗口换内容，不重播弹窗入场动画。 */
  overlayQuiet: boolean
  /** Sticky running-tasks bar under the top bar. */
  tasksBarOpen: boolean
  /** Composer inline queue strip expanded. */
  queuePanelOpen: boolean
  /** Cancel-turn panel (TUI CancelTurnPanel). */
  cancelPanelOpen: boolean
  /** Desktop (lg+) session sidebar collapsed. */
  sidebarCollapsed: boolean
  /** `/timestamps` — prompt timestamps in the scrollback. */
  showTimestamps: boolean

  openOverlay: (overlay: Overlay) => void
  /** 同族 tab 切换：换 overlay 但不重播弹窗入场动画。 */
  switchOverlay: (overlay: Overlay) => void
  /** Close the overlay; with `kind`, only when that kind is the open one. */
  closeOverlay: (kind?: OverlayKind) => void
  toggleOverlay: (overlay: Overlay) => void
  setSidebarCollapsed: (collapsed: boolean) => void
  toggleSidebar: () => void
  setTasksBarOpen: (open: boolean) => void
  setQueuePanelOpen: (open: boolean | ((v: boolean) => boolean)) => void
  setCancelPanelOpen: (open: boolean) => void
  toggleTimestamps: () => void
}

export const uiFor = paneService(() => {
  const useUiStore = create<UiState>((set, get) => ({
    setShareTarget: shareTarget => set({ shareTarget }),
    overlay: null,
    overlayQuiet: false,
    tasksBarOpen: false,
    queuePanelOpen: true,
    cancelPanelOpen: false,
    sidebarCollapsed: false,
    showTimestamps: true,

    openOverlay: (overlay) => set({ overlay, overlayQuiet: false }),
    switchOverlay: (overlay) => set({ overlay, overlayQuiet: true }),
    closeOverlay: (kind) =>
      set((s) => (kind == null || s.overlay?.kind === kind ? { overlay: null, overlayQuiet: false } : s)),
    toggleOverlay: (overlay) =>
      set((s) => ({
        overlay: s.overlay?.kind === overlay.kind ? null : overlay,
        overlayQuiet: false,
      })),
    setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
    toggleSidebar: () => set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
    setTasksBarOpen: (tasksBarOpen) => set({ tasksBarOpen }),
    setQueuePanelOpen: (open) =>
      set({
        queuePanelOpen:
          typeof open === 'function' ? open(get().queuePanelOpen) : open,
      }),
    setCancelPanelOpen: (cancelPanelOpen) => set({ cancelPanelOpen }),
    toggleTimestamps: () => set((s) => ({ showTimestamps: !s.showTimestamps })),
  }))

  return { useUiStore }
})

export const { useUiStore } = uiFor()
