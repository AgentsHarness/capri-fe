import { usePane } from '../../../hooks/usePane'
import { useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Ellipsis, GitFork, Maximize2 } from 'lucide-react'
import { useAnchoredMenu } from '../../../hooks/useAnchoredMenu'
import { useCodexTheme } from '../../../store/theme'
import { MessageCopyButton, MessageFooter } from '../MessageFooter'
import { Spinner } from '../../ui/Spinner'
import type { ScrollEntry } from '../../../api/types'
import { commandRuntimeFor } from '../../../commands/runtime'
import { branchAccess } from '../../../store/chat/commandAccess'
import { usePins } from '../../../store/historyPins'
import { mergeLiveText } from '../../../scrollback/liveText'
import { Markdown } from '../../ui/Markdown'
import { EntryShell } from '../EntryShell'
import { MessageFiles } from '../MessageFiles'
import { InlineImages } from '../InlineImages'
import { PromptTime } from '../PromptTime'
import { ViewButton } from '../ViewButton'
import type { EntryChrome } from '../chrome'

function MoreActions({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const position = useAnchoredMenu({
    open, setOpen, anchorRef, menuRef,
    minHeight: 48, maxHeight: 160, maxWidth: 174, gap: 4, pad: 8,
  })
  return (
    <div ref={menuRef} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}>
      <button type="button" ref={anchorRef} className="gn-message-action" aria-expanded={open}
        aria-label="更多操作" title="更多操作" onClick={() => setOpen(value => !value)}>
        <Ellipsis size={16} aria-hidden />
      </button>
      {open && position && (
        <div className="gn-menu gn-message-menu fixed z-30 overflow-y-auto text-gn-fg"
          style={{ bottom: position.bottom, right: position.right, maxHeight: position.maxH, width: position.width }}
          onClick={() => setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  )
}

const skipSubscription = () => () => {}

/** 仅在操作栏可见时订阅分支权限，历史折叠操作栏零额外订阅。 */
function AssistantActions({
  id,
  entryId,
  ts,
  codex,
  displayText,
  mdBoxRef,
  openViewer,
}: {
  id: string
  entryId: string | undefined
  ts: number | undefined
  codex: boolean
  displayText: string
  mdBoxRef: React.RefObject<HTMLDivElement | null>
  openViewer: (id: string) => void
}) {
  const { paneScope, useChatStore } = usePane()
  const { openBranches } = commandRuntimeFor(paneScope)
  const canFork = useChatStore((s) => branchAccess(s).fork)
  const includes = useChatStore((s) => branchAccess(s).includesTurn)
  const [forking, setForking] = useState(false)

  const forkMessage = () => {
    if (forking) return
    if (!entryId) return openBranches()
    setForking(true)
    void useChatStore.getState().forkSession({ entryId }).finally(() => setForking(false))
  }

  const view = () => openViewer(id)
  const copy = <MessageCopyButton text={displayText} markdown={mdBoxRef} />
  const fork = canFork && (
    <button
      type="button"
      onClick={forkMessage}
      disabled={forking}
      title={!entryId ? '从原生历史选择提问' : includes ? '新会话包含本轮及之前的对话，共用目录' : '复制本轮前的对话，回填本轮提问，共用目录'}
      className="inline-flex h-6 items-center gap-1 rounded border border-transparent px-1.5 text-[11px] text-gn-muted transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg disabled:cursor-not-allowed disabled:opacity-50"
    >
      {forking ? <Spinner size={11} /> : <GitFork size={11} strokeWidth={2} aria-hidden />}
      {forking ? 'Fork 中…' : !entryId ? '选择分叉点' : includes ? '分叉至本轮结束' : '从本轮前分叉'}
    </button>
  )

  if (codex) {
    return (
      <MessageFooter ts={ts}>
        {displayText && copy}
        {fork ? (
          <MoreActions>
            <button type="button" onClick={view}><Maximize2 size={14} aria-hidden />查看全文</button>
            {fork}
          </MoreActions>
        ) : <ViewButton visible iconOnly onOpen={view} />}
      </MessageFooter>
    )
  }
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1" onClick={event => event.stopPropagation()}>
      <ViewButton visible compact onOpen={view} />
      {copy}
      {fork}
    </div>
  )
}

export function AssistantEntry({
  e,
  chrome,
  showActionsByDefault = false,
}: {
  e: Extract<ScrollEntry, { kind: 'assistant' }>
  chrome: EntryChrome
  showActionsByDefault?: boolean
}) {
  const { shell, liveText, openViewer, inMini, readonly = false } = chrome
  const codex = useCodexTheme()
  const displayText = mergeLiveText(e.text, liveText)
  // 同一条回复可能暂时把 liveStream 让给思考，期间仍继续增量渲染。
  const streamActive = liveText != null || !!e.streaming
  // 收口只取消偏好订阅，保留 Markdown 内已经打开的弹窗和下载。
  const smoothStream = useSyncExternalStore(
    streamActive ? usePins.subscribe : skipSubscription,
    () => streamActive && usePins.getState().fePrefs.streamTextSmooth,
  )

  // 渲染后的 markdown 容器：复制时取 innerHTML 作为 text/html 副本。
  const mdBoxRef = useRef<HTMLDivElement>(null)
  const hasContent = displayText.trim() !== '' || (e.images?.length ?? 0) > 0
  const showActions = !streamActive && hasContent && (shell.selected || (codex && showActionsByDefault))
  const actionCards = !readonly && !inMini

  return (
    <EntryShell {...shell}>
      <div className="gn-reply group relative min-w-0 sm:pr-9">
        <div ref={mdBoxRef} className="min-w-0">
          <Markdown
            workspaceFiles
            actionCards={actionCards}
            source={displayText}
            streaming={streamActive}
            smoothStream={smoothStream}
          />
        </div>
        {/* Agent-embedded images render below the text. */}
        {e.images?.length ? (
          <div className="mt-1.5">
            <InlineImages
              images={e.images}
              size="assistant"
              onOpen={() => openViewer(e.id)}
            />
          </div>
        ) : null}
        {!inMini && <MessageFiles id={e.id} />}
        {showActions && (
          !inMini && !readonly ? (
            <AssistantActions
              id={e.id}
              entryId={e.branchEntryId}
              ts={e.ts}
              codex={codex}
              displayText={displayText}
              mdBoxRef={mdBoxRef}
              openViewer={openViewer}
            />
          ) : codex ? (
            <MessageFooter ts={e.ts}>
              {displayText && <MessageCopyButton text={displayText} markdown={mdBoxRef} />}
              <ViewButton visible iconOnly onOpen={() => openViewer(e.id)} />
            </MessageFooter>
          ) : (
            <div className="mt-1.5 flex flex-wrap items-center gap-1" onClick={event => event.stopPropagation()}>
              <ViewButton visible compact onOpen={() => openViewer(e.id)} />
              <MessageCopyButton text={displayText} markdown={mdBoxRef} />
            </div>
          )
        )}
        {!codex && <PromptTime ts={e.ts} className="top-[3.5px] hidden sm:inline" />}
      </div>
    </EntryShell>
  )
}
