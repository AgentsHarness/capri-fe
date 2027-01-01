import { useEffect, useState } from 'react'
import { RefreshCw, X } from 'lucide-react'
import { useDocumentVisible } from '../../hooks/useDocumentVisible'
import { appBuild } from '../../lib/appBuild'

const CHECK_INTERVAL = 5 * 60_000

/** 整页共用一次探测，分屏和切换 Host 都不重复提示。 */
export function AppUpdateNotice() {
  const visible = useDocumentVisible()
  const [available, setAvailable] = useState<string>()
  const [dismissed, setDismissed] = useState<string>()

  useEffect(() => {
    const current = appBuild(document)
    if (!visible || !current) return

    let pending: AbortController | undefined
    const check = async () => {
      if (pending) return
      const controller = new AbortController()
      pending = controller
      const timeout = window.setTimeout(() => controller.abort(), 10_000)
      try {
        const response = await fetch('/', { cache: 'no-store', signal: controller.signal })
        if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) return
        const html = await response.text()
        if (controller.signal.aborted) return
        const remote = appBuild(new DOMParser().parseFromString(html, 'text/html'))
        if (remote) setAvailable(remote === current ? undefined : remote)
      } catch {
        // 离线或暂时无法获取入口时，保留上次成功探测的结果。
      } finally {
        window.clearTimeout(timeout)
        pending = undefined
      }
    }

    void check()
    const timer = window.setInterval(check, CHECK_INTERVAL)
    window.addEventListener('online', check)
    window.addEventListener('vite:preloadError', check)
    return () => {
      pending?.abort()
      window.clearInterval(timer)
      window.removeEventListener('online', check)
      window.removeEventListener('vite:preloadError', check)
    }
  }, [visible])

  if (!available || available === dismissed) return null
  return (
    <div role="status" className="fixed left-1/2 top-[calc(3.5rem+env(safe-area-inset-top))] z-[60] flex max-w-[calc(100vw-1rem)] -translate-x-1/2 items-center gap-2 rounded-full border border-gn-prompt-border bg-gn-bg-base py-1 pl-4 pr-1 text-[13px] text-gn-fg shadow-md">
      <span className="whitespace-nowrap">Capri 有新版本</span>
      <button type="button" onClick={() => window.location.reload()}
        className="flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-1.5 font-medium text-gn-link hover:bg-gn-bg-highlight">
        <RefreshCw size={14} aria-hidden />
        刷新页面
      </button>
      <button type="button" aria-label="关闭更新提示" onClick={() => setDismissed(available)}
        className="rounded-full p-2 text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg">
        <X size={15} aria-hidden />
      </button>
    </div>
  )
}
