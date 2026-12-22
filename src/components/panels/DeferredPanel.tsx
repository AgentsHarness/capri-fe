import { useEffect, type ReactNode } from 'react'
import { createModuleHook } from '../../hooks/useLazyModule'
import { usePane } from '../../hooks/usePane'
import { Spinner } from '../ui/Spinner'

// 首次打开才加载。需要保留分类、草稿或光标的面板用 active 控制首次挂载，
// 其余面板可由调用方按原有条件直接卸载。
export function deferredPanel<T extends object>(load: () => Promise<T>) {
  const usePanel = createModuleHook(load)

  // 分包加载期间只遮当前屏，慢网或旧页面引用的分包已失效时也能退出。
  function PanelPending({ failed, onClose }: { failed: boolean; onClose?: () => void }) {
    const { surface } = usePane()
    useEffect(() => {
      if (!onClose) return
      const onKey = (event: KeyboardEvent) => {
        if (event.key !== 'Escape' || event.isComposing || !surface.ownsKeys(event)) return
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
      window.addEventListener('keydown', onKey, true)
      return () => window.removeEventListener('keydown', onKey, true)
    }, [surface, onClose])

    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center gn-modal-dim"
        onMouseDown={event => { if (event.target === event.currentTarget) onClose?.() }}>
        <div role="status" className="gn-modal-panel flex items-center gap-3 p-4 text-sm text-gn-fg">
          {failed ? '面板加载失败，请刷新页面重试' : <><Spinner />正在加载…</>}
          {onClose && <button type="button" onClick={onClose} className="text-gn-link">关闭</button>}
        </div>
      </div>
    )
  }

  return function DeferredPanel({ active = true, onClose, children }: {
    active?: boolean
    onClose?: () => void
    children: (module: T) => ReactNode
  }) {
    const [module] = usePanel(active)
    if (module) return children(module)
    return active && <PanelPending failed={module === null} onClose={onClose} />
  }
}
