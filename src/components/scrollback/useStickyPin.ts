import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from 'react'
import type { ScrollEntry } from '../../api/types'
import type { StickyUserPos } from '../../scrollback/stickyPin'
import { useStickyBand } from './useStickyBand'

type UserRow = { id: string; el: HTMLElement }

// 用户行按文档顺序排列，折叠或换行只改变高度。二分时读取当前几何位置，
// 无需缓存容易失效的行高，也无需每个滚动帧测量所有历史消息。
function firstRow(rows: UserRow[], match: (rect: DOMRect) => boolean) {
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (match(rows[mid].el.getBoundingClientRect())) hi = mid
    else lo = mid + 1
  }
  return lo
}

/**
 * Sticky pin — overlay adaptation of TUI sticky.rs.
 *
 * Geometry (box viewport Y):
 *   workspace bar  [0, barBottom)
 *   sticky band    [barBottom, barBottom + stickyH)
 *
 * pinLine (document Y) = scrollTop + barBottom.
 *
 * Scroll rule (`pickStickyPin`):
 * - Pin the last user whose bottom ≤ pinLine (fully under the bar).
 * - Next user entering the band pushes that pin up, then yield — do not
 *   switch identity onto the in-flow prompt.
 *
 * Jumps (directory rail / clicking the band) only align the target to the
 * bar — they never override this rule. `scrollTop` assignment clamps at
 * maxScrollTop, so a target whose trailing content is shorter than the
 * viewport stays in flow below the bar; pinning it there would paint the
 * same prompt twice (band + in-flow).
 */
export function useStickyPin(
  boxRef: RefObject<HTMLDivElement | null>,
  lastScrollTopRef: MutableRefObject<number>,
  followRef: MutableRefObject<boolean>,
  wsBarElRef: MutableRefObject<HTMLDivElement | null>,
  wsBarH: number,
  userById: Map<string, ScrollEntry>,
  onStickyOffset?: (offset: number) => void,
) {
  const userEls = useRef<UserRow[]>([])
  const indexUserRows = useCallback(() => {
    const rows: UserRow[] = []
    if (userById.size) {
      boxRef.current?.querySelectorAll<HTMLElement>('[data-entry-kind="user"]').forEach(el => {
        const id = el.dataset.entryId
        if (id && userById.has(id)) rows.push({ id, el })
      })
    }
    userEls.current = rows
  }, [boxRef, userById])
  const { pinnedId, bandRef, updateBand } = useStickyBand(onStickyOffset)
  const pinned = pinnedId === null ? null : userById.get(pinnedId) ?? null
  const [navActiveId, setNavActiveId] = useState<string | null>(null)
  const navJump = useRef<{ id: string; scrollTop: number; lastVisibleId: string } | null>(null)

  // 共用一次测量。吸顶看工作区栏下沿，目录看视口下沿所在的轮次。
  const measureGeometry = useCallback(() => {
    const box = boxRef.current
    const els = userEls.current
    if (!box || els.length === 0) return null
    const scrollTop = box.scrollTop
    const boxTop = box.getBoundingClientRect().top
    // Live bar bottom in box viewport Y (includes tasks-bar growth).
    const barBottom = wsBarElRef.current
      ? wsBarElRef.current.getBoundingClientRect().bottom - boxTop
      : wsBarH
    const offset = scrollTop - boxTop
    const line = scrollTop + barBottom
    const position = ({ id, el }: UserRow): StickyUserPos => {
      const rect = el.getBoundingClientRect()
      return { id, top: rect.top + offset, bottom: rect.bottom + offset }
    }
    // 首屏通常只加载最后一轮，测一次就能同时决定吸顶和目录高亮。
    if (els.length === 1) return { scrollTop, line, users: [position(els[0])], lastVisibleId: els[0].id }
    const bottom = scrollTop + box.clientHeight
    // 吸顶仅取最后一条完全越过栏底的提问和紧随其后的那一条。
    const next = firstRow(els, rect => rect.bottom + offset > line)
    const below = firstRow(els, rect => rect.top + offset >= bottom)
    const users = els.slice(Math.max(0, next - 1), next + 1).map(position)
    const lastVisibleId = els[Math.max(0, below - 1)].id
    return { scrollTop, line, users, lastVisibleId }
  }, [boxRef, wsBarElRef, wsBarH])

  const updatePinned = useCallback((jumpId?: string) => {
    const geo = measureGeometry()
    if (!geo) {
      updateBand([], 0)
      navJump.current = null
      setNavActiveId(null)
      return
    }
    const { scrollTop, line, users, lastVisibleId } = geo
    if (scrollTop > 0) updateBand(users, line)
    else updateBand([], 0)

    // 跳转本身也会触发 scroll。等位置或末轮变化后再恢复自动高亮。
    const jump = navJump.current
    if (jumpId && userEls.current.some(row => row.id === jumpId)) {
      navJump.current = { id: jumpId, scrollTop, lastVisibleId }
    } else if (jump && (
      jump.scrollTop !== scrollTop ||
      jump.lastVisibleId !== lastVisibleId ||
      !userEls.current.some(row => row.id === jump.id)
    )) {
      navJump.current = null
    }
    setNavActiveId(navJump.current?.id ?? lastVisibleId)
  }, [measureGeometry, updateBand])

  // rAF-throttled pinned-header recompute: onScroll and ResizeObserver fire
  // during streaming, and getBoundingClientRect per user entry forces layout.
  // Directory active reuses the same rAF; sticky threshold stays in updatePinned.
  const pinnedRaf = useRef<number | null>(null)
  const scheduleUpdatePinned = useCallback(() => {
    if (pinnedRaf.current != null) return
    if (typeof requestAnimationFrame === 'undefined') {
      updatePinned()
      return
    }
    pinnedRaf.current = requestAnimationFrame(() => {
      pinnedRaf.current = null
      updatePinned()
    })
  }, [updatePinned])

  useEffect(
    () => () => {
      if (pinnedRaf.current != null) {
        if (typeof cancelAnimationFrame !== 'undefined') {
          cancelAnimationFrame(pinnedRaf.current)
        }
        pinnedRaf.current = null
      }
    },
    [],
  )

  useEffect(() => {
    // 输入框增高也会改变可见的末轮，此时窗口尺寸和滚动位置都可能没变。
    const box = boxRef.current
    if (box && typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(scheduleUpdatePinned)
      observer.observe(box)
      return () => observer.disconnect()
    }
    window.addEventListener('resize', scheduleUpdatePinned)
    return () => window.removeEventListener('resize', scheduleUpdatePinned)
  }, [boxRef, scheduleUpdatePinned])

  /**
   * 点击 sticky 钉住的 user：滚到该条消息开头（顶对齐 workspace bar 下沿），
   * 从这条 prompt 起重新阅读。未挂载时先扩 render 窗口再滚。
   * 目录 rail 跳转复用同一路径；jump 已对齐时跳过 selectedId→scrollIntoView。
   */
  const jumpToUserEntry = useCallback(
    (id: string) => {
      const box = boxRef.current
      if (!box) return
      followRef.current = false
      const align = (el: HTMLElement) => {
        const boxTop = box.getBoundingClientRect().top
        const barH =
          wsBarElRef.current?.getBoundingClientRect().height ?? wsBarH
        box.scrollTop +=
          el.getBoundingClientRect().top - boxTop - barH
        lastScrollTopRef.current = box.scrollTop
      }
      const el = box.querySelector(`[data-entry-id="${id}"]`)
      if (el instanceof HTMLElement) {
        align(el)
        updatePinned(id)
        return
      }
      // 全量 DOM 后仍找不到则等下一帧（刚 prepend 的极短窗口）。
      setScrollToEntryId(id)
    },
    [boxRef, followRef, lastScrollTopRef, updatePinned, wsBarElRef, wsBarH],
  )

  const [scrollToEntryId, setScrollToEntryId] = useState<string | null>(null)
  useLayoutEffect(() => {
    if (!scrollToEntryId) return
    const box = boxRef.current
    const el = box?.querySelector(`[data-entry-id="${scrollToEntryId}"]`)
    if (box && el instanceof HTMLElement) {
      const boxTop = box.getBoundingClientRect().top
      const barH =
        wsBarElRef.current?.getBoundingClientRect().height ?? wsBarH
      box.scrollTop +=
        el.getBoundingClientRect().top - boxTop - barH
      lastScrollTopRef.current = box.scrollTop
    }
    setScrollToEntryId(null)
    updatePinned(scrollToEntryId)
  }, [boxRef, lastScrollTopRef, scrollToEntryId, updatePinned, wsBarElRef, wsBarH])

  return {
    indexUserRows,
    pinned,
    navActiveId,
    bandRef,
    updatePinned,
    scheduleUpdatePinned,
    jumpToUserEntry,
  }
}
