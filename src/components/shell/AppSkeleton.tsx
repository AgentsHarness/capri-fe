import { loadSidebarWidth } from '../../lib/sidebarWidth'
import { useCodexTheme } from '../../store/theme'
import { useUiStore } from '../../store/ui'
import { COLUMN_PAD_X_CLASS, CONTENT_COLUMN_CLASS } from '../../theme/layout'

export function AppSkeleton({ animated }: { animated: boolean }) {
  const collapsed = useUiStore(s => s.sidebarCollapsed)
  const codex = useCodexTheme()

  return (
    <div
      role="status"
      aria-label="正在加载界面"
      className={`gn-app flex h-full flex-col overflow-hidden text-gn-fg/15 ${animated ? 'motion-safe:animate-pulse' : ''}`}
    >
      <div className="gn-topbar border-b border-gn-prompt-border">
        <div className="flex h-11 items-center justify-between px-4">
          <div className="h-3 w-24 rounded-full bg-current" />
          <div className="h-3 w-16 rounded-full bg-current sm:w-36" />
        </div>
      </div>
      <div className="gn-workspace flex min-h-0 flex-1">
        {!collapsed && (
          <div className="gn-history hidden shrink-0 flex-col gap-6 overflow-hidden p-5 lg:flex" style={{ width: loadSidebarWidth() }}>
            {[35, 80, 65, 90, 55, 75].map(width => (
              <div key={width} className="h-3 shrink-0 rounded-full bg-current" style={{ width: `${width}%` }} />
            ))}
          </div>
        )}
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="flex flex-1 flex-col items-center justify-center gap-5">
            <div className="h-8 w-28 rounded-lg bg-current" />
            <div className="h-5 w-48 rounded-full bg-current" />
          </div>
          <div className={`safe-pb ${CONTENT_COLUMN_CLASS} ${COLUMN_PAD_X_CLASS}`}>
            <div className="mb-3 h-3 w-40 rounded-full bg-current" />
            <div className={`gn-composer flex items-center rounded-md border border-gn-prompt-border px-3 ${codex ? 'h-24' : 'mb-8 h-11'}`}>
              <div className="h-3 w-1/3 rounded-full bg-current" />
              <div className="ml-auto size-6 rounded-full bg-current" />
            </div>
          </div>
        </main>
      </div>
    </div>
  )
}
