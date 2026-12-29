import { useCodexTheme } from '../../../store/theme'
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  GitBranch as GitBranchIcon,
  RefreshCw,
  X,
} from 'lucide-react'
import type { GitLogEntry, GitStatusData } from '../../../api/types'
import type { ActiveTab } from '../../../lib/gitPanel'
import { Spinner } from '../../ui/Spinner'
import { GitPanelTabs } from './GitPanelTabs'

type GitPanelHeaderProps = {
  canBrowseRefs: boolean
  canQueryRange: boolean
  canSync: boolean
  readOnly: boolean
  onClose: () => void
  notRepo: boolean
  branch?: string | null
  status?: GitStatusData
  headCommit?: GitLogEntry
  copiedHeadHash: boolean
  setCopiedHeadHash: (copied: boolean) => void
  activeTab: ActiveTab
  rowCount: number
  busyOp?: string
  loading: boolean
  busy: boolean
  setActiveTab: (tab: ActiveTab) => void
  refresh: () => Promise<void>
  onQuickPush?: () => void
  onSelectUnpushedCommit?: (hash: string) => void
  showUnpushed: boolean
  toggleUnpushed: () => void
  unpushed?: {
    loading: boolean
    commits?: GitLogEntry[]
    error?: string
  }
}

/** Git 面板统一顶栏：标题、分支与同步状态、内置导航 Tab、HEAD 哈希复制、刷新/关闭与未推送提交展开条。 */
export function GitPanelHeader({
  canBrowseRefs,
  canQueryRange,
  canSync,
  readOnly,
  onClose,
  notRepo,
  branch,
  status,
  headCommit,
  copiedHeadHash,
  setCopiedHeadHash,
  activeTab,
  rowCount,
  busyOp,
  loading,
  busy,
  setActiveTab,
  refresh,
  onQuickPush,
  onSelectUnpushedCommit,
  showUnpushed,
  toggleUnpushed,
  unpushed,
}: GitPanelHeaderProps) {
  const codex = useCodexTheme()
  const ahead = status?.ahead ?? 0
  const behind = status?.behind ?? 0
  const syncBadge = ahead + behind
  const headHash = status?.commit ?? headCommit?.hash
  const displayBranch = branch === '(detached)' ? 'detached' : branch

  return (
    <>
      <header
        className={
          codex
            ? 'flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-gn-prompt-border bg-gn-bg-base px-3 py-2 sm:flex-nowrap sm:px-4'
            : 'gn-modal-header flex-wrap sm:flex-nowrap'
        }
      >
        {/* 左侧：身份 + 分支 + 领先/落后 + HEAD 哈希 */}
        <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
          {!codex && <GitBranchIcon size={15} className="shrink-0 text-gn-blue" aria-hidden />}
          <span className="shrink-0 text-[14px] font-bold text-gn-fg">Git</span>

          {readOnly && (
            <span className="shrink-0 rounded bg-gn-bg-highlight px-1.5 py-0.5 text-[10px] font-medium text-gn-muted">
              只读
            </span>
          )}

          {!canBrowseRefs && !notRepo && branch && (
            <span
              className="inline-flex min-w-0 max-w-[160px] items-center gap-1 rounded-md border border-gn-prompt-border/60 bg-gn-bg-dark/60 px-2 py-0.5 font-mono text-[11.5px] text-gn-cyan"
              title={branch}
            >
              <GitBranchIcon size={11} className="shrink-0 opacity-80" aria-hidden />
              <span className="truncate">{displayBranch}</span>
            </span>
          )}

          {canBrowseRefs && !notRepo && branch ? (
            <div className="flex min-w-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setActiveTab('sync')}
                aria-label="查看分支与同步"
                title={branch}
                className={`inline-flex min-w-0 max-w-[36cqw] items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11.5px] transition-colors sm:max-w-[190px] ${
                  activeTab === 'sync'
                    ? 'border-gn-cyan/50 bg-gn-cyan/10 text-gn-cyan'
                    : 'border-gn-prompt-border/70 bg-gn-bg-dark/60 text-gn-cyan hover:bg-gn-bg-highlight'
                }`}
              >
                <GitBranchIcon size={11} className="shrink-0 opacity-80" aria-hidden />
                <span className="truncate">{displayBranch}</span>
              </button>

              {ahead > 0 && (
                <button
                  type="button"
                  onClick={toggleUnpushed}
                  disabled={!canQueryRange}
                  aria-expanded={showUnpushed}
                  aria-label={`查看 ${ahead} 个未推送的提交`}
                  className={`inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md px-1.5 font-mono text-[11px] font-semibold tabular-nums transition-colors ${
                    showUnpushed
                      ? 'bg-gn-yellow/25 text-gn-yellow'
                      : 'bg-gn-yellow/15 text-gn-yellow hover:bg-gn-yellow/25'
                  }`}
                  title={canQueryRange ? '未推送提交 — 点击查看' : '领先本地跟踪分支的提交'}
                >
                  <ArrowUp size={10} className="shrink-0" aria-hidden />
                  {ahead}
                  {showUnpushed ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
                </button>
              )}

              {behind > 0 && (
                <span
                  className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md bg-gn-bg-highlight px-1.5 font-mono text-[11px] font-semibold tabular-nums text-gn-muted"
                  title="落后本地跟踪分支的提交"
                >
                  <ArrowDown size={10} className="shrink-0" aria-hidden />
                  {behind}
                </span>
              )}
            </div>
          ) : null}

          {!notRepo && headHash ? (
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(headHash)
                setCopiedHeadHash(true)
                setTimeout(() => setCopiedHeadHash(false), 1500)
              }}
              className="hidden h-6 shrink-0 items-center gap-1 rounded-md px-1.5 font-mono text-[11px] text-gn-muted transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg xl:inline-flex"
              title={
                headCommit
                  ? `${headCommit.shortHash} ${headCommit.message} — 点击复制完整哈希`
                  : '复制 HEAD 完整哈希'
              }
              aria-label="复制 HEAD 完整哈希"
            >
              {copiedHeadHash ? (
                <Check size={11} className="shrink-0 text-gn-green" />
              ) : (
                <Copy size={10} className="shrink-0 opacity-60" />
              )}
              <span>{headHash.slice(0, 7)}</span>
            </button>
          ) : null}
        </div>

        {/* 中段：集成 Tab 导航（移动端占第二行，桌面端单行内联） */}
        {!notRepo && (
          <div className="order-last basis-full sm:order-none sm:ml-auto sm:basis-auto">
            <GitPanelTabs
              canManage={canBrowseRefs}
              activeTab={activeTab}
              setActiveTab={setActiveTab}
              rowCount={rowCount}
              syncBadge={syncBadge}
            />
          </div>
        )}

        {/* 右侧操作：进行中提示 + 刷新 + 关闭 */}
        <div className={`gn-modal-actions flex shrink-0 items-center gap-1 ${notRepo ? 'ml-auto' : 'ml-auto sm:ml-2'}`}>
          {busyOp ? (
            <span className="hidden max-w-[140px] truncate rounded bg-gn-yellow/10 px-1.5 py-0.5 font-mono text-[10.5px] text-gn-yellow lg:inline">
              {busyOp}…
            </span>
          ) : null}

          {!notRepo && (
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={loading}
              aria-label="刷新"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-gn-muted transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg disabled:opacity-40"
              title="重新拉取 git 状态"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-gn-muted transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg"
            aria-label="关闭"
            title="关闭 (Esc)"
          >
            <X size={15} aria-hidden />
          </button>
        </div>
      </header>

      {/* 未推送提交内嵌抽屉（↑N 徽章展开） */}
      {!notRepo && showUnpushed && (
        <div className="shrink-0 border-b border-gn-prompt-border bg-gn-bg-base/80 px-3 py-2 sm:px-4">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 text-[11px] font-semibold text-gn-yellow">
                未推送提交
              </span>
              {status?.upstream && (
                <span className="min-w-0 truncate font-mono text-[10.5px] text-gn-muted" title={status.upstream}>
                  → {status.upstream}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {canSync && onQuickPush && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onQuickPush}
                  className="inline-flex items-center gap-1 rounded-md border border-gn-green/40 bg-gn-green/15 px-2 py-0.5 text-[11px] font-medium text-gn-green transition-colors hover:bg-gn-green/25 disabled:opacity-40"
                >
                  {busyOp === 'push' ? <Spinner size={10} /> : <ArrowUp size={10} />}
                  立即推送
                </button>
              )}
              <button
                type="button"
                onClick={toggleUnpushed}
                aria-label="收起未推送提交"
                className="rounded-md p-0.5 text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
              >
                <X size={13} />
              </button>
            </div>
          </div>

          <div className="gn-no-scrollbar mt-1.5 max-h-40 space-y-0.5 overflow-y-auto">
            {unpushed?.loading ? (
              <div className="py-1 text-[11px] text-gn-muted">加载中…</div>
            ) : unpushed?.error ? (
              <div className="py-1 text-[11px] text-gn-muted">
                {/upstream/i.test(unpushed.error)
                  ? '当前分支未配置上游，无法比较未推送提交'
                  : unpushed.error}
              </div>
            ) : unpushed?.commits && unpushed.commits.length > 0 ? (
              unpushed.commits.map((c) => (
                <button
                  key={c.hash}
                  type="button"
                  onClick={() => onSelectUnpushedCommit?.(c.hash)}
                  className="flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left text-[11.5px] transition-colors hover:bg-gn-bg-highlight/70"
                >
                  <span className="shrink-0 font-mono text-gn-cyan">{c.shortHash}</span>
                  <span className="min-w-0 flex-1 truncate text-gn-fg2" title={c.message}>
                    {c.message}
                  </span>
                </button>
              ))
            ) : (
              <div className="py-1 text-[11px] text-gn-muted">
                没有未推送的提交
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}
