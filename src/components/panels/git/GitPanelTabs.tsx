import type { ActiveTab } from '../../../lib/gitPanel'

const TABS: { id: ActiveTab; label: string; shortLabel: string }[] = [
  { id: 'changes', label: '变更', shortLabel: '变更' },
  { id: 'log', label: '历史', shortLabel: '历史' },
  { id: 'sync', label: '分支与同步', shortLabel: '同步' },
]

/** Git 面板分段 tab 条（桌面端嵌入顶栏，移动端占满第二行）。 */
export function GitPanelTabs({
  canManage,
  activeTab,
  setActiveTab,
  rowCount,
  syncBadge,
}: {
  canManage: boolean
  activeTab: ActiveTab
  setActiveTab: (tab: ActiveTab) => void
  rowCount: number
  syncBadge?: number
}) {
  return (
    <nav
      role="tablist"
      aria-label="Git 面板分类"
      className="order-last mt-1 flex w-full shrink-0 items-center gap-0.5 rounded-md border border-gn-prompt-border/60 bg-gn-bg-dark/60 p-0.5 sm:order-none sm:mt-0 sm:w-auto"
    >
      {TABS.map((tab) => {
        if (tab.id === 'sync' && !canManage) return null
        const on = activeTab === tab.id
        const count =
          tab.id === 'changes' && rowCount > 0
            ? rowCount
            : tab.id === 'sync' && (syncBadge ?? 0) > 0
              ? syncBadge
              : undefined
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-label={tab.label}
            aria-selected={on}
            onClick={() => setActiveTab(tab.id)}
            className={`flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1 text-[12px] transition-colors sm:flex-none sm:px-2.5 ${
              on
                ? 'bg-gn-bg-highlight font-medium text-gn-fg'
                : 'text-gn-muted hover:bg-gn-bg-highlight/50 hover:text-gn-fg'
            }`}
          >
            <span className="md:hidden">{tab.shortLabel}</span>
            <span className="hidden md:inline">{tab.label}</span>
            {count != null && (
              <span
                className={`rounded px-1.5 py-px font-mono text-[10px] leading-tight tabular-nums ${
                  tab.id === 'sync'
                    ? 'bg-gn-yellow/15 text-gn-yellow'
                    : on
                      ? 'bg-gn-bg-dark/80 text-gn-fg2'
                      : 'bg-gn-bg-highlight/80 text-gn-muted'
                }`}
              >
                {count}
              </span>
            )}
          </button>
        )
      })}
    </nav>
  )
}
