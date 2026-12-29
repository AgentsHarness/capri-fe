import { useEffect, useRef } from 'react'
import { usePane } from '../../../hooks/usePane'
import { Archive, ArrowUp, Check } from 'lucide-react'
import { Spinner } from '../../ui/Spinner'

type GitCommitFooterProps = {
  selectedPath?: string
  commitMsg: string
  setCommitMsg: (value: string) => void
  amend: boolean
  setAmend: (value: boolean) => void
  canCommit: boolean
  busy: boolean
  busyOp?: string
  canSync: boolean
  hasHead: boolean
  target: import('../../../api/rpc/git').GitTarget
  stagedCount: number
  totalChanges: number
  onCommitAndPush: () => Promise<void>
  onStashClick: () => void
  runOp: (label: string, fn: () => Promise<unknown>) => Promise<boolean>
}

/** 变更 tab 底部提交栏：支持多行提交信息、修订上次提交、提交、提交并推送与贮藏。 */
export function GitCommitFooter({
  selectedPath,
  commitMsg,
  setCommitMsg,
  amend,
  setAmend,
  canCommit,
  busy,
  busyOp,
  canSync,
  hasHead,
  target,
  stagedCount,
  totalChanges,
  onCommitAndPush,
  onStashClick,
  runOp,
}: GitCommitFooterProps) {
  const { transport } = usePane()
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 108)}px`
  }, [commitMsg])

  const submitCommit = () => {
    if (!canCommit) return
    const msg = commitMsg.trim()
    void runOp('commit', () =>
      transport.gitCommit({
        ...target,
        message: msg,
        ...(amend ? { amend: true } : {}),
      }),
    ).then((ok) => {
      if (ok) setCommitMsg('')
    })
  }

  const commitPushSpinning = busyOp === 'commit' || busyOp === 'push'
  const commitLabel = amend ? '修订提交' : stagedCount > 0 ? `提交 (${stagedCount})` : '提交'

  return (
    <footer
      className={`gn-modal-footer flex-col gap-2 bg-gn-bg-base px-3 py-2.5 sm:px-4 ${
        selectedPath ? 'hidden sm:flex' : 'flex'
      }`}
    >
      <div className="flex flex-col gap-2 md:flex-row md:items-end">
        <textarea
          ref={textareaRef}
          rows={1}
          value={commitMsg}
          onChange={(e) => setCommitMsg(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter' && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              submitCommit()
            }
          }}
          placeholder="提交信息（Enter 提交，Shift+Enter 换行）"
          className="min-h-8 max-h-28 w-full min-w-0 flex-1 resize-none overflow-y-auto rounded-md border border-gn-prompt-border bg-gn-bg-dark px-2.5 py-1.5 text-[12px] leading-snug text-gn-fg outline-none placeholder:text-gn-muted/75 focus:border-gn-green/60 md:w-auto"
        />

        <div className="flex flex-wrap items-center gap-1.5 md:shrink-0">
          <label
            className={`flex h-8 shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-md border px-2 text-[11.5px] transition-colors ${
              amend
                ? 'border-gn-yellow/40 bg-gn-yellow/10 text-gn-yellow'
                : 'border-transparent text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg'
            } ${!hasHead ? 'cursor-not-allowed opacity-40' : ''}`}
            title="git commit --amend"
          >
            <input
              type="checkbox"
              checked={amend}
              disabled={!hasHead}
              onChange={(e) => setAmend(e.target.checked)}
              className="accent-gn-green"
            />
            修订上次
          </label>

          <button
            type="button"
            disabled={!canCommit}
            onClick={submitCommit}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-gn-green/40 bg-gn-green/15 px-3 text-[12px] font-medium text-gn-green transition-colors hover:bg-gn-green/25 disabled:cursor-not-allowed disabled:opacity-40"
            title={
              stagedCount === 0 && !amend
                ? '请先暂存文件，或勾选修订上次'
                : '提交暂存区更改'
            }
          >
            {busyOp === 'commit' ? <Spinner size={12} /> : <Check size={12} />}
            {commitLabel}
          </button>

          {canSync && (
            <button
              type="button"
              disabled={!canCommit}
              onClick={onCommitAndPush}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-gn-prompt-border bg-gn-bg-base px-2.5 text-[12px] text-gn-fg transition-colors hover:bg-gn-bg-highlight disabled:cursor-not-allowed disabled:opacity-40"
              title="提交并推送到远端"
            >
              {commitPushSpinning ? <Spinner size={12} /> : <ArrowUp size={12} />}
              <span className="sm:hidden">推送</span>
              <span className="hidden sm:inline">提交并推送</span>
            </button>
          )}

          <button
            type="button"
            disabled={busy || !hasHead || totalChanges === 0}
            onClick={onStashClick}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-gn-prompt-border bg-gn-bg-base px-2.5 text-[12px] text-gn-muted transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg disabled:cursor-not-allowed disabled:opacity-40"
            title="git stash — 贮藏当前全部未提交更改"
          >
            {busyOp === 'stash' ? <Spinner size={12} /> : <Archive size={12} />}
            贮藏
          </button>
        </div>
      </div>
    </footer>
  )
}
