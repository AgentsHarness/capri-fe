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
) {
  const userEls = useRef<Map<string, HTMLElement>>(new Map())
  const { pinnedId, bandRef, updateBand } = useStickyBand()
  const pinned = pinnedId === null ? null : userById.get(pinnedId) ?? null
  const [navActiveId, setNavActiveId] = useState<string | null>(null)
  const navJump = useRef<{ id: string; scrollTop: number; lastVisibleId: string } | null>(null)

  // 共用一次测量。吸顶看工作区栏下沿，目录看视口下沿所在的轮次。
  const measureGeometry = useCallback(() => {
    const box = boxRef.current
    const els = userEls.current
    if (!box || els.size === 0) return null
    const scrollTop = box.scrollTop
    const boxTop = box.getBoundingClientRect().top
    // Live bar bottom in box viewport Y (includes tasks-bar growth).
    const barBottom = wsBarElRef.current
      ? wsBarElRef.current.getBoundingClientRect().bottom - boxTop
      : wsBarH
    const users: StickyUserPos[] = []
    const offset = scrollTop - boxTop
    for (const [id, el] of els) {
      const rect = el.getBoundingClientRect()
      users.push({ id, top: rect.top + offset, bottom: rect.bottom + offset })
    }
    const bottom = scrollTop + box.clientHeight
    const lastVisibleId = users.findLast((user) => user.top < bottom)?.id ?? users[0].id
    return { scrollTop, line: scrollTop + barBottom, users, lastVisibleId }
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
    if (jumpId && userEls.current.has(jumpId)) {
      navJump.current = { id: jumpId, scrollTop, lastVisibleId }
    } else if (jump && (
      jump.scrollTop !== scrollTop ||
      jump.lastVisibleId !== lastVisibleId ||
      !userEls.current.has(jump.id)
    )) {
      navJump.current = null
    }
    setNavActiveId(navJump.current?.id ?? lastVisibleId)
  }, [measureGeometry, updateBand])

  useEffect(() => {
    const onResize = () => updatePinned()
    // 输入框增高也会改变可见的末轮，此时窗口尺寸和滚动位置都可能没变。
    const box = boxRef.current
    if (box && typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(onResize)
      observer.observe(box)
      return () => observer.disconnect()
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [boxRef, updatePinned])

  // rAF-throttled pinned-header recompute: onScroll fires per frame during
  // streaming, and getBoundingClientRect per user entry forces layout.
  // Directory active reuses the same rAF; sticky threshold stays in updatePinned.
  const pinnedRaf = useRef<number | null>(null)
  const scheduleUpdatePinned = useCallback(() => {
    if (pinnedRaf.current != null) return
    pinnedRaf.current = requestAnimationFrame(() => {
      pinnedRaf.current = null
      updatePinned()
    })
  }, [updatePinned])

  useEffect(
    () => () => {
      if (pinnedRaf.current != null) {
        cancelAnimationFrame(pinnedRaf.current)
        pinnedRaf.current = null
      }
    },
    [],
  )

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
    userEls,
    pinned,
    navActiveId,
    bandRef,
    updatePinned,
    scheduleUpdatePinned,
    jumpToUserEntry,
  }
}
