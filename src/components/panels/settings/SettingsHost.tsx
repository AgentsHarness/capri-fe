import { useEffect } from 'react'
import { usePane } from '../../../hooks/usePane'
import { SettingsModal } from './SettingsModal'

export function SettingsHost({ role }: { role: 'admin' | 'user' }) {
  const { surface, useChatStore, useUiStore } = usePane()
  const openSettings = useUiStore(s => s.openOverlay)

  // F2 在首次打开前就要生效。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!surface.ownsKeys(e)) return
      if (useChatStore.getState().guestIdentity || e.key !== 'F2' || e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      const inField =
        !!target &&
        (target.tagName === 'TEXTAREA' ||
          target.tagName === 'INPUT' ||
          target.isContentEditable)
      if (inField) return
      e.preventDefault()
      openSettings({ kind: 'settings' })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [useChatStore, surface, openSettings])

  // 关闭再打开沿用已选分类和 Agent，切换运行时由上层 key 重置。
  return <SettingsModal role={role} />
}
