import { useEffect, useState } from 'react'
import { usePane } from '../../../hooks/usePane'
import {
  Check,
  ChevronLeft,
  Copy,
  FileDiff,
  Minus,
  Plus,
  RotateCcw,
  Search,
  WrapText,
  X,
} from 'lucide-react'
import { Spinner } from '../../ui/Spinner'
import {
  statusBadge,
  type ChangeFilter,
  type DiffHunkBlock,
  type DiffState,
  type StatusRow,
} from '../../../lib/gitPanel'
import { ChangeGroup, FileRow } from './GitFileRows'
import { DiffBlockList } from './GitDiffRows'

type GitChangesTabProps = {
  statusError?: string
  status?: unknown
  loading: boolean
  refresh: () => Promise<void>
  rows: StatusRow[]
  stagedRows: StatusRow[]
  unstagedRows: StatusRow[]
  visibleStagedRows: StatusRow[]
  visibleUnstagedRows: StatusRow[]
  visibleUntrackedRows: StatusRow[]
  visibleRowCount: number
  changeFilter: ChangeFilter
  setChangeFilter: (filter: ChangeFilter) => void
  fileSearch: string
  setFileSearch: (value: string) => void
  readOnly: boolean
  truncated?: boolean
  setSelection: (row: StatusRow | undefined) => void
  selectedRow?: StatusRow
  armedDiscardPath?: string
  busy: boolean
  busyOp?: string
  diff?: DiffState
  target: import('../../../api/rpc/git').GitTarget
  runOp: (label: string, fn: () => Promise<unknown>) => Promise<boolean>
  onStageAll: () => void
  onUnstageAll: () => void
  onStageGroup: (label: string, paths: string[]) => void
  onDiscardClick: (e: React.MouseEvent, row: StatusRow) => void
  onStageHunk: (block: DiffHunkBlock) => void
}

/** 「变更」tab：工作区文件列表（暂存/未暂存/未跟踪）+ 带行号/直操作栏的 diff 预览。 */
export function GitChangesTab({
  statusError,
  status,
  loading,
  refresh,
  rows,
  stagedRows,
  unstagedRows,
  visibleStagedRows,
  visibleUnstagedRows,
  visibleUntrackedRows,
  visibleRowCount,
  changeFilter,
  setChangeFilter,
  fileSearch,
  setFileSearch,
  readOnly,
  truncated,
  setSelection,
  selectedRow,
  armedDiscardPath,
  busy,
  busyOp,
  diff,
  target,
  runOp,
  onStageAll,
  onUnstageAll,
  onStageGroup,
  onDiscardClick,
  onStageHunk,
}: GitChangesTabProps) {
  const { transport } = usePane()
  const [wrapDiff, setWrapDiff] = useState(false)
  const [copiedPath, setCopiedPath] = useState(false)
  const selectedPath = selectedRow?.path
  const selectedBadge = selectedRow ? statusBadge(selectedRow) : undefined
  const showFileSearch = rows.length >= 6 || fileSearch.length > 0
  const showGroupStageBtns =
    !readOnly && visibleUnstagedRows.length > 0 && visibleUntrackedRows.length > 0

  useEffect(() => {
    setCopiedPath(false)
  }, [selectedPath])

  const fileRow = (row: StatusRow) => (
    <FileRow
      key={`${row.status}:${row.path}`}
      row={row}
      selected={row === selectedRow}
      armed={armedDiscardPath === row.path}
      busy={busy}
      busyOp={busyOp}
      onSelect={() => setSelection(row === selectedRow ? undefined : row)}
      onUnstage={() =>
        void runOp(`unstage ${row.path}`, () => transport.gitUnstage({ ...target, paths: [row.path] }))
      }
      onStage={() =>
        void runOp(`stage ${row.path}`, () => transport.gitStage({ ...target, paths: [row.path] }))
      }
      onDiscard={readOnly ? undefined : (e) => onDiscardClick(e, row)}
    />
  )

  if (statusError && !status) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
        <div className="text-[13px] text-gn-red">{statusError}</div>
        <div className="mt-1 text-[11.5px] text-gn-muted">host 调用失败</div>
        <button
          type="button"
          onClick={() => void refresh()}
          className="mt-3 rounded-md border border-gn-prompt-border bg-gn-bg-base px-4 py-1.5 text-[12px] text-gn-fg hover:bg-gn-bg-highlight"
        >
          重试
        </button>
      </div>
    )
  }

  const diffAdds = diff?.file?.additions ?? selectedRow?.additions ?? 0
  const diffDels = diff?.file?.deletions ?? selectedRow?.deletions ?? 0
  const selectedStageOp =
    selectedRow &&
    (busyOp === `stage ${selectedRow.path}` || busyOp === `unstage ${selectedRow.path}`)
  const selectedDiscardOp = selectedRow && busyOp === `discard ${selectedRow.path}`
  const selectedArmed = Boolean(selectedRow && armedDiscardPath === selectedRow.path)
  const stagingHunkHeader =
    selectedPath && busyOp?.startsWith(`stage hunk ${selectedPath} `)
      ? busyOp.slice(`stage hunk ${selectedPath} `.length)
      : undefined

  return (
    <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
      {/* 左侧文件列表：移动端打开 diff 时隐藏 */}
      <div
        className={`flex min-h-0 flex-col border-gn-prompt-border bg-gn-bg-base/40 sm:shrink-0 sm:border-r ${
          selectedPath
            ? 'hidden sm:flex sm:w-[300px] lg:w-[340px]'
            : 'flex w-full sm:w-[300px] lg:w-[340px]'
        }`}
      >
        {rows.length > 0 && (
          <div className="flex shrink-0 flex-col gap-1.5 border-b border-gn-prompt-border/50 px-2.5 py-2">
            <div
              className="flex min-w-0 gap-0.5 rounded-md bg-gn-bg-dark/60 p-0.5"
              role="group"
              aria-label="筛选工作区文件"
            >
              {([
                ['all', '全部', rows.length],
                ['staged', '暂存', stagedRows.length],
                ['unstaged', '待暂存', unstagedRows.length],
              ] as const).map(([filter, label, count]) => (
                <button
                  key={filter}
                  type="button"
                  aria-pressed={changeFilter === filter}
                  aria-label={`${label}文件 ${count}`}
                  onClick={() => setChangeFilter(filter)}
                  className={`flex min-h-7 min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-md px-1.5 text-[11px] transition-colors sm:min-h-0 sm:py-1 ${
                    changeFilter === filter
                      ? 'bg-gn-bg-highlight font-medium text-gn-fg'
                      : 'text-gn-muted hover:bg-gn-bg-highlight/50 hover:text-gn-fg'
                  }`}
                >
                  <span>{label}</span>
                  <span className="font-mono text-[10px] tabular-nums text-gn-muted">{count}</span>
                </button>
              ))}
            </div>

            {!readOnly && (unstagedRows.length > 0 || stagedRows.length > 0) && (
              <div className="flex items-center gap-1.5">
                {unstagedRows.length > 0 && (
                  <button
                    type="button"
                    onClick={onStageAll}
                    disabled={busy}
                    className="inline-flex h-7 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-md border border-gn-green/30 bg-gn-green/10 px-2 text-[11px] font-medium text-gn-green transition-colors hover:bg-gn-green/20 disabled:cursor-not-allowed disabled:opacity-40 sm:h-6 sm:text-[10.5px]"
                    title="暂存全部未暂存文件"
                  >
                    {busyOp === 'stage all' ? <Spinner size={10} /> : null}
                    全部暂存
                  </button>
                )}
                {stagedRows.length > 0 && (
                  <button
                    type="button"
                    onClick={onUnstageAll}
                    disabled={busy}
                    className="inline-flex h-7 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-md border border-gn-prompt-border bg-gn-bg-base px-2 text-[11px] text-gn-muted transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg disabled:cursor-not-allowed disabled:opacity-40 sm:h-6 sm:text-[10.5px]"
                    title="取消暂存全部文件"
                  >
                    {busyOp === 'unstage all' ? <Spinner size={10} /> : null}
                    全部取消
                  </button>
                )}
              </div>
            )}

            {showFileSearch && (
              <div className="relative">
                <Search
                  size={12}
                  className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-gn-muted"
                />
                <input
                  type="search"
                  value={fileSearch}
                  onChange={(e) => setFileSearch(e.target.value)}
                  placeholder="筛选路径…"
                  aria-label="筛选变更文件"
                  className="h-7 w-full rounded-md border border-gn-prompt-border bg-gn-bg-dark pl-7 pr-7 text-[11.5px] text-gn-fg outline-none placeholder:text-gn-muted/70 focus:border-gn-cyan/60"
                />
                {fileSearch && (
                  <button
                    type="button"
                    onClick={() => setFileSearch('')}
                    aria-label="清除文件筛选"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-gn-muted hover:text-gn-fg"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        <div className="gn-no-scrollbar min-h-0 flex-1 overflow-y-auto">
          {truncated && (
            <div className="border-b border-gn-yellow/20 bg-gn-yellow/10 px-3 py-1.5 text-[11px] text-gn-yellow">
              改动较多，仅显示部分文件
            </div>
          )}
          {loading && rows.length === 0 && (
            <div className="px-3 py-6 text-center text-[11.5px] text-gn-muted">加载中…</div>
          )}
          {!loading && visibleRowCount === 0 && (
            <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-12 text-center text-[12px] text-gn-muted">
              {rows.length === 0 ? (
                <span className="inline-flex items-center gap-1.5">
                  <Check size={14} className="text-gn-green" aria-hidden />
                  工作区没有改动
                </span>
              ) : (
                '当前筛选没有文件'
              )}
            </div>
          )}

          <ChangeGroup title="已暂存" count={visibleStagedRows.length} tone="green">
            {visibleStagedRows.map(fileRow)}
          </ChangeGroup>

          <ChangeGroup
            title="已修改"
            count={visibleUnstagedRows.length}
            tone="yellow"
            action={
              showGroupStageBtns ? (
                <button
                  type="button"
                  disabled={busy}
                  aria-label="暂存全部已修改"
                  title="暂存全部已修改文件"
                  onClick={() =>
                    onStageGroup(
                      'stage modified',
                      visibleUnstagedRows.map((r) => r.path),
                    )
                  }
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-gn-green transition-colors hover:bg-gn-green/20 disabled:opacity-40"
                >
                  {busyOp === 'stage modified' ? <Spinner size={11} /> : <Plus size={12} />}
                </button>
              ) : undefined
            }
          >
            {visibleUnstagedRows.map(fileRow)}
          </ChangeGroup>

          <ChangeGroup
            title="未跟踪"
            count={visibleUntrackedRows.length}
            tone="red"
            action={
              showGroupStageBtns ? (
                <button
                  type="button"
                  disabled={busy}
                  aria-label="暂存全部未跟踪"
                  title="暂存全部未跟踪文件"
                  onClick={() =>
                    onStageGroup(
                      'stage untracked',
                      visibleUntrackedRows.map((r) => r.path),
                    )
                  }
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-gn-green transition-colors hover:bg-gn-green/20 disabled:opacity-40"
                >
                  {busyOp === 'stage untracked' ? <Spinner size={11} /> : <Plus size={12} />}
                </button>
              ) : undefined
            }
          >
            {visibleUntrackedRows.map(fileRow)}
          </ChangeGroup>
        </div>
      </div>

      {/* 右侧 Diff 预览：移动端选中文件时占满 */}
      <div
        className={`flex min-h-0 min-w-0 flex-1 flex-col bg-gn-bg-dark ${
          selectedPath ? 'flex' : 'hidden sm:flex'
        }`}
      >
        {selectedRow && selectedBadge && (
          <div className="flex shrink-0 items-center gap-1.5 border-b border-gn-prompt-border/70 bg-gn-bg-base/75 px-2.5 py-1.5 sm:px-3">
            <button
              type="button"
              onClick={() => setSelection(undefined)}
              aria-label="返回文件列表"
              className="inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md px-1 text-[12px] text-gn-cyan hover:bg-gn-bg-highlight sm:hidden"
            >
              <ChevronLeft size={15} />
              返回
            </button>

            <span
              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[9.5px] font-bold ${selectedBadge.className}`}
              title={selectedBadge.title}
            >
              {selectedBadge.label}
            </span>

            <span
              className="min-w-0 flex-1 truncate font-mono text-[12px] font-medium text-gn-fg"
              title={selectedRow.path}
            >
              {selectedRow.path}
            </span>

            {(diffAdds > 0 || diffDels > 0) && (
              <span className="hidden shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums sm:inline-flex">
                {diffAdds > 0 && <span className="text-gn-diff-ins-fg">+{diffAdds}</span>}
                {diffDels > 0 && <span className="text-gn-diff-del-fg">−{diffDels}</span>}
              </span>
            )}

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(selectedRow.path)
                  setCopiedPath(true)
                  setTimeout(() => setCopiedPath(false), 1500)
                }}
                aria-label="复制文件路径"
                title="复制文件路径"
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-gn-muted transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg"
              >
                {copiedPath ? <Check size={12} className="text-gn-green" /> : <Copy size={12} />}
              </button>

              <button
                type="button"
                aria-pressed={wrapDiff}
                aria-label={wrapDiff ? '取消自动换行' : '自动换行'}
                title={wrapDiff ? '切换为横向滚动' : '切换为自动换行'}
                onClick={() => setWrapDiff((w) => !w)}
                className={`inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
                  wrapDiff
                    ? 'bg-gn-bg-highlight text-gn-cyan'
                    : 'text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg'
                }`}
              >
                <WrapText size={12} />
              </button>

              {!readOnly && (
                <>
                  {selectedRow.status === 'staged' ? (
                    <button
                      type="button"
                      disabled={busy}
                      aria-label="取消暂存当前文件"
                      onClick={() =>
                        void runOp(`unstage ${selectedRow.path}`, () =>
                          transport.gitUnstage({ ...target, paths: [selectedRow.path] }),
                        )
                      }
                      className="inline-flex h-6 items-center gap-1 rounded-md border border-gn-prompt-border bg-gn-bg-base px-2 text-[11px] text-gn-fg transition-colors hover:bg-gn-bg-highlight disabled:opacity-40"
                    >
                      {selectedStageOp ? <Spinner size={10} /> : <Minus size={11} />}
                      <span className="hidden md:inline">取消暂存</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      aria-label="暂存当前文件"
                      onClick={() =>
                        void runOp(`stage ${selectedRow.path}`, () =>
                          transport.gitStage({ ...target, paths: [selectedRow.path] }),
                        )
                      }
                      className="inline-flex h-6 items-center gap-1 rounded-md border border-gn-green/35 bg-gn-green/15 px-2 text-[11px] font-medium text-gn-green transition-colors hover:bg-gn-green/25 disabled:opacity-40"
                    >
                      {selectedStageOp ? <Spinner size={10} /> : <Plus size={11} />}
                      <span className="hidden md:inline">暂存</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={busy}
                    aria-label={selectedArmed ? '确认丢弃当前文件' : '丢弃当前文件更改'}
                    title={selectedArmed ? '再次点击确认丢弃更改' : '丢弃此文件更改'}
                    onClick={(e) => onDiscardClick(e, selectedRow)}
                    className={`inline-flex h-6 items-center gap-1 rounded-md border px-1.5 text-[11px] transition-colors disabled:opacity-40 ${
                      selectedArmed
                        ? 'border-gn-red/50 bg-gn-diff-del-bg font-medium text-gn-red'
                        : 'border-transparent text-gn-muted hover:bg-gn-diff-del-bg hover:text-gn-red'
                    }`}
                  >
                    {selectedDiscardOp ? (
                      <Spinner size={10} />
                    ) : selectedArmed ? (
                      '确认？'
                    ) : (
                      <RotateCcw size={12} />
                    )}
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        <div className="gn-no-scrollbar min-h-0 flex-1 overflow-y-auto">
          {diff?.loading ? (
            <div className="flex items-center gap-2 px-4 py-6 font-mono text-[12px] text-gn-muted">
              <Spinner size={13} />
              加载 diff…
            </div>
          ) : diff?.error ? (
            <div className="px-4 py-4 font-mono text-[12px] text-gn-red">{diff.error}</div>
          ) : diff?.rows != null ? (
            <div>
              {diff.note && (
                <div className="border-b border-gn-prompt-border/30 bg-gn-bg-base/30 px-3 py-1.5 font-mono text-[11px] text-gn-muted">
                  {diff.note}
                </div>
              )}
              {diff.rows.length === 0 ? (
                <div className="px-4 py-6 font-mono text-[12px] text-gn-muted">（无 diff 内容）</div>
              ) : (
                <DiffBlockList
                  blocks={diff.blocks}
                  wrap={wrapDiff}
                  canStageHunk={
                    !readOnly &&
                    Boolean(selectedPath) &&
                    selectedRow?.status === 'modified' &&
                    diff.file?.type === 'edit' &&
                    !diff.note
                  }
                  busy={busy}
                  stagingHunkHeader={stagingHunkHeader}
                  onStageHunk={onStageHunk}
                />
              )}
            </div>
          ) : (
            <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 px-6 text-center text-[12px] text-gn-muted">
              <FileDiff size={22} className="opacity-35" aria-hidden />
              <span>选择左侧文件查看 diff</span>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
