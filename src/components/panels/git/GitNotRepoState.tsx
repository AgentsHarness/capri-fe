import { usePane } from '../../../hooks/usePane'
import { GitBranch as GitBranchIcon, Plus } from 'lucide-react'
import { Spinner } from '../../ui/Spinner'

/** 目录不是 git 仓库时的空态：路径 + 初始化 / 重试。 */
export function GitNotRepoState({
  readOnly,
  unavailable,
  target,
  statusError,
  busy,
  busyOp,
  runOp,
  refresh,
}: {
  readOnly: boolean
  unavailable?: string
  target: import('../../../api/rpc/git').GitTarget
  statusError?: string
  busy: boolean
  busyOp?: string
  runOp: (label: string, fn: () => Promise<unknown>) => Promise<boolean>
  refresh: () => Promise<void>
}) {
  const { transport } = usePane()
  return (
    <div className="gn-git-empty flex flex-1 flex-col items-center justify-center p-6 text-center sm:p-8">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-gn-prompt-border/60 bg-gn-bg-highlight text-gn-cyan">
        <GitBranchIcon size={22} />
      </div>
      <div className="mt-3.5 text-[15px] font-semibold text-gn-fg">
        {unavailable ?? '当前目录不是 git 仓库'}
      </div>
      {!readOnly && target.cwd && (
        <div className="mt-2 max-w-full truncate rounded-md border border-gn-prompt-border/50 bg-gn-bg-base px-2.5 py-1 font-mono text-[11.5px] text-gn-muted">
          {target.cwd}
        </div>
      )}
      {!readOnly && statusError && (
        <div className="mt-2 font-mono text-[11px] text-gn-gutter">{statusError}</div>
      )}
      <div className="mt-5 flex w-full max-w-xs flex-col items-stretch gap-2 sm:max-w-none sm:flex-row sm:items-center sm:justify-center sm:gap-2.5">
        {!readOnly && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              runOp('init', async () => {
                await transport.gitInit?.(target)
              })
            }
            className="inline-flex items-center justify-center gap-1.5 rounded-md border border-gn-green/40 bg-gn-green/15 px-4 py-2 text-[12.5px] font-medium text-gn-green transition-colors hover:bg-gn-green/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busyOp === 'init' ? <Spinner size={14} /> : <Plus size={14} />}
            初始化 Git 仓库
          </button>
        )}
        {(!readOnly || target.cwd) && (
          <button
            type="button"
            onClick={() => void refresh()}
            className="rounded-md border border-gn-prompt-border bg-gn-bg-base px-3.5 py-2 text-[12px] text-gn-fg transition-colors hover:bg-gn-bg-highlight"
          >
            重试
          </button>
        )}
      </div>
    </div>
  )
}
