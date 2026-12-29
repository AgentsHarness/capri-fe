import { usePane } from '../../../hooks/usePane'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, X } from 'lucide-react'
import type {
  GitBranch,
  GitFileChange,
  GitLogEntry,
  GitRepoStateData,
  GitStashItem,
} from '../../../api/types'
import type { WorkspaceGitStatus } from '../../../api/rpc/git'
import { workspaceCan, workspaceCwd, workspaceScope } from '../../../store/chat/workspace'
import { useCodexTheme } from '../../../store/theme'
import { useGitPreview } from './useGitPreview'
import { useArmedConfirm } from './useArmedConfirm'
import {
  CONFIRM_WINDOW_MS,
  stepListIndex,
  toRows,
  type ActiveTab,
  type ChangeFilter,
  type DiffHunkBlock,
  type StatusRow,
} from '../../../lib/gitPanel'
import { useSessionChanges } from './SessionChanges'
import { GitChangesTab } from './GitChangesTab'
import { GitLogTab } from './GitLogTab'
import { GitSyncTab } from './GitSyncTab'
import { GitPanelHeader } from './GitPanelHeader'
import { GitCommitFooter } from './GitCommitFooter'
import { GitNotRepoState } from './GitNotRepoState'
import { GitRepoStateBanner } from './GitRepoStateBanner'

export type { DiffHunkBlock } from '../../../lib/gitPanel'

/** 分支切换二次确认窗口（非破坏性操作，给足核对目标分支的时间）。 */
const BRANCH_CHECKOUT_CONFIRM_MS = 6000
/** 分支删除二次确认窗口。 */
const BRANCH_DELETE_CONFIRM_MS = 3000

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

type PanelProps = { open: boolean; onClose: () => void }

export function GitPanel(props: PanelProps) {
  const { useChatStore } = usePane()
  const scope = useChatStore(workspaceScope)
  const enabled = useChatStore((s) => workspaceCan(s, 'gitRead'))
  if (!enabled || !props.open) return null
  return <WorkspaceGitPanel key={scope} {...props} scope={scope} />
}

function WorkspaceGitPanel({ open, onClose, scope }: PanelProps & { scope: string }) {
  const { surface, transport, useChatStore } = usePane()
  const codexTheme = useCodexTheme()
  const readOnly = !useChatStore((s) => workspaceCan(s, 'gitWrite'))
  const syncAllowed = useChatStore((s) => workspaceCan(s, 'gitSync'))
  const cwd = useChatStore(workspaceCwd)
  const sessionId = useChatStore((s) => s.sessionId)
  const target = useMemo(() => ({ sessionId, cwd }), [sessionId, cwd])
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const current = useCallback(
    () => alive.current && workspaceScope(useChatStore.getState()) === scope,
    [useChatStore, scope],
  )
  const gitInfo = useChatStore((s) => s.gitInfo)

  const [activeTab, setActiveTab] = useState<ActiveTab>('changes')
  const { active: sessionChanges, refresh: refreshChanges, toggle, diff: sessionDiff } =
    useSessionChanges()
  const [changeFilter, setChangeFilter] = useState<ChangeFilter>('all')
  const [fileSearch, setFileSearch] = useState('')
  const [status, setStatus] = useState<WorkspaceGitStatus>()
  const [statusError, setStatusError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [statusSeq, setStatusSeq] = useState(0)

  // Branches
  const [branches, setBranches] = useState<GitBranch[]>([])
  const [branchesError, setBranchesError] = useState<string>()
  const [branchFilter, setBranchFilter] = useState('')
  const [branchesLoading, setBranchesLoading] = useState(false)
  const [newBranchName, setNewBranchName] = useState('')
  const [newBranchCheckout, setNewBranchCheckout] = useState(true)

  // Commit Log & Stashes
  const [commits, setCommits] = useState<GitLogEntry[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [logLoading, setLogLoading] = useState(false)
  const [logError, setLogError] = useState<string>()
  const [selectedCommitHash, setSelectedCommitHash] = useState<string>()
  const [commitFilter, setCommitFilter] = useState('')
  const [copiedHash, setCopiedHash] = useState(false)
  const [commitDiff, setCommitDiff] = useState<{
    loading: boolean
    files?: GitFileChange[]
    error?: string
  }>()
  const [stashes, setStashes] = useState<GitStashItem[]>([])
  const [stashLoading, setStashLoading] = useState(false)
  const [repoState, setRepoState] = useState<GitRepoStateData>()
  const [headCommit, setHeadCommit] = useState<GitLogEntry>()
  const [copiedHeadHash, setCopiedHeadHash] = useState(false)
  const [showUnpushed, setShowUnpushed] = useState(false)
  const [unpushed, setUnpushed] = useState<{
    loading: boolean
    commits?: GitLogEntry[]
    error?: string
  }>()
  const [openCommitFile, setOpenCommitFile] = useState<string>()

  // Selection & Diff
  const [selection, setSelection] = useState<StatusRow>()

  // Ops state
  const [busyOp, setBusyOp] = useState<string>()
  const [opError, setOpError] = useState<string>()
  const [commitMsg, setCommitMsg] = useState('')
  const [amend, setAmend] = useState(false)
  const discardConfirm = useArmedConfirm<string>(CONFIRM_WINDOW_MS)
  const checkoutConfirm = useArmedConfirm<string>(BRANCH_CHECKOUT_CONFIRM_MS)
  const deleteBranchConfirm = useArmedConfirm<string>(BRANCH_DELETE_CONFIRM_MS)
  const dropStashConfirm = useArmedConfirm<number>(CONFIRM_WINDOW_MS)

  const panelRef = useRef<HTMLDivElement>(null)
  const reqSeq = useRef(0)
  const branchReqSeq = useRef(0)
  const logSeq = useRef(0)
  const stashSeq = useRef(0)
  const stateSeq = useRef(0)
  const headSeq = useRef(0)
  const rangeSeq = useRef(0)
  const writing = useRef(false)

  const canManage =
    !readOnly && !!status && !status.unavailable && !status.subdirectory && !status.truncated
  const hasHead = !!status?.commit
  const canBrowseRefs = !!status && !status.unavailable
  const canSync = syncAllowed && canManage && hasHead && status.hasOrigin !== false

  const rows = useMemo(() => (status ? toRows(status) : []), [status])
  const stagedRows = useMemo(() => rows.filter((r) => r.status === 'staged'), [rows])
  const modifiedRows = useMemo(() => rows.filter((r) => r.status === 'modified'), [rows])
  const untrackedRows = useMemo(() => rows.filter((r) => r.status === 'untracked'), [rows])
  const unstagedRows = useMemo(() => rows.filter((r) => r.status !== 'staged'), [rows])

  const pathQuery = fileSearch.trim().toLowerCase()
  const matchesSearch = useCallback(
    (r: StatusRow) => !pathQuery || r.path.toLowerCase().includes(pathQuery),
    [pathQuery],
  )
  const visibleStagedRows = useMemo(
    () => (changeFilter === 'unstaged' ? [] : stagedRows.filter(matchesSearch)),
    [changeFilter, stagedRows, matchesSearch],
  )
  const visibleUnstagedRows = useMemo(
    () => (changeFilter === 'staged' ? [] : modifiedRows.filter(matchesSearch)),
    [changeFilter, modifiedRows, matchesSearch],
  )
  const visibleUntrackedRows = useMemo(
    () => (changeFilter === 'staged' ? [] : untrackedRows.filter(matchesSearch)),
    [changeFilter, untrackedRows, matchesSearch],
  )
  const visibleRows = useMemo(
    () => [...visibleStagedRows, ...visibleUnstagedRows, ...visibleUntrackedRows],
    [visibleStagedRows, visibleUnstagedRows, visibleUntrackedRows],
  )
  const visibleRowCount = visibleRows.length

  const selectedRow = useMemo(() => {
    if (!selection) return undefined
    const exact = visibleRows.find(
      (r) => r.path === selection.path && r.status === selection.status,
    )
    if (exact) return exact
    return visibleRows.find((r) => r.path === selection.path)
  }, [visibleRows, selection])
  const selectedPath = selectedRow?.path
  const diff = useGitPreview(open, selectedRow, cwd, sessionId, statusSeq)

  useEffect(() => {
    if (!selection) return
    if (!selectedRow) setSelection(undefined)
  }, [selection, selectedRow])

  const refresh = useCallback(async () => {
    if (!current()) return
    const seq = ++reqSeq.current
    rangeSeq.current++
    setUnpushed(undefined)
    setShowUnpushed(false)
    setLoading(true)
    setStatusError(undefined)
    try {
      if (!cwd) {
        setStatus({ staged: [], unstaged: [], unavailable: '请先选择工作目录' })
        return
      }
      const data = await transport.workspaceGitStatus({ cwd, sessionId })
      if (seq !== reqSeq.current) return
      setStatus(data)
      setStatusSeq((n) => n + 1)
    } catch (e) {
      if (seq !== reqSeq.current) return
      setStatus(undefined)
      setStatusError(e instanceof Error ? e.message : String(e))
    } finally {
      if (seq === reqSeq.current) setLoading(false)
    }
  }, [transport, cwd, sessionId, current])

  const refreshBranches = useCallback(async () => {
    if (!current() || !cwd) return
    const seq = ++branchReqSeq.current
    setBranchesLoading(true)
    setBranchesError(undefined)
    try {
      const data = await transport.gitBranches(target)
      if (seq !== branchReqSeq.current) return
      setBranches(data.branches ?? [])
    } catch (e) {
      if (seq !== branchReqSeq.current) return
      setBranches([])
      setBranchesError(e instanceof Error ? e.message : String(e))
    } finally {
      if (seq === branchReqSeq.current) setBranchesLoading(false)
    }
  }, [transport, current, cwd, target])

  const loadLog = useCallback(
    async (skip = 0) => {
      if (!current() || !cwd) return
      const seq = ++logSeq.current
      setLogLoading(true)
      setLogError(undefined)
      try {
        const res = await transport.gitLog({ ...target, maxCount: 30, ...(skip ? { skip } : {}) })
        if (seq !== logSeq.current) return
        setCommits((prev) => (skip ? [...prev, ...res.commits] : res.commits))
        setHasMore(!!res.hasMore)
      } catch (e) {
        if (seq === logSeq.current) setLogError(e instanceof Error ? e.message : String(e))
      } finally {
        if (seq === logSeq.current) setLogLoading(false)
      }
    },
    [transport, current, cwd, target],
  )
  const refreshLog = useCallback(() => loadLog(), [loadLog])

  const refreshStashes = useCallback(async () => {
    if (!current() || !cwd) return
    const seq = ++stashSeq.current
    setStashLoading(true)
    try {
      const res = await transport.gitStashList(target)
      if (seq === stashSeq.current) setStashes(res.stashes ?? [])
    } catch {
      if (seq === stashSeq.current) setStashes([])
    } finally {
      if (seq === stashSeq.current) setStashLoading(false)
    }
  }, [transport, current, cwd, target])

  const refreshRepoState = useCallback(async () => {
    if (!current() || !cwd) return
    const seq = ++stateSeq.current
    const state = await transport.gitRepoState(target).catch(() => undefined)
    if (seq === stateSeq.current) setRepoState(state)
  }, [transport, current, cwd, target])

  const refreshHead = useCallback(async () => {
    if (!current() || !cwd) return
    const seq = ++headSeq.current
    const res = await transport.gitLog({ ...target, maxCount: 1 }).catch(() => undefined)
    if (seq === headSeq.current) setHeadCommit(res?.commits?.[0])
  }, [transport, current, cwd, target])

  const refreshAll = useCallback(
    async (tab?: ActiveTab) => {
      if (!current()) return
      useChatStore.setState((s) => ({ workspaceGitRevision: (s.workspaceGitRevision ?? 0) + 1 }))
      const pending = [refresh()]
      if (cwd) {
        pending.push(refreshBranches(), refreshRepoState(), refreshHead())
        if (tab === 'log') pending.push(refreshLog())
        if (tab === 'sync') pending.push(refreshStashes())
      }
      await Promise.all(pending)
    },
    [useChatStore, current, cwd, refresh, refreshBranches, refreshRepoState, refreshHead, refreshLog, refreshStashes],
  )

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  useEffect(() => {
    if (activeTab === 'log') void refreshLog()
    if (activeTab === 'sync') void refreshStashes()
  }, [activeTab, refreshLog, refreshStashes])

  const refreshPanel = useCallback(() => {
    refreshChanges()
    return refreshAll(activeTab)
  }, [refreshAll, refreshChanges, activeTab])

  useEffect(() => {
    let timer: number | undefined
    const unsub = transport.onEvent((ev) => {
      if (ev.type !== 'sessions_changed' && ev.type !== 'git_head_changed') return
      if (ev.params?.sessionId && ev.params.sessionId !== sessionId) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void refreshPanel(), 250)
    })
    return () => {
      window.clearTimeout(timer)
      unsub()
    }
  }, [transport, refreshPanel, sessionId])

  const filteredBranches = useMemo(() => {
    const q = branchFilter.trim().toLowerCase()
    const list = q
      ? branches.filter(
          (b) => b.name.toLowerCase().includes(q) || b.upstream?.toLowerCase().includes(q),
        )
      : branches
    return [...list].sort((a, b) => Number(Boolean(b.current)) - Number(Boolean(a.current)))
  }, [branches, branchFilter])

  const filteredCommits = useMemo(() => {
    const q = commitFilter.trim().toLowerCase()
    if (!q) return commits
    return commits.filter(
      (c) =>
        c.message.toLowerCase().includes(q) ||
        c.author.toLowerCase().includes(q) ||
        c.shortHash.toLowerCase().includes(q) ||
        c.hash.toLowerCase().includes(q) ||
        (c.refs && c.refs.toLowerCase().includes(q)),
    )
  }, [commits, commitFilter])

  // Keyboard shortcuts: Esc closes sub-drawer or panel; ↑/↓ navigates file list or commit list.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (!surface.ownsKeys(e)) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (showUnpushed) setShowUnpushed(false)
        else onClose()
        return
      }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !isEditableTarget(e.target)) {
        const delta = e.key === 'ArrowDown' ? 1 : -1
        if (activeTab === 'changes' && !sessionChanges && visibleRows.length > 0) {
          e.preventDefault()
          const next = stepListIndex(selectedRow ? visibleRows.indexOf(selectedRow) : -1, visibleRows.length, delta)
          if (next >= 0) setSelection(visibleRows[next])
        } else if (activeTab === 'log' && filteredCommits.length > 0) {
          e.preventDefault()
          const idx = filteredCommits.findIndex((c) => c.hash === selectedCommitHash)
          const next = stepListIndex(idx, filteredCommits.length, delta)
          if (next >= 0) setSelectedCommitHash(filteredCommits[next].hash)
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    panelRef.current?.focus()
    return () => window.removeEventListener('keydown', onKey, true)
  }, [surface, open, onClose, showUnpushed, activeTab, sessionChanges, visibleRows, selectedRow, filteredCommits, selectedCommitHash])

  const selectedCommit = commits.find((c) => c.hash === selectedCommitHash)
  useEffect(() => {
    setOpenCommitFile(undefined)
    if (activeTab !== 'log' || !selectedCommit || !current()) {
      setCommitDiff(undefined)
      return
    }
    let active = true
    setCommitDiff({ loading: true })
    const { hash, parents } = selectedCommit
    const from = parents ? parents[0] ?? 'empty' : `${hash}^`
    void transport
      .gitDiffs({ ...target, from, to: hash })
      .then((res) => {
        if (active) setCommitDiff({ loading: false, files: res.files })
      })
      .catch((e) => {
        if (active)
          setCommitDiff({ loading: false, error: e instanceof Error ? e.message : String(e) })
      })
    return () => {
      active = false
    }
  }, [transport, activeTab, current, selectedCommit, target])

  const runOp = useCallback(
    async (label: string, fn: () => Promise<unknown>): Promise<boolean> => {
      if (readOnly || !cwd || !current() || writing.current) return false
      if (['fetch', 'pull', 'push'].includes(label) && !canSync) return false
      writing.current = true
      setBusyOp(label)
      setOpError(undefined)
      try {
        await fn()
        return current()
      } catch (e) {
        setOpError(`${label} 失败: ${e instanceof Error ? e.message : String(e)}`)
        return false
      } finally {
        if (current()) {
          await refreshPanel()
        } else if (workspaceScope(useChatStore.getState()) === scope) {
          useChatStore.setState((s) => ({
            workspaceGitRevision: (s.workspaceGitRevision ?? 0) + 1,
          }))
        }
        if (workspaceScope(useChatStore.getState()) === scope)
          void useChatStore.getState().refreshGitInfo?.()
        writing.current = false
        setBusyOp(undefined)
      }
    },
    [useChatStore, readOnly, current, cwd, canSync, refreshPanel, scope],
  )

  const onDiscardClick = (e: React.MouseEvent, row: StatusRow) => {
    e.stopPropagation()
    discardConfirm.trigger(row.path, () => {
      void runOp(`discard ${row.path}`, () =>
        transport.gitDiscard({
          ...target,
          paths: [row.path],
          ...(row.status === 'untracked' ? { includeUntracked: true } : {}),
        }),
      )
    })
  }

  const onCheckoutClick = (branch: GitBranch) => {
    if (branch.current) return
    deleteBranchConfirm.clear()
    checkoutConfirm.trigger(branch.name, () => {
      void runOp(`checkout ${branch.name}`, async () => {
        await transport.gitCheckout({ ...target, branch: branch.name })
      })
    })
  }

  const onDeleteBranchClick = (branch: GitBranch) => {
    if (branch.current) return
    checkoutConfirm.clear()
    deleteBranchConfirm.trigger(branch.name, () => {
      void runOp(`删除分支 ${branch.name}`, async () => {
        await transport.gitBranchDelete?.({ ...target, branch: branch.name, force: true })
      })
    })
  }

  const onDropStashClick = (stash: GitStashItem) => {
    dropStashConfirm.trigger(stash.index, () => {
      void runOp(`删除 ${stash.ref}`, async () => {
        await transport.gitStashDrop?.({ ...target, index: stash.ref })
      })
    })
  }

  const { clear: clearCheckoutConfirm } = checkoutConfirm
  const { clear: clearDeleteBranchConfirm } = deleteBranchConfirm
  useEffect(() => {
    if (activeTab !== 'sync') {
      clearCheckoutConfirm()
      clearDeleteBranchConfirm()
    }
  }, [activeTab, clearCheckoutConfirm, clearDeleteBranchConfirm])

  const onStashClick = () => {
    if (busyOp != null) return
    void runOp('stash', async () => {
      await transport.gitStash(target)
    })
  }

  const toggleUnpushed = () => {
    const next = !showUnpushed
    setShowUnpushed(next)
    if (!next) return
    setUnpushed({ loading: true })
    const seq = ++rangeSeq.current
    void transport
      .gitLog({ ...target, range: '@{upstream}..HEAD', maxCount: 50 })
      .then((res) => {
        if (seq === rangeSeq.current) setUnpushed({ loading: false, commits: res.commits })
      })
      .catch((e) => {
        if (seq === rangeSeq.current)
          setUnpushed({ loading: false, error: e instanceof Error ? e.message : String(e) })
      })
  }

  const onQuickPush = () => {
    void runOp('push', () => transport.gitPush?.(target) ?? Promise.resolve())
  }

  const onSelectUnpushedCommit = (hash: string) => {
    setShowUnpushed(false)
    setActiveTab('log')
    setSelectedCommitHash(hash)
  }

  const onStageAll = () => {
    const un = unstagedRows.map((r) => r.path)
    if (un.length === 0) return
    void runOp('stage all', () => transport.gitStage({ ...target, paths: un }))
  }

  const onUnstageAll = () => {
    const st = stagedRows.map((r) => r.path)
    if (st.length === 0) return
    void runOp('unstage all', () => transport.gitUnstage({ ...target, paths: st }))
  }

  const onStageGroup = (label: string, paths: string[]) => {
    if (paths.length === 0) return
    void runOp(label, () => transport.gitStage({ ...target, paths }))
  }

  const onCommitAndPush = async () => {
    const msg = commitMsg.trim()
    if (!msg || busyOp != null) return
    const ok = await runOp('commit', () =>
      transport.gitCommit({
        ...target,
        message: msg,
        ...(amend ? { amend: true } : {}),
      }),
    )
    if (ok && current() && canSync) {
      setCommitMsg('')
      await runOp('push', () => transport.gitPush?.(target) ?? Promise.resolve())
    }
  }

  const onStageHunk = (block: DiffHunkBlock) => {
    const patch = diff?.file?.patch
    if (!cwd || !selectedPath || !patch || diff?.note) return
    void runOp(`stage hunk ${selectedPath} ${block.header}`, () =>
      transport.gitStageHunk({ cwd, sessionId, path: selectedPath, patch, hunk: block.header }),
    )
  }

  if (!open) return null

  const branch = status?.branch ?? (readOnly ? undefined : gitInfo?.branch)
  const notRepo =
    status?.unavailable ||
    /not a git repository/i.test(statusError ?? '') ||
    /could not find repository/i.test(statusError ?? '') ||
    /notgitrepo/i.test(statusError ?? '')
  const busy = busyOp != null
  const canCommit =
    Boolean(commitMsg.trim()) &&
    !busy &&
    (!amend || !!status?.commit) &&
    (amend || stagedRows.length > 0)

  return (
    <div
      className="fixed inset-0 z-50 flex items-stretch justify-center gn-modal-dim p-0 sm:items-start sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="git"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className={`flex h-[100cqh] w-full max-w-[1100px] flex-col overflow-hidden rounded-none border-0 border-gn-prompt-border bg-gn-bg-dark text-gn-fg gn-modal-panel outline-none pb-[env(safe-area-inset-bottom)] sm:my-auto sm:h-[min(88cqh,860px)] sm:border ${
          codexTheme ? 'shadow-2xl sm:rounded-2xl' : 'shadow-none sm:rounded-[5px]'
        }`}
      >
        <GitPanelHeader
          canBrowseRefs={canBrowseRefs}
          canQueryRange
          canSync={canSync}
          readOnly={readOnly || (sessionChanges && activeTab === 'changes')}
          onClose={onClose}
          notRepo={Boolean(notRepo)}
          branch={branch}
          status={status}
          headCommit={headCommit}
          copiedHeadHash={copiedHeadHash}
          setCopiedHeadHash={setCopiedHeadHash}
          activeTab={activeTab}
          rowCount={rows.length}
          busyOp={busyOp}
          loading={loading}
          busy={busy}
          setActiveTab={setActiveTab}
          refresh={refreshPanel}
          onQuickPush={onQuickPush}
          onSelectUnpushedCommit={onSelectUnpushedCommit}
          showUnpushed={showUnpushed}
          toggleUnpushed={toggleUnpushed}
          unpushed={unpushed}
        />

        {(opError || (!notRepo && statusError && status)) && (
          <div className="flex shrink-0 items-center gap-2 border-b border-gn-red/30 bg-gn-diff-del-bg/45 px-3 py-1.5 font-mono text-[11px] text-gn-red sm:px-4">
            <AlertCircle size={13} className="shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 break-words">{opError ?? statusError}</span>
            {opError && (
              <button
                type="button"
                onClick={() => setOpError(undefined)}
                aria-label="关闭错误提示"
                className="shrink-0 rounded-md p-0.5 text-gn-red/80 hover:bg-gn-diff-del-bg hover:text-gn-red"
              >
                <X size={12} />
              </button>
            )}
          </div>
        )}

        {!notRepo && repoState && <GitRepoStateBanner repoState={repoState} />}

        {notRepo ? (
          <GitNotRepoState
            readOnly={readOnly || !cwd || !status?.canInit}
            unavailable={status?.unavailable}
            target={target}
            statusError={statusError}
            busy={busy}
            busyOp={busyOp}
            runOp={runOp}
            refresh={refreshPanel}
          />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            {activeTab === 'changes' && toggle}
            {activeTab === 'changes' && sessionDiff}
            {activeTab === 'changes' && !sessionChanges && (
              <GitChangesTab
                readOnly={readOnly}
                truncated={status?.truncated}
                statusError={statusError}
                status={status}
                loading={loading}
                refresh={refreshPanel}
                rows={rows}
                stagedRows={stagedRows}
                unstagedRows={unstagedRows}
                visibleStagedRows={visibleStagedRows}
                visibleUnstagedRows={visibleUnstagedRows}
                visibleUntrackedRows={visibleUntrackedRows}
                visibleRowCount={visibleRowCount}
                changeFilter={changeFilter}
                setChangeFilter={setChangeFilter}
                fileSearch={fileSearch}
                setFileSearch={setFileSearch}
                setSelection={setSelection}
                selectedRow={selectedRow}
                armedDiscardPath={discardConfirm.armedValue}
                busy={busy}
                busyOp={busyOp}
                diff={diff}
                target={target}
                runOp={runOp}
                onStageAll={onStageAll}
                onUnstageAll={onUnstageAll}
                onStageGroup={onStageGroup}
                onDiscardClick={onDiscardClick}
                onStageHunk={onStageHunk}
              />
            )}

            {activeTab === 'log' && (
              <GitLogTab
                commits={commits}
                filteredCommits={filteredCommits}
                logLoading={logLoading}
                logError={logError}
                commitFilter={commitFilter}
                setCommitFilter={setCommitFilter}
                refreshLog={refreshLog}
                loadMore={hasMore ? () => void loadLog(commits.length) : undefined}
                selectedCommit={selectedCommit}
                setSelectedCommitHash={setSelectedCommitHash}
                copiedHash={copiedHash}
                setCopiedHash={setCopiedHash}
                commitDiff={commitDiff}
                openCommitFile={openCommitFile}
                setOpenCommitFile={setOpenCommitFile}
              />
            )}

            {canBrowseRefs && activeTab === 'sync' && (
              <GitSyncTab
                canManage={canManage && hasHead}
                canSync={canSync}
                status={status}
                branches={branches}
                branchesError={branchesError}
                branchFilter={branchFilter}
                setBranchFilter={setBranchFilter}
                branchesLoading={branchesLoading}
                newBranchName={newBranchName}
                setNewBranchName={setNewBranchName}
                newBranchCheckout={newBranchCheckout}
                setNewBranchCheckout={setNewBranchCheckout}
                filteredBranches={filteredBranches}
                armedCheckoutBranch={checkoutConfirm.armedValue}
                onCheckoutClick={onCheckoutClick}
                armedDeleteBranch={deleteBranchConfirm.armedValue}
                onDeleteBranchClick={onDeleteBranchClick}
                stashes={stashes}
                stashLoading={stashLoading}
                armedDropStashIndex={dropStashConfirm.armedValue}
                onDropStashClick={onDropStashClick}
                hasChanges={rows.length > 0}
                onStashClick={onStashClick}
                busy={busy}
                busyOp={busyOp}
                target={target}
                runOp={runOp}
              />
            )}
          </div>
        )}

        {canManage && !!cwd && !notRepo && !sessionChanges && activeTab === 'changes' && (
          <GitCommitFooter
            hasHead={hasHead}
            canSync={canSync}
            selectedPath={selectedPath}
            commitMsg={commitMsg}
            setCommitMsg={setCommitMsg}
            amend={amend}
            setAmend={setAmend}
            canCommit={canCommit}
            busy={busy}
            busyOp={busyOp}
            target={target}
            stagedCount={stagedRows.length}
            totalChanges={rows.length}
            onCommitAndPush={onCommitAndPush}
            onStashClick={onStashClick}
            runOp={runOp}
          />
        )}
      </div>
    </div>
  )
}
