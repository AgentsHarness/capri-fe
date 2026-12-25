import { usePane } from '../../hooks/usePane'
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Folder, FolderOpen, FolderPlus, GitFork, Laptop, X } from 'lucide-react'
import { baseCwd } from '../../format'
import { chooseRuntime, currentRuntime, hostDisconnected, hostRuntimes, newRuntime } from '../../store/chat/runtimes'
import { useHostDisplay } from '../../hooks/useHostDisplay'
import { workspaceCan, workspaceScope } from '../../store/chat/workspace'
import { repoNameFromCwd } from '../../store/historyGroups'
import { useCodexTheme } from '../../store/theme'
import { recentWorkspaceDirs } from '../../store/workspaceDirs'
import { AgentIcon } from '../ui/AgentIcon'
import { ChipDropdown } from '../ui/ChipDropdown'
import { deferredPanel } from '../panels/DeferredPanel'
import { useWorktreeGate } from './useWorktreeGate'

const DirectoryPickerDeferred = deferredPanel(() => import('./DirectoryPickerModal'))

/** 两个入口共用一份草稿。切换 Agent 只更新草稿，发送时才创建会话。 */
export function DraftHeading() {
  const { useChatStore } = usePane()
  const codexTheme = useCodexTheme()
  const scope = useChatStore(workspaceScope)
  const { runtimeId, runtimes } = useHostDisplay({
    runtimeId: useChatStore(newRuntime), runtimes: useChatStore(hostRuntimes),
  })
  const locked = useChatStore(s => hostDisconnected(s) || s.emptyWorktreeBusy || s.newSessionPending)
  const agents = runtimes?.filter(item => item.available)
  return (
    <div className="gn-draft-heading flex flex-auto flex-col items-center justify-center gap-5 px-4 py-5 text-center font-ui sm:gap-6">
      <div role="group" aria-label="选择 Agent"
        className={codexTheme
          ? 'flex flex-wrap items-center justify-center gap-2 sm:gap-3'
          : 'gn-draft-agents flex max-w-full flex-wrap items-center justify-center'}
      >
        {agents?.map(agent => (
          <button
            key={agent.id}
            type="button"
            title={agent.name || agent.id}
            aria-label={agent.name || agent.id}
            aria-pressed={runtimeId === agent.id}
            disabled={locked}
            onClick={() => {
              if (runtimeId !== agent.id) useChatStore.setState(state => chooseRuntime(state, agent.id))
            }}
            className={codexTheme
              ? 'inline-flex size-12 items-center justify-center rounded-2xl text-gn-fg opacity-35 transition hover:bg-gn-bg-highlight hover:opacity-80 aria-pressed:bg-gn-bg-highlight aria-pressed:opacity-100 sm:size-14 [&>span]:text-current'
              : 'inline-flex min-h-9 min-w-0 items-center justify-center gap-1.5 border-b border-gn-prompt-border px-3 font-mono text-xs text-gn-fg2 transition-colors hover:bg-gn-bg-highlight aria-pressed:border-gn-cyan aria-pressed:text-gn-cyan disabled:opacity-50 [&>span]:text-current'}
          >
            <AgentIcon id={agent.id} size={codexTheme ? 34 : 14} />
            {!codexTheme && <span className="truncate">{agent.name || agent.id}</span>}
          </button>
        ))}
        {!agents?.length && <span className="text-sm text-gn-muted">{agents ? '暂无可用 Agent' : '正在连接 Host…'}</span>}
      </div>
      <DirectoryMenu key={scope} heading />
      {agents?.some(item => item.id === runtimeId && item.capabilities.permissions === false) && (
        <p className="text-xs text-gn-muted">当前 Agent 未启用工具审批</p>
      )}
    </div>
  )
}

/** 输入框上沿的 Host 和工作目录。 */
export function EmptyStatePicker() {
  const { useChatStore } = usePane()
  const host = useChatStore(s => s.hostName || s.hostId || s.selectedHostId || 'Host')
  const scope = useChatStore(workspaceScope)
  const additional = useHostDisplay(useChatStore(s => !!s.emptyCwd && workspaceCan(s, 'dirs') &&
    currentRuntime(s)?.capabilities.additionalDirectories === true))
  const worktree = useHostDisplay(useChatStore(s => !!s.emptyCwd?.trim() && workspaceCan(s, 'worktree')))
  return (
    <div className="gn-draft-workspace flex flex-wrap items-center gap-x-2 py-1 font-ui text-gn-fg2">
      <span className="inline-flex min-h-8 min-w-0 max-w-[36%] items-center gap-1.5 pl-1" title={host}>
        <Laptop size={16} className="shrink-0" aria-hidden />
        <span className="truncate">{host}</span>
      </span>
      <div className="flex min-w-0 flex-1">
        <DirectoryMenu key={scope} />
      </div>
      {additional && <AdditionalDirectories key={'dirs-' + scope} />}
      {worktree && <DraftWorktree />}
    </div>
  )
}

function AdditionalDirectories() {
  const { useChatStore } = usePane()
  const scope = useChatStore(workspaceScope)
  const cwd = useChatStore(s => s.emptyCwd)
  const dirs = useChatStore(s => s.draftDirectories) ?? []
  const locked = useChatStore(s => hostDisconnected(s) || s.emptyWorktreeBusy || s.newSessionPending)
  const canCreate = useChatStore(s => workspaceCan(s, 'mkdir'))
  const [open, setOpen] = useState(false)
  const add = (dir: string) => {
    const state = useChatStore.getState()
    if (workspaceScope(state) !== scope || state.newSessionPending || state.emptyWorktreeBusy || dir === cwd || dirs.includes(dir)) return
    useChatStore.setState({ draftDirectories: [...dirs, dir] })
  }
  return <>
    {dirs.map(dir => (
      <button key={dir} type="button" disabled={locked} title={dir} aria-label={`移除附加目录 ${dir}`}
        className="inline-flex min-h-8 min-w-0 max-w-[40%] items-center gap-1 rounded-lg px-1.5 hover:bg-gn-bg-highlight"
        onClick={() => useChatStore.setState({ draftDirectories: dirs.filter(item => item !== dir) })}>
        <Folder size={14} className="shrink-0" aria-hidden />
        <span className="truncate">{baseCwd(dir)}</span>
        <X size={12} className="shrink-0 text-gn-muted" aria-hidden />
      </button>
    ))}
    <button type="button" title="添加附加目录" aria-label="添加附加目录" aria-haspopup="dialog" disabled={locked}
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg hover:bg-gn-bg-highlight disabled:opacity-60"
      onClick={() => setOpen(true)}>
      <FolderPlus size={16} aria-hidden />
    </button>
    {open && !locked && (
      <DirectoryPickerDeferred onClose={() => setOpen(false)}>
        {({ DirectoryPickerModal }) => (
          <DirectoryPickerModal open title="添加附加目录" initial={cwd} canCreate={canCreate}
            onClose={() => setOpen(false)} onPick={add} />
        )}
      </DirectoryPickerDeferred>
    )}
  </>
}

/** 标题中的目录名与输入框上的文件夹都能打开最近目录或浏览 Host。 */
function DirectoryMenu({ heading = false }: { heading?: boolean }) {
  const { useChatStore } = usePane()
  const currentDir = useChatStore(s => s.emptyCwd?.trim() ? s.emptyCwd : undefined)
  const setEmptyCwd = useChatStore(s => s.setEmptyCwd)
  const locked = useChatStore(s => hostDisconnected(s) || s.emptyWorktreeBusy || s.newSessionPending)
  const canBrowse = useChatStore(s => workspaceCan(s, 'dirs'))
  const canCreate = useChatStore(s => workspaceCan(s, 'mkdir'))
  const workspaces = useChatStore(s => s.workspaces)
  const sessions = useChatStore(s => s.sessions)
  const [picking, setPicking] = useState(false)
  const [cwdOpen, setCwdOpen] = useState(false)
  const cwdRef = useRef<HTMLButtonElement>(null)
  const dirOptions = recentWorkspaceDirs(workspaces, sessions)
  const hasDir = !!currentDir
  const pickDir = (dir: string) => {
    if (currentDir !== dir) setEmptyCwd(dir)
    setCwdOpen(false)
  }
  const openPicker = () => {
    setCwdOpen(false)
    setPicking(true)
  }
  const trigger = (
    <button
      ref={cwdRef}
      type="button"
      disabled={!canBrowse || locked}
      aria-label={hasDir ? (heading ? '更换目录' : `工作目录：${currentDir}`) : '选择工作目录'}
      title={hasDir ? currentDir : '请先选择工作目录'}
      onClick={() => dirOptions.length ? setCwdOpen(v => !v) : openPicker()}
      aria-expanded={dirOptions.length ? cwdOpen : undefined}
      aria-haspopup={dirOptions.length ? 'menu' : 'dialog'}
      className={heading
        ? 'mx-1 max-w-[min(52%,24rem)] truncate align-bottom underline decoration-gn-muted/60 decoration-dotted decoration-1 underline-offset-4 hover:decoration-gn-fg'
        : 'inline-flex min-h-8 min-w-0 max-w-full items-center gap-1.5 rounded-lg px-1.5 transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg disabled:opacity-60'}
    >
      {!heading && <Folder size={15} className="shrink-0" aria-hidden />}
      <span className="truncate">{hasDir ? baseCwd(currentDir) : '选择工作目录'}</span>
      {!heading && <ChevronDown size={12} className="shrink-0 text-gn-muted" aria-hidden />}
    </button>
  )
  return (
    <>
      {heading ? (
        <h2 className="max-w-full text-balance text-[21px] font-normal leading-snug tracking-tight text-gn-fg sm:text-[28px]">
          {hasDir ? <>我们应该在{trigger}中做些什么？</> : '我们要构建什么？'}
        </h2>
      ) : trigger}
      <ChipDropdown
        open={cwdOpen && canBrowse && !locked}
        onClose={() => setCwdOpen(false)}
        widthClass="w-80"
        anchorRef={cwdRef}
        footer={
          <button
            type="button"
            role="menuitem"
            onClick={openPicker}
            className="flex w-full min-h-8 items-center gap-2 px-3 py-1.5 text-left text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
            title="浏览宿主上的其他目录"
          >
            <FolderPlus size={12} className="shrink-0" aria-hidden />
            <span className="text-[12px]">选择其他目录…</span>
          </button>
        }
      >
        {dirOptions.map((dir) => {
          const active = dir === currentDir
          return (
            <button
              key={dir}
              type="button"
              role="menuitem"
              onClick={() => pickDir(dir)}
              title={dir}
              className={`flex w-full min-h-8 items-center gap-2 px-3 py-1.5 text-left hover:bg-gn-bg-highlight ${
                active ? 'text-gn-cyan' : 'text-gn-muted hover:text-gn-fg'
              }`}
            >
              <FolderOpen size={12} className="shrink-0" aria-hidden />
              {/* 两行：上行是侧边栏的短名，下行是完整路径。单行截断时
                  长路径只剩尾部，看不出是哪个仓库；两行既认得出名字，
                  又能核对路径（路径本身过长仍按尾部省略）。 */}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px]">{repoNameFromCwd(dir)}</span>
                <span className="block truncate font-mono text-[10px] text-gn-gutter">
                  {dir}
                </span>
              </span>
              {active && <Check size={12} className="shrink-0 text-gn-cyan" aria-hidden />}
            </button>
          )
        })}
      </ChipDropdown>
      {picking && canBrowse && !locked && (
        <DirectoryPickerDeferred onClose={() => setPicking(false)}>
          {({ DirectoryPickerModal }) => (
            <DirectoryPickerModal
              canCreate={canCreate}
              open
              initial={currentDir}
              onClose={() => setPicking(false)}
              onPick={pickDir}
            />
          )}
        </DirectoryPickerDeferred>
      )}
    </>
  )
}

function DraftWorktree() {
  const { useChatStore } = usePane()
  const cwd = useChatStore(s => s.emptyCwd)
  const enabled = useChatStore(s => s.emptyWorktree === true)
  const setEnabled = useChatStore(s => s.setEmptyWorktree)
  const label = useChatStore(s => s.emptyWorktreeLabel ?? '')
  const setLabel = useChatStore(s => s.setEmptyWorktreeLabel)
  const busy = useChatStore(s => s.emptyWorktreeBusy || s.newSessionPending)
  const gate = useWorktreeGate(cwd)
  const ready = useHostDisplay(gate.status === 'ready')
  const disconnected = useChatStore(hostDisconnected)
  useEffect(() => {
    if (enabled && gate.status === 'not-repo') setEnabled(false)
  }, [enabled, gate.status, setEnabled])

  const action = enabled ? '关闭 Worktree' : '使用 Worktree'
  return (
    <>
      <button
        type="button"
        disabled={!ready || busy || disconnected}
        aria-label={action}
        aria-pressed={enabled}
        onClick={() => setEnabled(!enabled)}
        title={gate.status === 'not-repo' ? gate.reason : enabled ? '关闭 Worktree' : '发送首条消息时创建 git worktree'}
        className="inline-flex min-h-8 items-center gap-1.5 rounded-lg px-1.5 text-xs text-gn-muted hover:bg-gn-bg-highlight aria-pressed:text-gn-cyan disabled:opacity-50"
      >
        <GitFork size={15} aria-hidden />
        {ready && <span className="hidden sm:inline">{action}</span>}
      </button>
      {enabled && ready && (
        <label className="flex w-full items-center gap-2 px-1 py-1 text-xs text-gn-muted">
          {busy ? '正在创建 worktree…' : 'Worktree 名称'}
          <input
            value={label}
            onChange={e => setLabel(e.target.value)}
            disabled={busy || disconnected}
            spellCheck={false}
            placeholder="可选，留空自动命名"
            aria-label="worktree 名称"
            maxLength={100}
            className="min-w-0 flex-1 rounded-md bg-gn-bg-base px-2 py-1 font-mono text-gn-fg placeholder:text-gn-gutter"
          />
        </label>
      )}
    </>
  )
}
