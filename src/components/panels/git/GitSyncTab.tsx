import { usePane } from '../../../hooks/usePane'
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Check,
  CircleHelp,
  GitBranch as GitBranchIcon,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react'
import type { GitBranch, GitStatusData, GitStashItem } from '../../../api/types'
import { Spinner } from '../../ui/Spinner'
import { formatGitDate } from '../../../lib/gitPanel'

type GitSyncTabProps = {
  status?: GitStatusData
  branches: GitBranch[]
  branchesError?: string
  branchFilter: string
  setBranchFilter: (value: string) => void
  branchesLoading: boolean
  newBranchName: string
  setNewBranchName: (value: string) => void
  newBranchCheckout: boolean
  setNewBranchCheckout: (value: boolean) => void
  filteredBranches: GitBranch[]
  armedCheckoutBranch?: string
  onCheckoutClick: (branch: GitBranch) => void
  armedDeleteBranch?: string
  onDeleteBranchClick: (branch: GitBranch) => void
  stashes: GitStashItem[]
  stashLoading: boolean
  armedDropStashIndex?: number
  onDropStashClick: (stash: GitStashItem) => void
  hasChanges: boolean
  onStashClick: () => void
  busy: boolean
  busyOp?: string
  canSync: boolean
  canManage: boolean
  target: import('../../../api/rpc/git').GitTarget
  runOp: (label: string, fn: () => Promise<unknown>) => Promise<boolean>
}

/** 「分支与同步」tab：远程同步、分支新建/切换/安全删除、Stash 贮藏箱。 */
export function GitSyncTab({
  status,
  branches,
  branchesError,
  branchFilter,
  setBranchFilter,
  branchesLoading,
  newBranchName,
  setNewBranchName,
  newBranchCheckout,
  setNewBranchCheckout,
  filteredBranches,
  armedCheckoutBranch,
  onCheckoutClick,
  armedDeleteBranch,
  onDeleteBranchClick,
  stashes,
  stashLoading,
  armedDropStashIndex,
  onDropStashClick,
  hasChanges,
  onStashClick,
  busy,
  busyOp,
  canSync,
  canManage,
  target,
  runOp,
}: GitSyncTabProps) {
  const { transport } = usePane()
  const ahead = status?.ahead ?? 0
  const behind = status?.behind ?? 0

  const createBranch = () => {
    const name = newBranchName.trim()
    if (!name || busy) return
    void runOp(`创建分支 ${name}`, async () => {
      await transport.gitBranchCreate?.({
        ...target,
        branch: name,
        checkout: newBranchCheckout,
      })
      setNewBranchName('')
    })
  }

  return (
    <div className="gn-no-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 sm:p-4">
      {canSync && (
        <div className="flex shrink-0 flex-col gap-2.5 rounded-lg border border-gn-prompt-border bg-gn-bg-base/60 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:px-3.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <UploadCloud size={15} className="shrink-0 text-gn-cyan" aria-hidden />
            <span className="text-[13px] font-medium text-gn-fg">远程仓库同步</span>
            <span className="truncate rounded bg-gn-bg-dark/60 px-1.5 py-0.5 font-mono text-[11px] text-gn-muted">
              {status?.upstream ?? '未配置上游'}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1.5 sm:flex sm:shrink-0 sm:items-center">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                runOp('fetch', async () => {
                  await transport.gitFetch?.(target)
                })
              }
              title="拉取远端引用状态"
              className="inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-gn-prompt-border bg-gn-bg-base px-2.5 py-1 text-[12px] text-gn-fg transition-colors hover:bg-gn-bg-highlight disabled:opacity-40 sm:min-h-0"
            >
              {busyOp === 'fetch' ? <Spinner size={12} /> : <RefreshCw size={12} />}
              Fetch
            </button>

            <button
              type="button"
              disabled={busy || !status?.upstream}
              onClick={() =>
                runOp('pull', async () => {
                  await transport.gitPull?.(target)
                })
              }
              title={status?.upstream ? '拉取并合并上游分支' : '当前分支未配置上游'}
              className="inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-gn-prompt-border bg-gn-bg-base px-2.5 py-1 text-[12px] text-gn-fg transition-colors hover:bg-gn-bg-highlight disabled:opacity-40 sm:min-h-0"
            >
              {busyOp === 'pull' ? <Spinner size={12} /> : <ArrowDown size={12} />}
              Pull
              {behind > 0 && (
                <span className="rounded bg-gn-bg-highlight px-1.5 py-px font-mono text-[10px] tabular-nums text-gn-fg2">
                  {behind}
                </span>
              )}
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() =>
                runOp('push', async () => {
                  await transport.gitPush?.(target)
                })
              }
              title="推送当前分支到远端"
              className="inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-gn-green/40 bg-gn-green/20 px-3 py-1 text-[12px] font-medium text-gn-green transition-colors hover:bg-gn-green/30 disabled:opacity-40 sm:min-h-0"
            >
              {busyOp === 'push' ? <Spinner size={12} /> : <ArrowUp size={12} />}
              Push
              {ahead > 0 && (
                <span className="rounded bg-gn-green/25 px-1.5 py-px font-mono text-[10px] tabular-nums text-gn-green">
                  {ahead}
                </span>
              )}
            </button>
          </div>
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 sm:grid-cols-2">
        {/* 分支卡片 */}
        <div className="flex min-h-0 flex-col rounded-lg border border-gn-prompt-border bg-gn-bg-base/60 p-3">
          <div className="flex shrink-0 items-center justify-between border-b border-gn-prompt-border/40 pb-2">
            <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-gn-fg">
              <GitBranchIcon size={14} className="text-gn-yellow" aria-hidden />
              分支 · {branches.length}
            </span>
          </div>

          {branchesError && (
            <div className="mt-1.5 text-[11px] leading-snug text-gn-red">{branchesError}</div>
          )}

          <div className="relative mt-2.5 shrink-0">
            <Search
              size={12}
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-gn-muted"
            />
            <input
              type="search"
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              placeholder="筛选分支"
              aria-label="筛选分支"
              className="h-8 w-full rounded-md border border-gn-prompt-border bg-gn-bg-dark pl-7 pr-7 text-[11.5px] text-gn-fg outline-none placeholder:text-gn-muted/70 focus:border-gn-cyan/60 sm:h-7"
            />
            {branchFilter && (
              <button
                type="button"
                onClick={() => setBranchFilter('')}
                aria-label="清除分支筛选"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-gn-muted hover:text-gn-fg"
              >
                <X size={12} />
              </button>
            )}
          </div>

          {canManage && (
            <div className="mt-2 flex shrink-0 flex-col gap-1.5 sm:flex-row sm:items-center">
              <input
                type="text"
                value={newBranchName}
                onChange={(e) => setNewBranchName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    createBranch()
                  }
                }}
                placeholder="新分支名称"
                className="h-8 w-full min-w-0 rounded-md border border-gn-prompt-border bg-gn-bg-dark px-2.5 text-[11.5px] text-gn-fg outline-none placeholder:text-gn-muted/70 focus:border-gn-green/60 sm:h-7 sm:w-auto sm:flex-1"
              />
              <div className="flex items-center gap-1.5">
                <label className="flex shrink-0 cursor-pointer select-none items-center gap-1 text-[11px] text-gn-muted">
                  <input
                    type="checkbox"
                    checked={newBranchCheckout}
                    onChange={(e) => setNewBranchCheckout(e.target.checked)}
                    className="accent-gn-green"
                  />
                  切换
                </label>
                <button
                  type="button"
                  disabled={!newBranchName.trim() || busy}
                  onClick={createBranch}
                  className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-gn-prompt-border bg-gn-bg-highlight px-2.5 text-[11.5px] text-gn-fg transition-colors hover:bg-gn-prompt-border/60 disabled:opacity-40 sm:h-7"
                >
                  {busyOp?.startsWith('创建分支 ') ? <Spinner size={11} /> : <Plus size={12} />}
                  新建
                </button>
              </div>
            </div>
          )}

          <div className="gn-no-scrollbar mt-2.5 min-h-[140px] max-h-[360px] flex-1 space-y-1 overflow-y-auto sm:max-h-none">
            {branchesLoading && branches.length === 0 && (
              <div className="py-6 text-center text-[11.5px] text-gn-muted">加载中…</div>
            )}
            {!branchesLoading && branches.length === 0 && !branchesError && (
              <div className="py-6 text-center text-[11.5px] text-gn-muted">无分支信息</div>
            )}
            {!branchesLoading && branches.length > 0 && filteredBranches.length === 0 && (
              <div className="py-6 text-center text-[11.5px] text-gn-muted">没有匹配的分支</div>
            )}
            {filteredBranches.map((b) => {
              const armed = armedCheckoutBranch === b.name
              const armedDel = armedDeleteBranch === b.name
              const checkoutBusy = busyOp === `checkout ${b.name}`
              const deleteBusy = busyOp === `删除分支 ${b.name}`
              return (
                <div
                  key={b.name}
                  className={`group flex items-center justify-between gap-1.5 rounded-md px-2 py-1.5 transition-colors sm:py-1 ${
                    b.current
                      ? 'border border-gn-green/25 bg-gn-green/8'
                      : 'border border-transparent hover:bg-gn-bg-highlight/55'
                  }`}
                >
                  <button
                    type="button"
                    disabled={!canManage || busy || b.current === true}
                    onClick={() => onCheckoutClick(b)}
                    className={`flex min-w-0 flex-1 items-center gap-1.5 text-left font-mono text-[12px] sm:text-[11.5px] ${
                      b.current ? 'font-medium text-gn-green' : 'text-gn-fg2 hover:text-gn-fg'
                    }`}
                  >
                    <span className="flex w-3.5 shrink-0 items-center justify-center">
                      {b.current ? (
                        <Check size={12} className="text-gn-green" aria-hidden />
                      ) : armed ? (
                        <CircleHelp size={11} className="text-gn-yellow" aria-hidden />
                      ) : (
                        <GitBranchIcon size={11} className="opacity-70" aria-hidden />
                      )}
                    </span>
                    <span className="truncate">{b.name}</span>
                    {b.upstream && (
                      <span className="ml-1 truncate text-[10px] text-gn-muted">
                        → {b.upstream}
                      </span>
                    )}
                  </button>

                  {b.current ? (
                    <span className="shrink-0 rounded bg-gn-green/15 px-1.5 py-0.5 text-[10px] font-medium text-gn-green">
                      当前
                    </span>
                  ) : (
                    canManage && (
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onCheckoutClick(b)}
                          className={`inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-2 text-[10.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                            armed
                              ? 'border-gn-cyan/60 bg-gn-cyan/15 font-medium text-gn-cyan'
                              : 'border-gn-prompt-border bg-gn-bg-base text-gn-fg hover:bg-gn-bg-highlight'
                          }`}
                          title={armed ? '再次点击确认切换分支' : '切换到此分支'}
                        >
                          {checkoutBusy ? <Spinner size={10} /> : armed ? '确认' : '切换'}
                        </button>

                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onDeleteBranchClick(b)}
                          aria-label={armedDel ? '确认删除分支' : '删除此分支'}
                          className={`inline-flex h-6 shrink-0 items-center justify-center rounded-md transition-colors disabled:opacity-40 ${
                            armedDel
                              ? 'border border-gn-red/50 bg-gn-diff-del-bg px-1.5 text-[10.5px] font-medium text-gn-red'
                              : 'w-6 text-gn-muted hover:bg-gn-diff-del-bg hover:text-gn-red'
                          }`}
                          title={armedDel ? '再次点击确认删除此分支' : '删除此分支'}
                        >
                          {deleteBusy ? (
                            <Spinner size={11} />
                          ) : armedDel ? (
                            '确认？'
                          ) : (
                            <Trash2 size={12} />
                          )}
                        </button>
                      </div>
                    )
                  )}
                </div>
              )
            })}
          </div>
        </div>

        {/* Stash 暂存箱卡片 */}
        <div className="flex min-h-0 flex-col rounded-lg border border-gn-prompt-border bg-gn-bg-base/60 p-3">
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-gn-prompt-border/40 pb-2">
            <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-gn-fg">
              <Archive size={14} className="text-gn-muted" aria-hidden />
              Stash 贮藏箱
              <span className="font-mono text-[11px] font-normal tabular-nums text-gn-muted">
                ({stashes.length})
              </span>
            </span>
            {canManage && (
              <button
                type="button"
                disabled={busy || !hasChanges}
                onClick={onStashClick}
                title={hasChanges ? '将当前工作区改动存入 Stash' : '工作区没有改动可贮藏'}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-gn-prompt-border bg-gn-bg-base px-2 text-[11px] text-gn-fg transition-colors hover:bg-gn-bg-highlight disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busyOp === 'stash' ? <Spinner size={10} /> : <Plus size={11} />}
                贮藏当前改动
              </button>
            )}
          </div>

          <div className="gn-no-scrollbar mt-2.5 min-h-[140px] max-h-[360px] flex-1 space-y-1.5 overflow-y-auto sm:max-h-none">
            {stashLoading ? (
              <div className="py-6 text-center text-[11.5px] text-gn-muted">加载中…</div>
            ) : stashes.length === 0 ? (
              <div className="py-8 text-center text-[11.5px] text-gn-muted">暂存箱为空</div>
            ) : (
              stashes.map((s) => {
                const armedDrop = armedDropStashIndex === s.index
                const popBusy = busyOp === `应用 ${s.ref}`
                const dropBusy = busyOp === `删除 ${s.ref}`
                return (
                  <div
                    key={s.ref}
                    className="flex flex-col gap-1.5 rounded-md border border-gn-prompt-border/35 bg-gn-bg-dark/45 px-2.5 py-2 text-[11.5px] sm:flex-row sm:items-center sm:justify-between sm:gap-2"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex min-w-0 items-center gap-1.5 font-mono">
                        <span className="shrink-0 rounded bg-gn-cyan/10 px-1 py-px text-[10px] text-gn-cyan">
                          {s.ref}
                        </span>
                        <span className="min-w-0 truncate text-gn-fg" title={s.message}>
                          {s.message}
                        </span>
                      </div>
                      {s.date && (
                        <div className="font-mono text-[10px] tabular-nums text-gn-muted" title={s.date}>
                          {formatGitDate(s.date)}
                        </div>
                      )}
                    </div>

                    {canManage && (
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          disabled={busy}
                          title="git stash pop — 弹出并应用此贮藏"
                          onClick={() =>
                            runOp(`应用 ${s.ref}`, async () => {
                              await transport.gitStashPop?.({ ...target, index: s.ref })
                            })
                          }
                          className="inline-flex h-6 items-center gap-1 rounded-md border border-gn-green/35 bg-gn-green/10 px-2 text-[10.5px] font-medium text-gn-green transition-colors hover:bg-gn-green/20 disabled:opacity-40"
                        >
                          {popBusy ? <Spinner size={10} /> : null}
                          应用
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          title={armedDrop ? '再次点击确认删除此贮藏' : 'git stash drop — 删除此贮藏'}
                          onClick={() => onDropStashClick(s)}
                          className={`inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[10.5px] transition-colors disabled:opacity-40 ${
                            armedDrop
                              ? 'border-gn-red/50 bg-gn-diff-del-bg font-medium text-gn-red'
                              : 'border-transparent text-gn-muted hover:bg-gn-diff-del-bg hover:text-gn-red'
                          }`}
                        >
                          {dropBusy ? <Spinner size={10} /> : armedDrop ? '确认？' : '删除'}
                        </button>
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
