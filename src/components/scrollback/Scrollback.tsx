import { usePane } from '../../hooks/usePane'
import { Fragment, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp } from 'lucide-react'
import type { ScrollEntry } from '../../api/types'
import { useCodexTheme } from '../../store/theme'
import { sessionInUse } from '../../store/chat/workspace'
import { useFePrefs } from '../../store/historyPins'
import {
  displayRowKey,
  isDensePackable,
  spanContaining,
  type DisplayRow,
} from '../../scrollback/verbGroup'
import { buildUserNavItems } from '../../scrollback/userNav'
import { appendImageRow, type ImageGalleryGroup } from '../../scrollback/imageGallery'
import { groupPreviewPatch } from '../../scrollback/groupPreview'
import { withAbsorbingRows } from '../../scrollback/absorbLayout'
import { GROUP_HOLD_DEFAULT_MS } from '../../scrollback/groupHold'
import { resolveSelectionId } from '../../scrollback/selection'
import { SelectionBox } from '../ui/SelectionBox'
import { HistorySpinner, Spinner } from '../ui/Spinner'
import { COLUMN_PAD_X_CLASS, CONTENT_COLUMN_CLASS } from '../../theme/layout'
import { UserMessageNav, type UserMessageNavItem } from '../session/UserMessageNav'
import { WorkspaceBar } from './WorkspaceBar'
import { DraftHeading } from './EmptyState'
import { EntryView } from './EntryView'
import { useMainFoldActions } from './useMainFoldActions'
import { GroupHeaderView } from './GroupHeaderView'
import { ImageLightbox, type InlineImage } from '../ui/ImageLightbox'
import { StickyPrompt } from './StickyPrompt'
import { useDisplayRows } from './useDisplayRows'
import { useAbsorbingEntries, type AbsorbingEntry } from './useAbsorbingEntries'
import { useGroupEnteringEntries } from './useGroupEnteringEntries'
import { AbsorbingEntryRow } from './AbsorbingEntryRow'
import { useEnteringEntries } from './useEnteringEntries'
import { useFinishFlash } from './useFinishFlash'
import { useFollowScroll } from './useFollowScroll'
import { useHistoryPaging } from './useHistoryPaging'
import { useLoadChrome } from './useLoadChrome'
import { useJunctionDissolve } from './useJunctionDissolve'
import { useScrollRestore } from './useScrollRestore'
import { useStickyPin } from './useStickyPin'
import { useWorkspaceBar } from './useWorkspaceBar'

const EMPTY_ENTRIES: ScrollEntry[] = []

/**
 * Scrollback — Grok Build TUI block model:
 * selection (j/k), ←/→ collapse/expand, full accent matrix
 * (tool families, finish flash, pending freeze, per-row wave).
 */
export function Scrollback({
  onOpenMcp,
  guest = false,
}: {
  onOpenMcp?: () => void
  /** 访客只读壳：空状态不挂目录选择器，改为一句话说明。 */
  guest?: boolean
}) {
  const { useChatStore } = usePane()
  const storeEntries = useChatStore((s) => s.entries)
  const occupied = useChatStore(sessionInUse)
  // No active session (deleted the current one / fresh boot): show the
  // empty-state hint instead of a blank scrollback.
  const sessionId = useChatStore((s) => s.sessionId)
  // 长历史首次挂载交给 React 分帧渲染。只延后会话切换，后续出字、翻页、
  // 折叠始终同步。等待期间显示加载层，等整页提交后再贴底。
  const mountKey = storeEntries.length ? sessionId ?? '' : null
  const readyKey = useDeferredValue(mountKey)
  const mounting = storeEntries.length >= 128 && mountKey !== readyKey
  const entries = mounting ? EMPTY_ENTRIES : storeEntries
  // liveStream is NOT selected here — text growth must not re-render the
  // whole tree. Streaming EntryView rows subscribe themselves; auto-follow
  // uses useChatStore.subscribe (see effect below).
  const selectedId = useChatStore((s) => s.selectedId)
  const focusMode = useChatStore((s) => s.focusMode)
  const pending = useChatStore((s) => s.pending)
  // 选派生 boolean：liveStream 对象每帧都变，但只有「是否在输出」翻转时
  // 才触发整棵树重渲（streaming 正文仍由各行自行订阅）。
  const liveTurn = useChatStore(
    (s) => s.conn === 'busy' || s.liveStream != null || s.pending.length > 0,
  )
  const entryFadeIn = useFePrefs((s) => s.fePrefs.entryFadeIn)
  const groupHoldMs =
    useFePrefs((s) => s.fePrefs.groupHoldMs) ?? GROUP_HOLD_DEFAULT_MS
  const expandedGroups = useChatStore((s) => s.expandedGroups)
  const loadedAt = useChatStore((s) => s.historyLoadedAt)
  const historyLoadedAt = mounting ? undefined : loadedAt
  const historyHasMore = useChatStore((s) => s.historyHasMore)
  const historyLoading = useChatStore((s) => s.historyLoading) || mounting
  const drafting = !guest && !sessionId && !historyLoading
  const historyLoadingMore = useChatStore((s) => s.historyLoadingMore)
  const historyLoadError = useChatStore((s) => s.historyLoadError)
  const historyPrependedAt = useChatStore((s) => s.historyPrependedAt)
  const historyAnchorId = useChatStore((s) => s.historyAnchorId)
  const toggleGroupExpansion = useChatStore((s) => s.toggleGroupExpansion)
  const loadMoreHistory = useChatStore((s) => s.loadMoreHistory)
  const selectEntry = useChatStore((s) => s.selectEntry)

  const bottomRef = useRef<HTMLDivElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  /** page-flip 底部留白（TUI pin_reserve）：滚到钉住的那一页时文档尾。 */
  const pinPadRef = useRef<HTMLDivElement>(null)
  /** Fade wrapper around history rows — ResizeObserver target for stick-to-bottom. */
  const contentRef = useRef<HTMLDivElement>(null)
  /** Dissolve band over the scrollback's bottom edge (composer junction). */
  const junctionDissolveRef = useRef<HTMLDivElement>(null)
  const followRef = useRef(true)
  // Last scrollTop seen, to tell "user scrolled UP" (unfollow, no matter
  // how small the distance — a sub-80px scroll must not keep following)
  // from "scrolled to the bottom" (re-follow).
  const lastScrollTopRef = useRef(0)

  const { wsBarH, wsBarElRef, workspaceRef } = useWorkspaceBar()
  const {
    pendingRevealRef,
    captureScrollPosition,
    ensureScrollPositionCaptured,
    cancelScrollSettle,
    isProgrammaticScroll,
    settleScrollAnchor,
    settleFitOrKeep,
    revealPrependedTurn,
  } = useScrollRestore(
    boxRef,
    followRef,
    lastScrollTopRef,
    wsBarElRef,
    wsBarH,
    entries,
  )
  const { loadingVisible, loadFailedVisible, contentVisible } =
    useLoadChrome(
      historyLoading,
      historyLoadError,
      historyLoadedAt,
      entries.length,
    )

  const userById = useMemo(() => {
    const m = new Map<string, ScrollEntry>()
    for (const e of entries) if (e.kind === 'user') m.set(e.id, e)
    return m
  }, [entries])

  const {
    userEls,
    pinned,
    navActiveId,
    bandRef,
    updatePinned,
    scheduleUpdatePinned,
    jumpToUserEntry,
  } = useStickyPin(
    boxRef,
    lastScrollTopRef,
    followRef,
    wsBarElRef,
    wsBarH,
    userById,
  )

  const {
    rows: displayRows,
    lastAssistantIndex,
    spans,
    previewIds,
  } = useDisplayRows(entries, expandedGroups, groupHoldMs)
  // 手动展开分组时新露出的成员播入场淡入（收起走 absorbingEntries）。
  const groupEnteringIds = useGroupEnteringEntries(
    entries,
    displayRows,
    spans,
    expandedGroups,
  )
  // id → 新块预览的渲染补丁。停留窗口由 useDisplayRows 按块的时间窗
  // 判定，覆盖入组与不入组的默认折叠工具；默认展开的块不在其中。
  const previewPatches = useMemo(() => {
    const map = new Map<string, Partial<ScrollEntry>>()
    for (const e of entries) {
      if (!previewIds.has(e.id)) continue
      const patch = groupPreviewPatch(e, true)
      if (patch) map.set(e.id, patch)
    }
    return map
  }, [entries, previewIds])
  // 默认展开的块按「点开后的间距」排版：密度要用应用补丁后的条目算，
  // 不能继续按 store 里的 collapsed 形态当 dense 行（那会把行距和
  // accent 都压成一行标题）。
  const renderedEntry = (e: ScrollEntry): ScrollEntry => {
    const patch = previewPatches.get(e.id)
    return patch ? ({ ...e, ...patch } as ScrollEntry) : e
  }
  const rowDense = (row: DisplayRow): boolean =>
    row.type === 'group_header'
      ? true
      : isDensePackable(renderedEntry(row.entry))
  // 块并入折叠组时，在旧位置补一行展开态快照再收起。
  const absorbingEntries = useAbsorbingEntries(
    entries,
    displayRows,
    spans,
    `${sessionId ?? ''}:${historyLoadedAt ?? ''}`,
    previewIds,
  )
  // 主 scrollback 的单击折叠覆盖：新块预览下单击一次就钉回折叠态，
  // 其余条目照旧走 store 的三态循环。
  const mainActions = useMainFoldActions(previewPatches)
  // 选中项被预览回落 / 折叠组收走 / 密度切走时，落到覆盖它的组头或最近
  // 可见行，避免下一次 j/k 从失效 id 跳到列表首尾。
  useEffect(() => {
    if (!selectedId || focusMode !== 'scrollback') return
    const next = resolveSelectionId(entries, displayRows, spans, selectedId)
    if (next !== selectedId) selectEntry(next)
  }, [entries, displayRows, spans, selectedId, focusMode, selectEntry])
  const now = useFinishFlash(entries)
  const pendingFreeze = pending.length > 0
  // 实时回合里新 append 的块播放半透明淡入（纯呈现，历史整批加载不播）。
  const enteringIds = useEnteringEntries(entries, {
    enabled: entryFadeIn && liveTurn,
    historyLoadedAt,
    historyLoading,
    historyLoadingMore,
  })
  /** 聚合头没有对应 entry：段内任一成员是本帧新块就让它入场。 */
  const groupEnter = (span: { range: { start: number; end: number } }) => {
    for (let i = span.range.start; i < span.range.end; i++) {
      if (enteringIds.has(entries[i].id)) return true
    }
    return false
  }
  // 图片画廊预览（组级 lightbox）：key 定位打开的组，index 为该组内偏移。
  const [imgPreview, setImgPreview] = useState<{
    key: string
    images: InlineImage[]
    index: number
  } | null>(null)
  // 图片画廊组级 hover 框（跨 scrollback 内容列宽度的 SelectionBox）。
  const codex = useCodexTheme()
  const [imgHoverKey, setImgHoverKey] = useState<string | null>(null)

  useFollowScroll(
    boxRef,
    contentRef,
    followRef,
    lastScrollTopRef,
    scheduleUpdatePinned,
    settleScrollAnchor,
    entries,
    displayRows.length,
    pinPadRef,
    wsBarElRef,
    wsBarH,
  )

  // 交界处溶解带（composer junction）——滚动位置翻转只改 band 的
  // data-dissolve，绝不进 React state（否则整棵 entry 树跟着重渲）。
  useJunctionDissolve(boxRef, contentRef, junctionDissolveRef)

  const {
    pagingModeRef,
    onPagingScroll,
    onPagingTouchStart,
    onPagingTouchMove,
    onPagingTouchEnd,
    maybeLoadOlderHistory,
  } = useHistoryPaging(
    boxRef,
    entries,
    historyHasMore,
    historyLoadingMore,
    historyPrependedAt,
    loadMoreHistory,
    captureScrollPosition,
    ensureScrollPositionCaptured,
    cancelScrollSettle,
  )

  // Cache user entry elements (rebuilt on entry changes; positions shift on
  // history prepend / expand-collapse / resize, so recompute the pin then).
  // useLayoutEffect: settle scroll FIRST so pin measurement sees the final
  // viewport.
  //
  // Host path (historyPrependedAt): 按手势来源落位 —— 'keep'（滚轮/触摸拉
  //   出来的）只把视口钉回原行，'reveal'（点击）才短轮顶对齐 / 长轮不跳。
  // pendingRevealRef: DOM 齐了再 settleFitOrKeep。
  // historyLoadedAt: 贴底后立刻量钉选（与 scroll 同帧，避免 rAF 读到旧 scrollTop）。
  const handledPrependedAtRef = useRef(0)
  const handledLoadedAtRef = useRef(0)
  const historyJumpSeq = useChatStore((s) => s.historyJumpSeq)
  useLayoutEffect(() => {
    if (
      historyPrependedAt &&
      handledPrependedAtRef.current !== historyPrependedAt
    ) {
      handledPrependedAtRef.current = historyPrependedAt
      // 目录跳转批量翻页时跳过恢复/锚定。跳转结束后随 historyJumpSeq
      // 清空重建 userEls，否则新加载的提问无法参与目录高亮和钉选。
      if (historyJumpSeq != null) return
      const mode = pagingModeRef.current
      pagingModeRef.current = 'keep'
      revealPrependedTurn(historyAnchorId, mode)
    } else if (pendingRevealRef.current) {
      const box = boxRef.current
      const pending = pendingRevealRef.current
      const el = box?.querySelector(`[data-entry-id="${pending.targetId}"]`)
      if (box && el instanceof HTMLElement) {
        pendingRevealRef.current = null
        settleFitOrKeep(box, el, pending.anchorId)
      }
    }
    // Session/history switch: pin to bottom BEFORE measuring sticky so the
    // first paint already has the correct pin (long last-turn markdown).
    if (historyLoadedAt && handledLoadedAtRef.current !== historyLoadedAt) {
      handledLoadedAtRef.current = historyLoadedAt
      // 旧会话的行锚点对新会话没有意义。
      cancelScrollSettle()
      followRef.current = true
      const box = boxRef.current
      if (box) {
        box.scrollTop = box.scrollHeight
        lastScrollTopRef.current = box.scrollTop
      }
    }
    const box = boxRef.current
    const map = new Map<string, HTMLElement>()
    if (box) {
      for (const id of userById.keys()) {
        const el = box.querySelector(`[data-entry-id="${id}"]`)
        if (el instanceof HTMLElement) map.set(id, el)
      }
    }
    userEls.current = map
    updatePinned()
  }, [
    userById,
    updatePinned,
    historyJumpSeq,
    historyPrependedAt,
    historyAnchorId,
    historyLoadedAt,
    cancelScrollSettle,
    pagingModeRef,
    revealPrependedTurn,
    settleFitOrKeep,
    pendingRevealRef,
    userEls,
  ])

  const pinnedUser = pinned

  /** 目录 jump 已对齐过视口：跳过随后的 selectedId→scrollIntoView。 */
  const skipSelectScrollRef = useRef(false)

  // Scroll selected into view — only when selection / focus changes.
  // Do NOT depend on displayRows: prepend would re-yank to a stale
  // selectedId while the user is paging older turns.
  useEffect(() => {
    if (!selectedId || focusMode !== 'scrollback') return
    if (skipSelectScrollRef.current) {
      skipSelectScrollRef.current = false
      return
    }
    const el = boxRef.current?.querySelector(`[data-entry-id="${selectedId}"]`)
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [selectedId, focusMode])

  // 全量目录：host 的 promptStarts+promptPreviews 补齐未加载轮（序号与渲染
  // 行一致）；缺省（旧 host / 透传路径）退回只列已加载轮。
  const historyPromptStarts = useChatStore((s) => s.historyPromptStarts)
  const historyPromptPreviews = useChatStore((s) => s.historyPromptPreviews)
  const jumpToPrompt = useChatStore((s) => s.jumpToPrompt)
  const userNavItems = useMemo(
    (): UserMessageNavItem[] =>
      buildUserNavItems(entries, historyPromptStarts, historyPromptPreviews),
    [entries, historyPromptStarts, historyPromptPreviews],
  )
  const onUserNavJump = useCallback(
    async (item: UserMessageNavItem) => {
      const jumpTo = (id: string | null) => {
        if (!id) return
        // jump already aligns under the bar; skip the selection scroll effect.
        skipSelectScrollRef.current = true
        selectEntry(id)
        jumpToUserEntry(id)
      }
      if (item.loaded) {
        jumpTo(item.id)
        return
      }
      // 未加载轮：先循环加载该轮及之后全部内容，加载完成滚到目标。
      if (item.seq == null) return
      jumpTo(await jumpToPrompt(item.seq))
    },
    [selectEntry, jumpToUserEntry, jumpToPrompt],
  )

  return (
    // Outer relative shell so the user-message rail can float on the left
    // without scrolling with content. Inner box keeps HEAD sticky / paging.
    <div className="relative flex min-h-0 flex-1 flex-col">
    {/* Reserve the scrollbar gutter even when nothing overflows, so the
        centered content column stays pixel-aligned with the fixed bottom
        prompt area (App reserves the same gutter there). */}
    <div
      ref={boxRef}
      className={`gn-scroll relative min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none ${drafting ? 'flex flex-col' : ''}`}
      data-scrollback-box=""
      // overflow-anchor: none — 翻页后的位置恢复由 useScrollRestore 按行锚
      // 点单点确定地完成，不允许浏览器再叠一层原生锚定（double-apply → 视口跳）。
      style={{ scrollbarGutter: 'stable', overflowAnchor: 'none' }}
      tabIndex={0}
      role="listbox"
      aria-label="Scrollback"
      data-focus={focusMode === 'scrollback' ? 'scrollback' : 'prompt'}
      onScroll={(e) => {
        const t = e.currentTarget
        const dist = t.scrollHeight - t.scrollTop - t.clientHeight
        // 用户滑动优先：scrollTop 变小且已离开底部 → 暂停跟随（哪怕只
        // 滚 1px）。关键：切换会话时内容变矮，浏览器会把 scrollTop 钳到
        // 新 max——也会出现 scrollTop 变小，但此时 dist≈0，不能当作用户
        // 上滑，否则 follow 被误关，historyLoadedAt 钉底 effect 之后的
        // 流式/高度增长就不再贴底。滚回真正底部（dist<4）才恢复跟随。
        const prevTop = lastScrollTopRef.current
        lastScrollTopRef.current = t.scrollTop
        // 我们自己写 scrollTop 引发的那一次不算用户手势：既不放跟随，
        // 也不终止翻页锚点看门狗。
        if (!isProgrammaticScroll(t)) {
          cancelScrollSettle()
          onPagingScroll()
        }
        if (t.scrollTop < prevTop && dist >= 4) {
          followRef.current = false
        } else if (dist <= 1) {
          // 真正贴底才恢复（TUI 钳底语义，nav.rs:398-419）；dist<4 的带宽
          // 只留给 unfollow 判定。钳底后由 overscroll 重挂的场景见 onWheel
          // ——已在底部时浏览器不再发 scroll 事件。
          followRef.current = true
        }
        scheduleUpdatePinned()
      }}
      onWheel={(e) => {
        // TUI 钳底后 overscroll 才重挂 follow（nav.rs:391-419）：已贴底
        // （dist<=1）再向下滚 = overscroll → 重新跟随。
        if (e.deltaY > 0 && e.currentTarget instanceof HTMLElement) {
          const t = e.currentTarget
          if (t.scrollHeight - t.scrollTop - t.clientHeight <= 1) {
            followRef.current = true
          }
        }
      }}
      // 键盘滚动与拖滚动条不经过 wheel/touch 入口，必须在这里显式让看门狗
      // 让路：5000ms 的锚点窗口里，用户用 PgUp / 拖动滚动条之后内容晚到撑高，
      // 视口会被拉回原行（wheel/touch 已由 useHistoryPaging 取消）。
      onKeyDown={cancelScrollSettle}
      onPointerDown={(e) => {
        // 只认落在滚动条上的按下（clientX 在内容宽右侧的 gutter 内）：
        // 条目内的点选不该终止翻页锚点。
        const t = e.currentTarget
        const gutter = t.offsetWidth - t.clientWidth
        if (gutter > 0 && e.clientX >= t.getBoundingClientRect().left + t.clientWidth) {
          cancelScrollSettle()
        }
      }}
      onTouchStart={onPagingTouchStart}
      onTouchMove={onPagingTouchMove}
      onTouchEnd={onPagingTouchEnd}
    >
      {/* Workspace + git status bar — sticky header of the scrollback. Sits
          outside the fade-in wrapper so it's always present while history
          content cross-fades in; the scrollback body scrolls under it.
          会话切换加载中（historyLoading）只有栏内内容（branch/cwd/状态
          芯片）淡出，栏本身保持常驻可见：旧会话数据不属于新会话，但
          背景条不消失（与加载覆盖层同节奏：加载开始内容同步淡出、
          加载完毕与内容区一起淡入）。栏常驻还让 ResizeObserver 全程
          连续测量 wsBarH，钉住的用户提示头始终与栏底齐平。 */}
      <WorkspaceBar
        onOpenMcp={onOpenMcp}
        topRef={workspaceRef}
        fadeHidden={historyLoading}
        guest={guest}
      />
      {/* Fade-in wrapper for freshly loaded history content — see the
          contentVisible layout effect above. transition-opacity is applied
          ONLY in the visible state: dropping to opacity-0 must be instant
          (no 100→0 transition), so the hidden frame actually recalc+paint
          and the restore then plays a real 0→100 fade. */}
      <div
        ref={contentRef}
        className={`${drafting ? 'flex grow flex-col' : ''} ${
 contentVisible ? 'transition-opacity duration-300 opacity-100' : 'opacity-0'
        }`}
      >
      {(historyHasMore || historyLoadingMore) && entries.length > 0 && (
        // Clickable fallback: when content doesn't overflow there is no
        // scrollbar, so scroll-to-top never fires. Tapping the hint loads
        // the next older host page the same way the near-top scroll path does.
        <button
          type="button"
          disabled={historyLoadingMore}
          onClick={(ev) => {
            ev.stopPropagation()
            // Explicit click: never swallowed by the prepend cooldown, and
            // the loaded turn is revealed (顶对齐) instead of just kept.
            maybeLoadOlderHistory('reveal')
          }}
          // 恒定单行高度：三态文案（含整句错误）换行会挪动下方内容，
          // 给翻页恢复注入无关的 scrollHeight 差。
          className={`mx-auto block h-7 w-full truncate px-3 text-center ${codex ? 'text-[12px]' : 'font-mono text-[11px]'} leading-7 text-gn-gutter select-none transition-colors hover:text-gn-muted disabled:cursor-default disabled:hover:text-gn-gutter`}
          title={
            historyLoadingMore
              ? undefined
              : historyLoadError
                ? historyLoadError
                : '点击或在顶部继续向上拉动加载更早历史'
          }
        >
          {historyLoadingMore ? (
            <span className="inline-flex items-center justify-center gap-1">
              <span className="leading-none">
                {codex ? <Spinner /> : <HistorySpinner />}
              </span>
              <span>正在回放…</span>
            </span>
          ) : historyLoadError ? (
            <span className="text-gn-red">{historyLoadError} · 点击重试</span>
          ) : (
            <span className="inline-flex items-center gap-1">
              <ArrowUp size={10} aria-hidden />
              点击或在顶部上拉加载上一轮
            </span>
          )}
        </button>
      )}
      <div
        aria-hidden={!loadingVisible && !loadFailedVisible}
        className={`pointer-events-none absolute inset-0 z-10 flex items-center justify-center gap-2 select-none transition-opacity duration-300 ${
 loadingVisible || loadFailedVisible ? 'opacity-100' : 'opacity-0'
        }`}
      >
        {loadFailedVisible ? (
          // 失败提示分两行：标题一行、原因一行（原因吃整行宽度、可换行），
          // 单行时窄屏把原因挤到 65% 宽再截断，几乎读不出是什么错。
          <div className="flex max-w-[92%] flex-col items-center gap-1 px-3 text-center sm:max-w-[80%]">
            <span className="text-[12.5px] font-semibold text-gn-red">
              加载失败
            </span>
            <span
              className="min-w-0 text-[12px] leading-snug break-words line-clamp-3 text-gn-muted"
              title={historyLoadError ?? undefined}
            >
              {historyLoadError}
            </span>
          </div>
        ) : (
          <>
            <span className="text-[15px] leading-none text-gn-muted">
              {codex ? <Spinner size={15} /> : <HistorySpinner active={loadingVisible} />}
            </span>
            <span className="text-[12.5px] text-gn-muted">加载会话…</span>
          </>
        )}
      </div>
      {drafting && <DraftHeading />}
      <div className={`${CONTENT_COLUMN_CLASS} ${COLUMN_PAD_X_CLASS} pb-3`}>
        {/* TUI sticky prompt header (sticky.rs): last fully-past user
            prompt, collapsed to 3 lines. Next user pushes it off, then
            yield. Zero-height sticky shell + absolute band = no layout
            shift when the pin mounts/unmounts.
            */}
        <StickyPrompt
          pinnedUser={pinnedUser}
          wsBarH={wsBarH}
          bandRef={bandRef}
          onJump={jumpToUserEntry}
        />
        {guest && entries.length === 0 && !sessionId && !historyLoading && (
          <div className="flex min-h-[160px] items-center justify-center px-3 text-center text-[12.5px] text-gn-muted">
            当前会话暂无内容
          </div>
        )}
        {/* 访客 + 已锚定会话但历史为空：多为白名单会话在 Host 上已不存在。 */}
        {guest && entries.length === 0 && !!sessionId && !historyLoading && !historyLoadError && (
          <div className="flex min-h-[160px] items-center justify-center px-3 text-center text-[12.5px] text-gn-muted">
            该会话在 Host 上已不存在，或暂无内容
          </div>
        )}
        {/* 连续独立 image 行聚合为一个画廊组：横向排列、点击任意一张打开
            组级 lightbox（‹ › / ← → 组内切换）。组内每张图仍是独立
            EntryView（各自 accent/选中/查看器），聚合只做横向对齐与预览
            共享。整行放不下时换行，不撑破内容列。 */}
        {(() => {
          const items: Array<
            | { kind: 'row'; row: DisplayRow; i: number }
            | { kind: 'ghost'; ghost: AbsorbingEntry }
            | (ImageGalleryGroup & {
                kind: 'imgGroup'
                user: boolean
                onOpenImage: (entryId: string) => void
              })
          > = []
          for (let i = 0; i < displayRows.length; i++) {
            const row = displayRows[i]
            const last = items[items.length - 1]
            if (row.type === 'entry' && row.entry.kind === 'image') {
              const previousUser = last?.kind === 'imgGroup' ? last.user
                : last?.kind === 'row' && last.row.type === 'entry' && last.row.entry.kind === 'user'
              const user = row.entry.role ? row.entry.role === 'user' : previousUser
              if (last?.kind === 'imgGroup' && (!codex || last.user === user)) {
                appendImageRow(last, row, i)
                continue
              }
              const group = appendImageRow(undefined, row, i)
              items.push({
                ...group,
                kind: 'imgGroup',
                user,
                // 读组对象本身（而非建组时捕获的数组）：后追加的图也要能
                // 定位到自己的索引。
                onOpenImage: (entryId: string) => {
                  const idx = group.rows.findIndex(
                    ({ row: r }) => r.entry.id === entryId,
                  )
                  if (idx >= 0) setImgPreview({ key: group.key, images: group.images, index: idx })
                },
              })
              continue
            }
            items.push({ kind: 'row', row, i })
          }
          // 退出行按上一帧的锚点插回原位（普通行 / 画廊组内成员均可）。
          const withGhosts = withAbsorbingRows(
            items,
            absorbingEntries,
            (item) =>
              item.kind === 'row'
                ? [displayRowKey(item.row)]
                : item.kind === 'imgGroup'
                  ? item.rows.map(({ row }) => displayRowKey(row))
                  : [],
            (ghost) => ({ kind: 'ghost' as const, ghost }),
          )
          const renderItem = (item: typeof withGhosts[number]) => {
            if (item.kind === 'ghost') {
              return (
                <AbsorbingEntryRow
                  key={`absorb_${item.ghost.entry.id}`}
                  ghost={item.ghost}
                  pendingFreeze={pendingFreeze}
                  now={now}
                />
              )
            }
            if (item.kind === 'row') {
              const { row, i } = item
              const dense = rowDense(row)
              const densePrev = i > 0 && rowDense(displayRows[i - 1])
              const denseNext =
                i < displayRows.length - 1 &&
                rowDense(displayRows[i + 1])
              if (row.type === 'group_header') {
                return (
                  <GroupHeaderView
                    key={displayRowKey(row)}
                    row={row}
                    selected={row.id === selectedId && focusMode === 'scrollback'}
                    pendingFreeze={pendingFreeze}
                    now={now}
                    onToggle={toggleGroupExpansion}
                    dense={dense}
                    densePrev={densePrev}
                    denseNext={denseNext}
                    enter={groupEnter(row.span)}
                  />
                )
              }
              return (
                <EntryView
                  key={displayRowKey(row)}
                  e={row.entry}
                  selected={row.entry.id === selectedId && focusMode === 'scrollback'}
                  showActionsByDefault={!liveTurn && i === lastAssistantIndex}
                  pendingFreeze={pendingFreeze}
                  now={now}
                  inGroup={spanContaining(spans, row.index) != null}
                  dense={dense}
                  densePrev={densePrev}
                  denseNext={denseNext}
                  patch={previewPatches.get(row.entry.id)}
                  actions={mainActions}
                  mini={false}
                  readonly={guest || occupied}
                  enter={
                    enteringIds.has(row.entry.id) ||
                    groupEnteringIds.has(row.entry.id)
                  }
                />
              )
            }
            const selected = focusMode === 'scrollback' && item.rows.some(({ row }) => row.entry.id === selectedId)
            return (
              <Fragment key={item.key}>
                <div
                  data-origin={item.user ? 'user' : 'assistant'}
                  className="gn-image-gallery relative flex flex-wrap items-end gap-1.5"
                  onMouseEnter={codex ? undefined : () => setImgHoverKey(item.key)}
                  onMouseLeave={codex ? undefined : () => setImgHoverKey(null)}
                >
                  {!codex && (imgHoverKey === item.key || selected) && (
                    <SelectionBox variant={selected ? 'selected' : 'hover'} />
                  )}
                  {item.rows.map(({ row, i }) => {
                    const dense = rowDense(row)
                    const densePrev = i > 0 && rowDense(displayRows[i - 1])
                    const denseNext =
                      i < displayRows.length - 1 &&
                      rowDense(displayRows[i + 1])
                    return (
                      <div key={displayRowKey(row)}>
                        <EntryView
                          e={row.entry}
                          selected={
                            row.entry.id === selectedId && focusMode === 'scrollback'
                          }
                          pendingFreeze={pendingFreeze}
                          now={now}
                          inGroup={spanContaining(spans, row.index) != null}
                          dense={dense}
                          densePrev={densePrev}
                          denseNext={denseNext}
                          actions={mainActions}
                          mini={false}
                          onOpenImage={item.onOpenImage}
                          noFrame
                          galleryItem
                          readonly={guest}
                          enter={enteringIds.has(row.entry.id)}
                        />
                      </div>
                    )
                  })}
                </div>
                {imgPreview && imgPreview.key === item.key ? (
                  <ImageLightbox
                    images={item.images}
                    index={imgPreview.index}
                    onClose={() => setImgPreview(null)}
                  />
                ) : null}
              </Fragment>
            )
          }
          // 回放的附图仍各自负责选中与预览，底栏跟在整组附图之后。
          const rows = []
          for (let i = 0; i < withGhosts.length; i++) {
            const item = withGhosts[i]
            const next = withGhosts[i + 1]
            if (codex && item.kind === 'row' && item.row.type === 'entry' && item.row.entry.kind === 'user'
              && next?.kind === 'imgGroup' && next.user) {
              rows.push(
                <div key={displayRowKey(item.row)} className="gn-user-with-gallery">
                  {renderItem(item)}
                  {renderItem(next)}
                </div>,
              )
              i++
            } else {
              rows.push(renderItem(item))
            }
          }
          return rows
        })()}
        </div>
      </div>
      {/* page-flip 底部留白（TUI `pin_reserve`）：让「刚发的 prompt 顶 ==
          滚动底」成立。高度由 useFollowScroll 直接写在元素上（钉住期间
          = 钉位 + 视口高 − 内容高，回答长高时收缩到 0）；放在淡入包装
          之外，改高度不会触发内容 ResizeObserver。 */}
      <div ref={pinPadRef} data-pin-pad="" aria-hidden />
      <div ref={bottomRef} />
    </div>
    {/* 交界处溶解带：视口底缘的转录尾不再被硬切一刀，化进底色。
        武装条件（下方还有内容）与 right 的滚动条槽宽度由
        useJunctionDissolve 直接写在这个元素上。 */}
    <div
      ref={junctionDissolveRef}
      aria-hidden
      className="gn-junction-dissolve pointer-events-none absolute inset-x-0 bottom-0 z-[2] h-7"
    />
    <UserMessageNav
      items={mounting ? [] : userNavItems}
      activeId={navActiveId}
      onJump={onUserNavJump}
      scrollParentRef={boxRef}
    />
    </div>
  )
}
