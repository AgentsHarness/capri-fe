import { memo, type RefObject } from 'react'
import { Check, Circle, CircleCheck, MoreVertical, Pin } from 'lucide-react'
import { usePane } from '../../hooks/usePane'
import { sessionGroupKey, sanitizeTitle } from '../../store/historyGroups'
import type { SessionRow } from '../../store/chat/sessionRows'
import { AgentIcon } from '../ui/AgentIcon'
import { SessionStateIcon } from './SessionStateIcon'
import { stateLabel } from '../../hooks/sessionState'
import { sessionMenuAnchor } from './sessionListShared'

type MenuAnchor = { x: number; y: number; flipY: number }

type SessionRowViewProps = {
  s: SessionRow
  active: boolean
  completed: boolean
  pinned: boolean
  todoState: 'todo' | 'completed' | undefined
  historyLoading: boolean
  codex: boolean
  agentId: string
  agentName: string | undefined
  renamingId: string | null
  renameText: string
  setRenameText: (text: string) => void
  renameInputRef: RefObject<HTMLInputElement | null>
  commitRename: (s: SessionRow, draft: string) => void
  cancelRename: () => void
  onOpenMenu: (
    target: { kind: 'row'; row: SessionRow } | { kind: 'group'; cwd: string },
    anchor: MenuAnchor,
  ) => void
}

/** 单个会话行：状态列 / 置顶待办徽标 / 行内重命名。 */
export const SessionRowView = memo(function SessionRowView({
  s,
  active,
  completed,
  pinned,
  todoState,
  historyLoading,
  codex,
  agentId,
  agentName,
  renamingId,
  renameText,
  setRenameText,
  renameInputRef,
  commitRename,
  cancelRename,
  onOpenMenu,
}: SessionRowViewProps) {
  const { useChatStore } = usePane()
  const key = sessionGroupKey(s, active ? s.sessionId : undefined)
  const liveStatus = key === 'active' || key === 'awaiting'
  const markIcons = (
    <>
      {pinned && (
        <span
          className="shrink-0 text-gn-yellow"
          title="已置顶此会话"
          aria-label="已置顶"
        >
          <Pin size={12} strokeWidth={2.5} />
        </span>
      )}
      {todoState === 'todo' && (
        <span
          className="shrink-0 text-gn-yellow"
          title="待办：还有事没做完"
          aria-label="待办"
        >
          <Circle size={12} strokeWidth={2.5} />
        </span>
      )}
      {todoState === 'completed' && (
        <span
          className="shrink-0 text-gn-green"
          title="待办已完成"
          aria-label="已完成"
        >
          <CircleCheck size={12} strokeWidth={2.5} />
        </span>
      )}
    </>
  )
  const stateInLeading = liveStatus || completed
  const renaming = renamingId === s.sessionId
  const openSession = () => {
    const st = useChatStore.getState()
    if (!st.historyLoading) void st.continueSession(s.sessionId, s.cwd || '')
  }

  return (
    <div
      data-hkey={s.sessionId}
      aria-current={active ? 'page' : undefined}
      role="button"
      tabIndex={0}
      aria-disabled={historyLoading}
      onClick={openSession}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onOpenMenu(
          { kind: 'row', row: s },
          { x: e.clientX, y: e.clientY, flipY: e.clientY },
        )
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          openSession()
        }
      }}
      className={`group flex w-full cursor-pointer select-none items-center gap-2 px-3 py-2 text-left hover:bg-gn-bg-highlight ${active ? 'bg-gn-bg-highlight' : ''}`}
      title={`${s.title || 'New Chat'} · ${stateLabel(key)}${s.cwd ? ` · ${s.cwd}` : ''}${codex && s.lastTurnSummary ? `\n${s.lastTurnSummary}` : ''}`}
    >
      {stateInLeading ? (
        liveStatus ? (
          <SessionStateIcon state={key} pending={key === 'awaiting'} sessionId={s.sessionId} />
        ) : (
          <span
            className="inline-flex w-[1.25em] shrink-0 items-center justify-center text-gn-green"
            title="该会话已完成，等待查看"
            aria-label="已完成待查看"
          >
            <Check size={12} strokeWidth={2.5} />
          </span>
        )
      ) : (
        <span className="inline-flex min-w-[1.25em] shrink-0 items-center justify-center gap-0.5">
          {markIcons}
        </span>
      )}
      <span className="min-w-0 flex-1">
        {renaming ? (
          <input
            ref={renameInputRef}
            value={renameText}
            onChange={(e) => setRenameText(sanitizeTitle(e.target.value))}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') {
                e.preventDefault()
                void commitRename(s, renameText)
              } else if (e.key === 'Escape') {
                e.preventDefault()
                cancelRename()
              }
            }}
            onBlur={() => cancelRename()}
            maxLength={100}
            className="w-full rounded border border-gn-cyan/60 bg-gn-bg-dark px-1 py-0 text-[12px] text-gn-fg outline-none"
            aria-label="重命名会话"
          />
        ) : (
          <span className="flex min-w-0 items-center gap-1">
            {stateInLeading ? markIcons : null}
            {agentId && <AgentIcon id={agentId} standalone name={agentName} />}
            <span
              className={`gn-session-name block min-w-0 flex-1 truncate text-[12px] ${s.title ? (active ? 'text-gn-cyan' : 'text-gn-fg') : 'text-gn-muted'}`}
            >
              {s.title || 'New Chat'}
            </span>
          </span>
        )}
        {!codex && s.lastTurnSummary && (
          <span
            className="block truncate font-mono text-[10px] text-gn-muted"
            title={s.lastTurnSummary}
          >
            {s.lastTurnSummary}
          </span>
        )}
      </span>
      {((s.bgRunning ?? 0) > 0) && (
        <span
          className="shrink-0 rounded border border-gn-gutter/70 px-1 font-mono text-[9px] leading-[13px] text-gn-muted"
          title={typeof s.bgCount === 'number'
            ? `该会话有 ${s.bgRunning} 个仍在运行的后台任务（历史共 ${s.bgCount} 个）`
            : `该会话有 ${s.bgRunning} 个仍在运行的后台任务`}
        >
          bg
        </span>
      )}
      {!s.title && (
        <span
          className="shrink-0 font-mono text-[10px] leading-none text-gn-muted"
          title={`会话 ID 前缀：${s.sessionId}`}
        >
          {s.sessionId.slice(0, 12)}
        </span>
      )}
      {active && !codex && (
        <span className="shrink-0 text-[11px] text-gn-cyan">当前</span>
      )}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onOpenMenu(
            { kind: 'row', row: s },
            sessionMenuAnchor(e.currentTarget, codex),
          )
        }}
        className="gn-history-more flex shrink-0 items-center justify-center rounded px-1 text-gn-muted hover:text-gn-fg lg:hidden"
        title="更多操作"
        aria-label="更多操作"
      >
        <MoreVertical size={13} strokeWidth={2.5} />
      </button>
    </div>
  )
})
