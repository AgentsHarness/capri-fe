import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  GitCommitHorizontal,
  RefreshCw,
  Search,
  User,
  X,
} from 'lucide-react'
import { KEY } from '../../../lib/keys'
import { saveJSON } from '../../../lib/storage'
import type { GitFileChange, GitLogEntry } from '../../../api/types'
import {
  COMMIT_PATCH_MAX_LINES,
  LOG_HEADER_PAD_X,
  capDiffBlocks,
  computeDividerWidths,
  formatGitDate,
  loadLogColWidths,
  parseUnifiedDiffBlocks,
  splitPath,
  type LogColWidths,
  type LogDivider,
} from '../../../lib/gitPanel'
import { buildGitGraph } from './gitGraph'
import { GitGraphCell } from './GitGraphCell'
import { DiffBlockList } from './GitDiffRows'
import { LogColHandle } from './GitLogHandle'
import { Spinner } from '../../ui/Spinner'

type CommitDiffState = {
  loading: boolean
  files?: GitFileChange[]
  error?: string
}

type GitLogTabProps = {
  commits: GitLogEntry[]
  filteredCommits: GitLogEntry[]
  logLoading: boolean
  logError?: string
  commitFilter: string
  setCommitFilter: (value: string) => void
  loadMore?: () => void
  refreshLog: () => Promise<void>
  selectedCommit?: GitLogEntry
  setSelectedCommitHash: (hash: string | undefined) => void
  copiedHash: boolean
  setCopiedHash: (copied: boolean) => void
  commitDiff?: CommitDiffState
  openCommitFile?: string
  setOpenCommitFile: (path: string | undefined) => void
}

function renderRefBadges(refs?: string) {
  if (!refs) return null
  const parts = refs
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean)
  return (
    <span className="inline-flex max-w-[55%] min-w-0 shrink items-center gap-1 overflow-hidden">
      {parts.map((ref, idx) => {
        const isHead = ref.includes('HEAD') || ref.includes('main') || ref.includes('master')
        const isTag = ref.startsWith('tag:')
        const isRemote = ref.startsWith('origin/') || ref.startsWith('upstream/')
        const colorClass = isHead
          ? 'border-gn-green/40 bg-gn-green/15 text-gn-green'
          : isTag
            ? 'border-gn-yellow/40 bg-gn-yellow/15 text-gn-yellow'
            : isRemote
              ? 'border-gn-cyan/40 bg-gn-cyan/15 text-gn-cyan'
              : 'border-gn-prompt-border bg-gn-bg-highlight text-gn-muted'
        return (
          <span
            key={idx}
            title={ref}
            className={`max-w-[140px] truncate rounded border px-1 py-[1px] font-mono text-[9.5px] font-medium leading-none ${colorClass}`}
          >
            {ref}
          </span>
        )
      })}
    </span>
  )
}

/** 「历史」tab：提交图谱表（可拖列宽）+ 提交详情与可展开文件 diff。 */
export function GitLogTab({
  commits,
  filteredCommits,
  logLoading,
  logError,
  commitFilter,
  setCommitFilter,
  loadMore,
  refreshLog,
  selectedCommit,
  setSelectedCommitHash,
  copiedHash,
  setCopiedHash,
  commitDiff,
  openCommitFile,
  setOpenCommitFile,
}: GitLogTabProps) {
  const [logColWidths, setLogColWidths] = useState<LogColWidths>(loadLogColWidths)
  const logHeaderRef = useRef<HTMLDivElement>(null)
  const colDrag = useRef<{
    boundary: LogDivider
    widths: LogColWidths
    contentW: number
    graphW: number
  } | null>(null)

  useEffect(() => {
    saveJSON(KEY.gitLogColWidths, logColWidths)
  }, [logColWidths])

  const { rows: gitGraphRows, graphWidth } = useMemo(
    () => buildGitGraph(filteredCommits),
    [filteredCommits],
  )

  const beginColDrag = useCallback(
    (boundary: LogDivider) => {
      colDrag.current = {
        boundary,
        widths: logColWidths,
        contentW: (logHeaderRef.current?.clientWidth ?? 0) - LOG_HEADER_PAD_X,
        graphW: graphWidth,
      }
    },
    [logColWidths, graphWidth],
  )

  const dragColDivider = useCallback((boundary: LogDivider, dx: number) => {
    const snap = colDrag.current
    if (snap?.boundary !== boundary) return
    setLogColWidths(computeDividerWidths(boundary, dx, snap))
  }, [])

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* 搜索与分页工具栏 */}
      <div
        className={`shrink-0 items-center justify-between gap-2 border-b border-gn-prompt-border/70 bg-gn-bg-base/50 px-2.5 py-1.5 sm:px-3 ${
          selectedCommit ? 'hidden sm:flex' : 'flex'
        }`}
      >
        <div className="relative min-w-0 max-w-sm flex-1">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-gn-muted"
          />
          <input
            type="text"
            value={commitFilter}
            onChange={(e) => setCommitFilter(e.target.value)}
            placeholder="搜索提交信息、作者、哈希..."
            className="h-8 w-full rounded-md border border-gn-prompt-border bg-gn-bg-dark pl-7 pr-7 text-[11.5px] text-gn-fg outline-none placeholder:text-gn-muted/70 focus:border-gn-cyan/60 sm:h-7"
          />
          {commitFilter && (
            <button
              type="button"
              onClick={() => setCommitFilter('')}
              aria-label="清除搜索"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-gn-muted hover:text-gn-fg"
            >
              <X size={12} />
            </button>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-gn-muted">
          <span className="hidden font-mono tabular-nums sm:inline">
            {filteredCommits.length !== commits.length
              ? `${filteredCommits.length} / ${commits.length}`
              : `${commits.length} 条`}
          </span>
          {loadMore && (
            <button
              type="button"
              disabled={logLoading}
              onClick={loadMore}
              className="rounded-md border border-gn-prompt-border bg-gn-bg-base px-2 py-1 text-[11px] text-gn-cyan transition-colors hover:bg-gn-bg-highlight disabled:opacity-40"
            >
              加载更多
            </button>
          )}
          <button
            type="button"
            onClick={() => void refreshLog()}
            aria-label="刷新提交历史"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-gn-prompt-border bg-gn-bg-base text-gn-muted transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg"
            title="刷新提交历史"
          >
            <RefreshCw size={12} className={logLoading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* 主体：左提交表 + 右详情面板 */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden sm:flex-row">
        <div
          className={`min-h-0 min-w-0 flex-col border-gn-prompt-border/60 sm:border-r ${
            selectedCommit ? 'hidden sm:flex sm:flex-1' : 'flex flex-1'
          }`}
        >
          <div
            ref={logHeaderRef}
            className="flex shrink-0 select-none items-center border-b border-gn-prompt-border/50 bg-gn-bg-base/80 px-1.5 py-1 text-[10px] font-medium uppercase tracking-wider text-gn-muted"
          >
            <span style={{ width: graphWidth }} className="shrink-0" aria-hidden="true" />
            <span className="relative min-w-0 flex-1 pr-2">
              提交信息
              <LogColHandle
                label="调整提交信息列宽"
                onDragStart={() => beginColDrag('message')}
                onDrag={(dx) => dragColDivider('message', dx)}
              />
            </span>
            <span
              className={`relative hidden shrink-0 px-2 text-left ${selectedCommit ? 'xl:inline' : 'md:inline'}`}
              style={{ width: logColWidths.author }}
            >
              作者
              <LogColHandle
                label="调整作者列宽"
                onDragStart={() => beginColDrag('author')}
                onDrag={(dx) => dragColDivider('author', dx)}
              />
            </span>
            <span
              className={`relative hidden shrink-0 px-2 text-left ${selectedCommit ? 'lg:inline' : 'sm:inline'}`}
              style={{ width: logColWidths.date }}
            >
              日期
              <LogColHandle
                label="调整日期列宽"
                onDragStart={() => beginColDrag('date')}
                onDrag={(dx) => dragColDivider('date', dx)}
              />
            </span>
            <span className="shrink-0 pl-2 text-left" style={{ width: logColWidths.hash }}>
              哈希
            </span>
          </div>

          <div className="gn-no-scrollbar flex-1 divide-y divide-gn-prompt-border/15 overflow-y-auto">
            {logLoading && commits.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-10 text-[12px] text-gn-muted">
                <Spinner size={13} />
                加载提交历史中…
              </div>
            ) : logError ? (
              <div className="py-8 text-center text-[12px] text-gn-red">{logError}</div>
            ) : filteredCommits.length === 0 ? (
              <div className="py-10 text-center text-[12px] text-gn-muted">
                {commitFilter ? '未找到匹配的提交' : '暂无提交记录'}
              </div>
            ) : (
              filteredCommits.map((c, index) => {
                const isSelected = selectedCommit?.hash === c.hash
                return (
                  <button
                    type="button"
                    key={c.hash}
                    aria-current={isSelected || undefined}
                    onClick={() => setSelectedCommitHash(c.hash)}
                    className={`group flex h-7 w-full shrink-0 cursor-pointer items-center gap-0 px-1.5 text-left text-[11.5px] leading-none transition-colors ${
                      isSelected
                        ? 'bg-gn-bg-highlight font-medium text-gn-fg'
                        : 'text-gn-fg2 hover:bg-gn-bg-hover/70 hover:text-gn-fg'
                    }`}
                  >
                    <GitGraphCell row={gitGraphRows[index]} width={graphWidth} />
                    <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate pr-2">
                      {renderRefBadges(c.refs)}
                      <span className="truncate font-mono" title={c.message}>
                        {c.message}
                      </span>
                    </span>
                    <span
                      className={`hidden shrink-0 truncate px-2 font-mono text-[11px] text-gn-muted ${selectedCommit ? 'xl:inline' : 'md:inline'}`}
                      style={{ width: logColWidths.author }}
                      title={c.author}
                    >
                      {c.author}
                    </span>
                    <span
                      className={`hidden shrink-0 truncate px-1.5 text-[10.5px] tracking-tight tabular-nums text-gn-muted ${selectedCommit ? 'lg:inline' : 'sm:inline'}`}
                      style={{ width: logColWidths.date }}
                      title={c.date}
                    >
                      {formatGitDate(c.date)}
                    </span>
                    <span
                      className="shrink-0 pl-2 text-left font-mono text-[10.5px] text-gn-cyan"
                      style={{ width: logColWidths.hash }}
                    >
                      {c.shortHash}
                    </span>
                  </button>
                )
              })
            )}
          </div>
        </div>

        {/* 提交详情与改动文件 */}
        {selectedCommit ? (
          <div className="min-h-0 w-full flex-1 overflow-y-auto bg-gn-bg-dark/60 sm:flex sm:w-[360px] sm:flex-none sm:flex-col sm:overflow-hidden lg:w-[440px]">
            {/* 移动端返回条 */}
            <div className="sticky top-0 z-[1] flex shrink-0 items-center justify-between gap-2 border-b border-gn-prompt-border bg-gn-bg-base px-3 py-2 sm:hidden">
              <button
                type="button"
                onClick={() => setSelectedCommitHash(undefined)}
                className="flex min-h-8 items-center gap-1 text-[12px] text-gn-cyan"
              >
                <ChevronLeft size={16} /> 返回提交列表
              </button>
              <span className="font-mono text-[11px] text-gn-muted">{selectedCommit.shortHash}</span>
            </div>

            <div className="shrink-0 space-y-2.5 border-b border-gn-prompt-border/50 bg-gn-bg-base/40 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1 font-mono text-[13px] font-semibold leading-snug break-words text-gn-fg">
                  {selectedCommit.message}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(selectedCommit.hash)
                      setCopiedHash(true)
                      setTimeout(() => setCopiedHash(false), 1500)
                    }}
                    className="inline-flex h-6 items-center gap-1 rounded-md border border-gn-prompt-border bg-gn-bg-dark px-1.5 font-mono text-[10.5px] text-gn-cyan transition-colors hover:bg-gn-bg-highlight"
                    title="复制完整 SHA"
                  >
                    {copiedHash ? <Check size={11} className="text-gn-green" /> : <Copy size={10} />}
                    <span>{selectedCommit.hash.slice(0, 7)}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedCommitHash(undefined)}
                    aria-label="关闭提交详情"
                    title="收起详情"
                    className="hidden h-6 w-6 items-center justify-center rounded-md text-gn-muted transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg sm:inline-flex"
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>

              {selectedCommit.body && (
                <div className="rounded-md border border-gn-prompt-border/35 bg-gn-bg-dark/40 px-2.5 py-2 whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-gn-fg2">
                  {selectedCommit.body}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-gn-muted">
                <span className="inline-flex min-w-0 items-center gap-1">
                  <User size={11} className="shrink-0 opacity-70" aria-hidden />
                  <span className="truncate font-medium text-gn-fg2">{selectedCommit.author}</span>
                  {selectedCommit.email && (
                    <span className="hidden truncate text-[10.5px] opacity-75 sm:inline">
                      &lt;{selectedCommit.email}&gt;
                    </span>
                  )}
                </span>
                <span
                  className="inline-flex shrink-0 items-center gap-1 tabular-nums"
                  title={selectedCommit.date}
                >
                  <Clock size={11} className="shrink-0 opacity-70" aria-hidden />
                  {formatGitDate(selectedCommit.date)}
                </span>
              </div>

              {selectedCommit.refs && <div>{renderRefBadges(selectedCommit.refs)}</div>}
            </div>

            <div className="flex min-h-0 flex-col sm:flex-1">
              <div className="flex shrink-0 select-none items-center justify-between border-b border-gn-prompt-border/35 bg-gn-bg-base/55 px-3 py-1.5 text-[11px] font-medium text-gn-muted">
                <span>改动文件</span>
                {commitDiff?.files && (
                  <span className="font-mono text-[10.5px] tabular-nums">
                    {commitDiff.files.length}
                  </span>
                )}
              </div>

              <div className="gn-no-scrollbar space-y-1.5 p-2 sm:flex-1 sm:overflow-y-auto">
                {commitDiff?.loading ? (
                  <div className="flex items-center justify-center gap-2 py-6 text-[11.5px] text-gn-muted">
                    <Spinner size={12} />
                    加载改动…
                  </div>
                ) : commitDiff?.error ? (
                  <div className="px-3 py-2 text-[11px] text-gn-muted">无附加文件差异</div>
                ) : commitDiff?.files && commitDiff.files.length > 0 ? (
                  commitDiff.files.map((f) => {
                    const expanded = openCommitFile === f.path
                    const { fileName, dirPath } = splitPath(f.path)
                    const capped =
                      expanded && f.patch
                        ? capDiffBlocks(parseUnifiedDiffBlocks(f.patch), COMMIT_PATCH_MAX_LINES)
                        : undefined
                    return (
                      <div
                        key={f.path}
                        className="overflow-hidden rounded-md border border-gn-prompt-border/35 bg-gn-bg-dark/50"
                      >
                        <button
                          type="button"
                          onClick={() => setOpenCommitFile(expanded ? undefined : f.path)}
                          aria-expanded={expanded}
                          className="flex min-h-8 w-full items-center justify-between gap-2 px-2 py-1.5 text-left font-mono text-[11.5px] transition-colors hover:bg-gn-bg-highlight/50 sm:min-h-0"
                          title={f.path}
                        >
                          {expanded ? (
                            <ChevronDown size={12} className="shrink-0 text-gn-muted" />
                          ) : (
                            <ChevronRight size={12} className="shrink-0 text-gn-muted" />
                          )}
                          <span className="min-w-0 flex-1 truncate">
                            <span className="font-medium text-gn-fg">{fileName}</span>
                            {dirPath && (
                              <span className="ml-1 text-[10px] text-gn-muted/75">{dirPath}</span>
                            )}
                          </span>
                          {(f.additions > 0 || f.deletions > 0) && (
                            <span className="flex shrink-0 items-center gap-1 text-[10px] tabular-nums">
                              {f.additions > 0 && (
                                <span className="text-gn-diff-ins-fg">+{f.additions}</span>
                              )}
                              {f.deletions > 0 && (
                                <span className="text-gn-diff-del-fg">−{f.deletions}</span>
                              )}
                            </span>
                          )}
                        </button>

                        {expanded && (
                          <div className="border-t border-gn-prompt-border/35">
                            {capped && capped.blocks.length > 0 ? (
                              <>
                                <DiffBlockList blocks={capped.blocks} />
                                {capped.truncated && (
                                  <div className="border-t border-gn-prompt-border/25 px-3 py-1 font-mono text-[10px] text-gn-muted">
                                    … 仅显示前 {COMMIT_PATCH_MAX_LINES} 行
                                  </div>
                                )}
                              </>
                            ) : (
                              <div className="px-3 py-2 text-[11px] text-gn-muted">
                                {f.patch != null ? '（无内容 diff）' : '无 patch 内容（可能是二进制文件）'}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })
                ) : (
                  <div className="py-6 text-center text-[11.5px] text-gn-muted">
                    {commitDiff ? '无修改文件记录' : '点击提交查看改动详情'}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="hidden flex-col items-center justify-center gap-2 text-[12px] text-gn-muted sm:flex sm:w-[360px] sm:shrink-0 lg:w-[440px]">
            <GitCommitHorizontal size={22} className="opacity-35" aria-hidden />
            <span>选择左侧提交查看详情</span>
          </div>
        )}
      </div>
    </div>
  )
}
