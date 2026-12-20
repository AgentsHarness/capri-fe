import { usePane } from '../../hooks/usePane'
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
  type WheelEvent as ReactWheelEvent,
} from 'react'
import { useTouchUi } from '../../hooks/useTouchUi'
import { mergeLiveText } from '../../scrollback/liveText'
import { useCodexTheme } from '../../store/theme'

const MIN_TURNS = 2
const MAX_VISIBLE_TICKS = 28
const TICK_HEIGHT = 10
const REPLY_PREVIEW_CHARS = 240
const SCROLL_IDLE_HIDE_MS = 2000
const RAIL = '@container pointer-events-none absolute inset-0 z-20 flex items-center select-none'
const CODEX_PANEL = 'rounded-[14px] bg-gn-bg-base font-prose ring-[0.5px] ring-gn-fg/20 shadow-[0_2px_12px_rgb(0_0_0/0.05)]'
const GROK_PANEL = 'rounded border border-gn-prompt-border bg-gn-bg-base font-mono'

export type UserMessageNavItem = {
  id: string
  /**
   * 该轮首条信封的 msgSeq（host promptStarts 起点，append-only 稳定）。
   * 全量目录（未加载轮）用它做跳转目标；已加载轮也有。
   */
  seq?: number
  /** First non-empty line, char-capped. */
  preview: string
  /** 该轮最后一条回答。流式正文由正在显示的预览单独订阅。 */
  reply?: { id: string; text: string }
  /** 0-based turn ordinal among visible user messages. */
  turnIdx: number
  /** 该轮已在滚动区中；false = 点击会先加载该轮及之后全部内容再跳。 */
  loaded: boolean
}

export type UserMessageNavProps = {
  items: UserMessageNavItem[]
  /** Last visible turn or the explicit jump target. */
  activeId: string | null
  onJump: (item: UserMessageNavItem) => void
  /**
   * Scrollback viewport element. Preferred over sibling querySelector so the
   * scroll listener binds even when this rail mounts after the first paint
   * (e.g. history load crosses MIN_TURNS).
   */
  scrollParentRef?: RefObject<HTMLElement | null>
}

type RailProps = UserMessageNavProps & {
  current: number
  windowed: UserMessageNavItem[]
  codexTheme: boolean
}

export function UserMessageNav(props: UserMessageNavProps) {
  const isTouch = useTouchUi()
  const codexTheme = useCodexTheme()
  const { items, activeId } = props
  if (items.length < MIN_TURNS) return null

  const activeIndex = items.findIndex((item) => item.id === activeId)
  const current = activeIndex < 0 ? items.length - 1 : activeIndex
  const start = Math.max(0, Math.min(current - MAX_VISIBLE_TICKS / 2, items.length - MAX_VISIBLE_TICKS))
  const windowed = items.slice(start, start + MAX_VISIBLE_TICKS)
  const Rail = isTouch ? TouchRail : DesktopRail
  return <Rail {...props} current={current} windowed={windowed} codexTheme={codexTheme} />
}

function forwardWheel(ev: ReactWheelEvent<HTMLElement>, box: HTMLElement | null | undefined) {
  // Long directories scroll independently of the transcript.
  if (ev.currentTarget.scrollHeight > ev.currentTarget.clientHeight) return
  if (!(box instanceof HTMLElement)) return
  const prev = box.scrollTop
  box.scrollTop += ev.deltaY
  // Already at top/bottom: scrollTop clamps and no `scroll` fires.
  // Re-dispatch a wheel on the box so Scrollback's onWheel can still
  // run maybeLoadOlderHistory when deltaY < 0 near the top.
  if (box.scrollTop === prev && ev.deltaY !== 0) {
    box.dispatchEvent(
      new WheelEvent('wheel', {
        deltaY: ev.deltaY,
        deltaX: ev.deltaX,
        bubbles: true,
        cancelable: true,
      }),
    )
  }
}

function jumpLabel(item: UserMessageNavItem) {
  return `跳转到消息 ${item.turnIdx + 1}：${item.preview || '(无预览)'}`
}

function Tick({ active, codexTheme }: { active: boolean; codexTheme: boolean }) {
  // 窄对话栏只用正文左内边距。侧栏收放会改变可用宽度，按对话栏宽度适配。
  return (
    <span
      aria-hidden
      className={`ml-[3px] block h-0.5 shrink-0 transition-[width,background-color] duration-150 @min-[1000px]:ml-[7px] ${
        codexTheme ? 'rounded-full' : ''
      } ${
        active ? 'w-3 bg-gn-fg @min-[1000px]:w-5' : 'w-[7px] bg-gn-fg/18 @min-[1000px]:w-3'
      }`}
    />
  )
}

function PreviewContent({ item, codexTheme }: { item: UserMessageNavItem; codexTheme: boolean }) {
  const { useChatStore } = usePane()
  const { reply } = item
  const live = useChatStore((s) =>
    reply && s.liveStream?.entryId === reply.id
      ? s.liveStream.text.slice(0, REPLY_PREVIEW_CHARS)
      : undefined,
  )
  const body = item.loaded
    ? mergeLiveText(reply?.text ?? '', live).trim().slice(0, REPLY_PREVIEW_CHARS)
    : '未加载，点击加载并跳转'
  return (
    <>
      <span className={codexTheme
        ? 'block truncate text-[13px] leading-5 font-semibold text-gn-fg'
        : 'block truncate font-mono text-[12px] font-medium leading-5 text-gn-fg'}
      >
        {item.preview || '(无预览)'}
      </span>
      {body && (
        <span className={codexTheme
          ? 'mt-1 line-clamp-3 text-[12px] leading-[18px] wrap-anywhere text-[light-dark(#aab0b9,#a2a4aa)]'
          : 'mt-1 line-clamp-3 font-mono text-[11px] leading-[17px] wrap-anywhere text-gn-muted'}
        >
          {body}
        </span>
      )}
    </>
  )
}

function TouchRail({ items, activeId, current, windowed: ticks, onJump, scrollParentRef, codexTheme }: RailProps) {
  const [directoryOpen, setDirectoryOpen] = useState(false)
  const [scrollVisible, setScrollVisible] = useState(false)
  const hideTimerRef = useRef<number | null>(null)
  const rootRef = useRef<HTMLElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const visible = directoryOpen || scrollVisible

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current != null) {
      window.clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }, [])

  /** Show rail and (re)start the post-scroll 2s fade-out timer (touch). */
  const bumpScrollVisible = useCallback(() => {
    setScrollVisible(true)
    clearHideTimer()
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null
      setScrollVisible(false)
    }, SCROLL_IDLE_HIDE_MS)
  }, [clearHideTimer])

  // Touch only: reveal on scroll and keep the open directory visible.
  useEffect(() => {
    if (directoryOpen) return
    const resolveBox = (): HTMLElement | null => {
      const fromProp = scrollParentRef?.current
      if (fromProp instanceof HTMLElement) return fromProp
      const root = rootRef.current
      const sibling = root?.parentElement?.querySelector('[data-scrollback-box]')
      return sibling instanceof HTMLElement ? sibling : null
    }
    let box = resolveBox()
    // Sibling may not be queryable until after layout if we only had the
    // early-return null shell before — one rAF covers that edge.
    let raf = 0
    const attach = (el: HTMLElement) => {
      el.addEventListener('scroll', bumpScrollVisible, { passive: true })
      box = el
    }
    if (box) {
      attach(box)
    } else {
      raf = requestAnimationFrame(() => {
        const el = resolveBox()
        if (el) attach(el)
      })
    }
    return () => {
      if (raf) cancelAnimationFrame(raf)
      box?.removeEventListener('scroll', bumpScrollVisible)
      clearHideTimer()
    }
  }, [directoryOpen, scrollParentRef, bumpScrollVisible, clearHideTimer])

  const closeDirectory = useCallback(() => {
    setDirectoryOpen(false)
    bumpScrollVisible()
  }, [bumpScrollVisible])

  useEffect(() => {
    if (!directoryOpen) return
    const onOutside = (ev: PointerEvent) => {
      if (ev.target instanceof Node && !rootRef.current?.contains(ev.target)) closeDirectory()
    }
    document.addEventListener('pointerdown', onOutside)
    return () => document.removeEventListener('pointerdown', onOutside)
  }, [directoryOpen, closeDirectory])

  // Center the active row inside the directory without scrolling its ancestors.
  useLayoutEffect(() => {
    const list = listRef.current
    const row = list?.children[current]
    if (list && row instanceof HTMLElement) {
      list.scrollTop = row.offsetTop + (row.offsetHeight - list.clientHeight) / 2
    }
  }, [current, items.length, directoryOpen])

  return (
    <nav
      ref={rootRef}
      aria-label="用户消息目录"
      aria-hidden={!visible}
      className={`${RAIL} transition-opacity duration-300 ${visible ? 'opacity-100' : 'opacity-0'}`}
    >
      <button
        type="button"
        aria-label="打开用户消息目录"
        aria-expanded={directoryOpen}
        disabled={!visible}
        className="flex max-h-[80%] min-h-11 w-11 flex-col justify-between py-3 enabled:pointer-events-auto"
        onClick={() => directoryOpen ? closeDirectory() : setDirectoryOpen(true)}
        style={{ height: ticks.length * TICK_HEIGHT + 16 }}
        onWheel={(ev) => forwardWheel(ev, scrollParentRef?.current)}
      >
        {ticks.map((item) => (
          <Tick key={item.id} active={item.id === activeId} codexTheme={codexTheme} />
        ))}
      </button>
      {directoryOpen && (
        <ul
          ref={listRef}
          className={`${codexTheme ? CODEX_PANEL : GROK_PANEL} gn-no-scrollbar pointer-events-auto relative max-h-[min(50cqh,95%)] w-[min(300px,100%-52px)] touch-pan-y overflow-y-auto overscroll-contain ${
            codexTheme ? '' : 'p-1'
          }`}
          aria-label="用户消息目录"
        >
          {items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                aria-label={jumpLabel(item)}
                aria-current={item.id === activeId || undefined}
                className={`block min-h-11 w-full text-left ${
                  codexTheme
                    ? 'px-3 py-2.5 active:bg-gn-bg-hover aria-[current=true]:bg-gn-bg-highlight'
                    : 'rounded-[3px] px-2.5 py-2 hover:bg-gn-bg-code active:bg-gn-bg-highlight aria-[current=true]:bg-gn-bg-code aria-[current=true]:ring-1 aria-[current=true]:ring-inset aria-[current=true]:ring-gn-prompt-border'
                }`}
                onClick={() => {
                  closeDirectory()
                  onJump(item)
                }}
              >
                {item.loaded ? <PreviewContent item={item} codexTheme={codexTheme} /> : (
                  <span className="flex items-center gap-2">
                    <span className={codexTheme
                      ? 'flex-1 truncate text-[13px] font-semibold text-gn-fg'
                      : 'flex-1 truncate font-mono text-[12px] text-gn-fg'}>
                      {item.preview}
                    </span>
                    <span className="shrink-0 text-[11px] text-gn-gray">未加载</span>
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </nav>
  )
}

function DesktopRail({ items, activeId, current, windowed, onJump, scrollParentRef, codexTheme }: RailProps) {
  const listRef = useRef<HTMLDivElement>(null)
  const previewId = useId()
  const [preview, setPreview] = useState<{ id: string; offset: number } | null>(null)
  const shown = preview && items.find((item) => item.id === preview.id)
  // 跳转加载历史后，静止光标下的刻度会重建并触发 mouseenter。
  // 等指针再次移动再预览，避免刚跳到的内容又被卡片盖住。
  const jumped = useRef(false)

  // 按整条刻度居中。进入长对话时才挂载完整目录，鼠标底下的刻度保持原位。
  const ticks = shown ? items : windowed
  const index = shown ? current : current - windowed[0].turnIdx
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const half = Math.floor(list.clientHeight / (2 * TICK_HEIGHT))
    list.scrollTop = (index - half) * TICK_HEIGHT
  }, [index, ticks.length])

  const show = (tick: HTMLButtonElement, item: UserMessageNavItem) => {
    const list = listRef.current!
    const offset = tick.offsetTop + tick.offsetHeight / 2 - list.scrollTop - list.clientHeight / 2
    setPreview({ id: item.id, offset })
  }
  const jump = (item: UserMessageNavItem) => {
    jumped.current = true
    setPreview(null)
    onJump(item)
  }
  const onKeyDown = (ev: KeyboardEvent<HTMLButtonElement>) => {
    const button = ev.currentTarget
    if (ev.key === 'Escape') {
      ev.stopPropagation()
      setPreview(null)
      return
    }
    if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return
    ev.stopPropagation()
    ev.preventDefault()
    const next = ev.key === 'ArrowUp' ? button.previousElementSibling : button.nextElementSibling
    if (next instanceof HTMLElement) next.focus()
  }

  return (
    <nav
      aria-label="用户消息目录"
      className={RAIL}
      data-user-nav-zone=""
      onMouseLeave={() => setPreview(null)}
    >
      <div
        ref={listRef}
        className="gn-no-scrollbar pointer-events-auto relative w-4 overflow-y-auto overscroll-contain sm:w-5 @min-[1000px]:w-9"
        style={{ maxHeight: `min(80%, ${MAX_VISIBLE_TICKS * TICK_HEIGHT}px)` }}
        onWheel={(ev) => forwardWheel(ev, scrollParentRef?.current)}
      >
        {ticks.map((item, i) => (
          <button
            key={item.id}
            type="button"
            data-nav-id={item.id}
            aria-label={jumpLabel(item)}
            aria-current={item.id === activeId || undefined}
            aria-describedby={shown === item ? previewId : undefined}
            tabIndex={i === index ? 0 : -1}
            className="flex w-full cursor-pointer items-center focus-visible:outline-offset-[-2px]"
            style={{ height: TICK_HEIGHT }}
            onMouseEnter={(ev) => {
              if (!jumped.current) show(ev.currentTarget, item)
            }}
            onMouseMove={(ev) => {
              if (!jumped.current) return
              jumped.current = false
              show(ev.currentTarget, item)
            }}
            onFocus={(ev) => show(ev.currentTarget, item)}
            onBlur={() => setPreview(null)}
            onKeyDown={onKeyDown}
            onClick={() => jump(item)}
          >
            <Tick active={item.id === (shown?.id ?? activeId)} codexTheme={codexTheme} />
          </button>
        ))}
      </div>
      {shown && (
        <button
          type="button"
          tabIndex={-1}
          className="pointer-events-auto absolute left-4 w-[min(309px,100%-28px)] cursor-pointer pl-[9px] text-left sm:left-5 @min-[1000px]:left-9"
          style={{ top: `clamp(0px, 50% + ${preview.offset - 16}px, 100% - 100px)` }}
          onMouseDown={(ev) => ev.preventDefault()}
          onWheel={(ev) => forwardWheel(ev, scrollParentRef?.current)}
          onClick={() => jump(shown)}
        >
          <span id={previewId}
            className={`${codexTheme ? CODEX_PANEL : GROK_PANEL} block px-3 py-2.5`}
          >
            <PreviewContent item={shown} codexTheme={codexTheme} />
          </span>
        </button>
      )}
    </nav>
  )
}
