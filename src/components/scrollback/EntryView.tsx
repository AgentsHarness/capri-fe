import { usePane } from '../../hooks/usePane'
import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ScrollEntry } from '../../api/types'
import { accentOpts } from '../../scrollback/accentOpts'
import { entryFlashActive, entryFoldable, expandableGlyph } from '../../scrollback/entryState'
import { mergeLiveText } from '../../scrollback/liveText'
import { resolveBullet } from '../../theme/accents'
import { DENSE_ROW_CLASS, HEADER_ROW_CLASS } from '../../theme/layout'
import type { EntryChrome, EntryViewProps } from './chrome'
import { AssistantEntry } from './kinds/AssistantEntry'
import {
  BtwEntry,
  ErrorEntry,
  GroupHeaderEntry,
  ImageEntry,
  PlanEntry,
  SessionEventEntry,
  StatusEntry,
} from './kinds/MiscEntries'
import { BgTaskEntry, SubagentEntry } from './kinds/TaskEntries'
import { ThoughtEntry } from './kinds/ThoughtEntry'
import { ToolEntry } from './kinds/ToolEntry'
import { UserEntry } from './kinds/UserEntry'

export type { EntryViewActions, EntryViewProps } from './chrome'

const noopUnsub = () => {}

/**
 * Memo comparator: entries only re-render when their own data changes;
 * `now` clock ticks are ignored unless the entry is mid finish-flash
 * (the tick that expires the flash still re-renders via the prev check).
 */
function entryViewEqual(prev: EntryViewProps, next: EntryViewProps): boolean {
  return (
    prev.e === next.e &&
    prev.selected === next.selected &&
    prev.showActionsByDefault === next.showActionsByDefault &&
    prev.pendingFreeze === next.pendingFreeze &&
    prev.dense === next.dense &&
    prev.denseNext === next.denseNext &&
    prev.densePrev === next.densePrev &&
    prev.inGroup === next.inGroup &&
    prev.actions === next.actions &&
    prev.mini === next.mini &&
    prev.patch === next.patch &&
    prev.streamBodyRef === next.streamBodyRef &&
    prev.onOpenImage === next.onOpenImage &&
    prev.noFrame === next.noFrame &&
    prev.galleryItem === next.galleryItem &&
    prev.readonly === next.readonly &&
    prev.enter === next.enter &&
    prev.revealStreamInitial === next.revealStreamInitial &&
    prev.onStreamSettledAt === next.onStreamSettledAt &&
    prev.isLive === next.isLive &&
    prev.cwd === next.cwd &&
    (prev.now === next.now ||
      (!entryFlashActive(prev.e, prev.now) && !entryFlashActive(next.e, next.now)))
  )
}

function useConditionalLiveText(
  useChatStore: ReturnType<typeof usePane>['useChatStore'],
  entryId: string,
  active: boolean,
): string | undefined {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!active) return noopUnsub
      return useChatStore.subscribe((s, prev) => {
        const next = s.liveStream?.entryId === entryId ? s.liveStream.text : undefined
        const old = prev.liveStream?.entryId === entryId ? prev.liveStream.text : undefined
        if (next !== old) onStoreChange()
      })
    },
    [useChatStore, entryId, active],
  )
  const getSnapshot = useCallback(() => {
    if (!active) return undefined
    const ls = useChatStore.getState().liveStream
    return ls?.entryId === entryId ? ls.text : undefined
  }, [useChatStore, entryId, active])
  return useSyncExternalStore(subscribe, getSnapshot)
}

function useConditionalCwd(
  useChatStore: ReturnType<typeof usePane>['useChatStore'],
  hasPropCwd: boolean,
  propCwd: string | undefined,
): string | undefined {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (hasPropCwd) return noopUnsub
      return useChatStore.subscribe((s, prev) => {
        if ((s.historyCwd ?? s.cwd) !== (prev.historyCwd ?? prev.cwd)) onStoreChange()
      })
    },
    [useChatStore, hasPropCwd],
  )
  const getSnapshot = useCallback(() => {
    if (hasPropCwd) return propCwd
    const s = useChatStore.getState()
    return s.historyCwd ?? s.cwd
  }, [useChatStore, hasPropCwd, propCwd])
  return useSyncExternalStore(subscribe, getSnapshot)
}

export const EntryView = memo(function EntryView(props: EntryViewProps) {
  const {
    e: eProp,
    selected,
    showActionsByDefault,
    pendingFreeze,
    now,
    dense = false,
    denseNext = false,
    densePrev = false,
    inGroup = false,
    actions,
    mini,
    patch,
    streamBodyRef,
    onOpenImage,
    noFrame = false,
    galleryItem = false,
    readonly = false,
    enter = false,
    revealStreamInitial = true,
    onStreamSettledAt,
    isLive,
    cwd: propCwd,
  } = props
  const { useChatStore } = usePane()
  const e = patch ? ({ ...eProp, ...patch } as ScrollEntry) : eProp
  const canStream = eProp.kind === 'assistant' || eProp.kind === 'thought'
  const liveText = useConditionalLiveText(useChatStore, eProp.id, canStream && isLive !== false)
  const cwd = useConditionalCwd(
    useChatStore,
    Object.prototype.hasOwnProperty.call(props, 'cwd'),
    propCwd,
  )
  const store = useChatStore.getState()
  const toggleTool = actions?.toggleTool ?? store.toggleTool
  const toggleThought = actions?.toggleThought ?? store.toggleThought
  const toggleUser = actions?.toggleUser ?? store.toggleUser
  const toggleBtw = actions?.toggleBtw ?? store.toggleBtw
  const toggleSessionEvent = actions?.toggleSessionEvent ?? store.toggleSessionEvent
  const openViewer = actions?.openViewer ?? store.openViewer
  const selectEntry = actions?.selectEntry ?? store.selectEntry
  const fillToolBodies = actions?.fillToolBodies ?? store.fillToolEntryDetail
  const onSelect = () => selectEntry(e.id)
  const foldAction =
    e.kind === 'tool'
      ? () => toggleTool(e.id)
      : !entryFoldable(e)
        ? undefined
        : e.kind === 'thought'
          ? () => toggleThought(e.id)
          : e.kind === 'user'
            ? () => toggleUser(e.id)
            : e.kind === 'btw'
              ? () => toggleBtw(e.id)
              : e.kind === 'session_event' && (e.recap || e.memoryCapture)
                ? () => toggleSessionEvent(e.id)
                : undefined
  const [hovered, setHovered] = useState(false)
  const opts = accentOpts(e, selected, pendingFreeze, now, hovered)
  const bullet = resolveBullet(opts)
  const caret = expandableGlyph(e, selected || hovered)
  const bulletGlyph = caret ?? undefined

  const localBodyRef = useRef<HTMLDivElement>(null)
  const bodyRef = streamBodyRef ?? localBodyRef
  const thoughtStreaming = e.kind === 'thought' ? e.streaming : false
  const thoughtText =
    e.kind === 'thought' ? mergeLiveText(e.text, liveText) : undefined
  useEffect(() => {
    if (!streamBodyRef) return
    streamBodyRef.current = thoughtStreaming ? bodyRef.current : null
  }, [streamBodyRef, thoughtStreaming, e.id, bodyRef])
  const shell = {
    e,
    selected,
    hovered,
    onHover: setHovered,
    onSelect,
    pendingFreeze,
    now,
    dense,
    denseNext,
    densePrev,
    inGroup,
    noFrame,
    enter,
    onFold: foldAction,
  }
  const rowBtn = dense ? DENSE_ROW_CLASS : HEADER_ROW_CLASS

  const chrome: EntryChrome = {
    shell,
    bullet,
    caret,
    bulletGlyph,
    rowBtn,
    openViewer,
    toggleTool,
    fillToolBodies,
    toggleThought,
    toggleUser,
    toggleBtw,
    cancelSubagent: store.cancelSubagent,
    killTask: store.killTask,
    liveText,
    thoughtText,
    revealStreamInitial,
    onStreamSettledAt,
    bodyRef,
    inMini: mini ?? actions != null,
    readonly,
    cwd,
    onOpenImage,
    galleryItem,
  }

  if (e.kind === 'user') return <UserEntry e={e} chrome={chrome} />
  if (e.kind === 'assistant') {
    return <AssistantEntry e={e} chrome={chrome} showActionsByDefault={showActionsByDefault} />
  }
  if (e.kind === 'image') return <ImageEntry e={e} chrome={chrome} />
  if (e.kind === 'thought') return <ThoughtEntry e={e} chrome={chrome} />
  if (e.kind === 'tool') return <ToolEntry e={e} chrome={chrome} />
  if (e.kind === 'error') return <ErrorEntry e={e} chrome={chrome} />
  if (e.kind === 'status') return <StatusEntry e={e} />
  if (e.kind === 'plan') return <PlanEntry e={e} chrome={chrome} />
  if (e.kind === 'subagent') return <SubagentEntry e={e} chrome={chrome} />
  if (e.kind === 'bg_task') return <BgTaskEntry e={e} chrome={chrome} />
  if (e.kind === 'session_event') return <SessionEventEntry e={e} chrome={chrome} />
  if (e.kind === 'btw') return <BtwEntry e={e} chrome={chrome} />
  if (e.kind === 'group_header') return <GroupHeaderEntry e={e} chrome={chrome} />
  return null
}, entryViewEqual)
