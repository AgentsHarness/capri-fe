import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ScrollEntry } from '../../api/types'
import { enteringEntryIds } from '../../scrollback/entryEnter'

/** 与 index.css 的 gn-entry-enter 动画时长（240ms）对齐并留一帧余量；
 *  动画结束后摘掉类（避免之后重新挂载/折叠组展开时重播），也保证待折叠
 *  的新块在淡入播完后再收进分组。 */
export const ENTER_ANIMATION_MS = 260

const NONE: ReadonlySet<string> = new Set()

/**
 * 新 entry 块的入场动画状态：返回当前应带 `gn-entry-enter` 的 id 集合。
 * 按条目独立到期，连续追加时不会把先到条目的动画/停留窗口无限顺延。
 * 判定逻辑见 scrollback/entryEnter.ts。
 */
export function useEnteringEntries(
  entries: ScrollEntry[],
  {
    enabled,
    historyLoadedAt,
    historyLoading,
    historyLoadingMore,
  }: {
    enabled: boolean
    historyLoadedAt?: number | null
    historyLoading: boolean
    historyLoadingMore: boolean
  },
): ReadonlySet<string> {
  const seenRef = useRef<Set<string>>(new Set())
  const initializedRef = useRef(false)
  const loadedAtRef = useRef<number | null | undefined>(historyLoadedAt)
  const expiresRef = useRef<Map<string, number>>(new Map())
  const [active, setActive] = useState<ReadonlySet<string>>(NONE)
  const timerRef = useRef<number | null>(null)

  const clearTimer = useCallback(() => {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const scheduleNext = useCallback(() => {
    clearTimer()
    const expires = expiresRef.current
    if (expires.size === 0) return
    let earliest = Infinity
    for (const at of expires.values()) {
      if (at < earliest) earliest = at
    }
    const delay = Math.max(0, earliest - Date.now())
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      const now = Date.now()
      let removed = false
      for (const [id, at] of expires) {
        if (at <= now) {
          expires.delete(id)
          removed = true
        }
      }
      if (removed) {
        setActive(expires.size === 0 ? NONE : new Set(expires.keys()))
      }
      scheduleNext()
    }, delay)
  }, [clearTimer])

  // render 阶段先算，保证新条目第一次 commit（EntryShell 挂载）就带着动画类。
  const fresh = enteringEntryIds(entries, seenRef.current, {
    enabled,
    initialized: initializedRef.current,
    historyLoadedAt,
    lastHistoryLoadedAt: loadedAtRef.current,
    historyLoading,
    historyLoadingMore,
  })

  useLayoutEffect(() => {
    const batchChanged = loadedAtRef.current !== historyLoadedAt
    initializedRef.current = true
    loadedAtRef.current = historyLoadedAt
    const prev = seenRef.current
    if (batchChanged) {
      const next = new Set<string>()
      for (const e of entries) next.add(e.id)
      seenRef.current = next
      expiresRef.current.clear()
      clearTimer()
      setActive((cur) => (cur.size === 0 ? cur : NONE))
    } else {
      let hasNew = false
      for (const e of entries) {
        if (!prev.has(e.id)) {
          hasNew = true
          break
        }
      }
      if (hasNew) {
        const next = prev.size > entries.length + 256 ? new Set<string>() : new Set(prev)
        for (const e of entries) next.add(e.id)
        seenRef.current = next
      }
    }

    if (fresh.length === 0) return
    const expires = expiresRef.current
    const deadline = Date.now() + ENTER_ANIMATION_MS
    for (const id of fresh) expires.set(id, deadline)
    setActive(new Set(expires.keys()))
    scheduleNext()
  }, [entries, historyLoadedAt, fresh, clearTimer, scheduleNext])

  useEffect(
    () => () => {
      clearTimer()
      expiresRef.current.clear()
    },
    [clearTimer],
  )

  if (fresh.length === 0) return active
  const entering = new Set(active)
  for (const id of fresh) entering.add(id)
  return entering
}
