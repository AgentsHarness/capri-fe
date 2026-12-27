import { useLayoutEffect, useRef } from 'react'
import { Brain } from 'lucide-react'
import type { ScrollEntry } from '../../../api/types'
import { useFePrefs } from '../../../store/historyPins'
import { cancelSmoothScroll } from '../../../lib/smoothScroll'
import { easeThoughtValue, thoughtBodyTarget } from '../../../scrollback/thoughtMotion'
import { thoughtDisplayMode } from '../../../scrollback/thoughtMode'
import { thoughtStreamWindow, truncatedThoughtLines } from '../../../scrollback/thoughtText'
import { Accents } from '../../../theme/accents'
import { Glyphs } from '../../../theme/glyphs'
import { AnimatedCollapse } from '../../ui/AnimatedCollapse'
import { SmoothStreamText } from '../../ui/SmoothStreamText'
import { Bullet, EntryShell } from '../EntryShell'
import { HeaderWithView } from '../ViewButton'
import type { EntryChrome } from '../chrome'

/** 展开或流式思考时才订阅偏好并挂接高度运动 observer；历史折叠思考零开销。 */
function ThoughtBody({
  e,
  chrome,
  truncated,
}: {
  e: Extract<ScrollEntry, { kind: 'thought' }>
  chrome: EntryChrome
  truncated: boolean
}) {
  const { thoughtText, bodyRef } = chrome
  const smoothStream = useFePrefs((s) => s.fePrefs.streamTextSmooth)
  const thoughtLines = useFePrefs((s) => s.fePrefs.thoughtLines)
  const bodyMaxHeight = truncated ? undefined : `${thoughtLines * 1.625}em`
  const streamWindow = e.streaming
    ? thoughtStreamWindow(thoughtText ?? '', thoughtLines)
    : null
  const streamText = streamWindow?.text ?? thoughtText
  const contentRef = useRef<HTMLDivElement>(null)
  const hasThoughtText = !!thoughtText

  useLayoutEffect(() => {
    if (!e.streaming) return
    const body = bodyRef.current
    if (!body) return
    if (body.style.height === '') {
      const h = body.clientHeight
      if (h > 0) body.style.height = `${h}px`
    }
    return () => {
      body.style.height = ''
      body.scrollTop = 0
      body.removeAttribute('data-top-fade')
    }
  }, [bodyRef, e.streaming])

  useLayoutEffect(() => {
    if (!e.streaming || !hasThoughtText) return
    const body = bodyRef.current
    const content = contentRef.current
    if (!body || !content || typeof ResizeObserver === 'undefined') return
    const maxHeight = Number.parseFloat(getComputedStyle(body).maxHeight)
    if (!Number.isFinite(maxHeight) || maxHeight <= 0) return

    let contentHeight = content.offsetHeight
    if (contentHeight <= 0) return
    let target = thoughtBodyTarget(contentHeight, maxHeight)
    const styledHeight = Number.parseFloat(body.style.height)
    let height = Number.isFinite(styledHeight)
      ? styledHeight
      : Math.min(body.clientHeight || target.height, maxHeight)
    height = Math.max(0, Math.min(height, maxHeight))
    let top = target.scrollTop
    let faded = body.hasAttribute('data-top-fade')
    let frame: number | null = null

    const apply = () => {
      const nextHeight = `${height}px`
      if (body.style.height !== nextHeight) body.style.height = nextHeight
      const nextTransform =
        top > 0.5 ? `translateY(-${Math.round(top)}px)` : ''
      if (content.style.transform !== nextTransform) {
        content.style.transform = nextTransform
      }
      const nextFaded = top > 0.5
      if (nextFaded !== faded) {
        faded = nextFaded
        body.toggleAttribute('data-top-fade', nextFaded)
      }
    }
    apply()
    cancelSmoothScroll(body)

    let dirty = false
    const syncContent = () => {
      dirty = false
      const next = content.offsetHeight
      if (next <= 0) return
      const removed = contentHeight - next
      if (removed > 0) {
        top = Math.max(0, top - removed)
      }
      contentHeight = next
      target = thoughtBodyTarget(contentHeight, maxHeight)
      if (target.height < height) height = target.height
      if (target.scrollTop < top) top = target.scrollTop
    }

    const tick = () => {
      frame = null
      if (dirty) syncContent()
      const gapH = target.height - height
      const gapT = target.scrollTop - top
      if (Math.abs(gapH) <= 0.5 && Math.abs(gapT) <= 0.5) {
        height = target.height
        top = target.scrollTop
        apply()
        return
      }
      height =
        gapH < -0.5
          ? target.height
          : easeThoughtValue(height, target.height, 0.22, 28)
      top = easeThoughtValue(top, target.scrollTop, 0.45, 48)
      top = Math.min(top, Math.max(0, contentHeight - height))
      apply()
      frame = requestAnimationFrame(tick)
    }
    const schedule = () => {
      if (frame == null) frame = requestAnimationFrame(tick)
    }

    // 仅标脏并排入 rAF，不在 ResizeObserver 回调内同步写父容器 height，
    // 避免触发同帧重排与 "ResizeObserver loop completed" 警告。
    const ro = new ResizeObserver(() => {
      dirty = true
      schedule()
    })
    ro.observe(content)
    return () => {
      ro.disconnect()
      if (frame != null) cancelAnimationFrame(frame)
      content.style.transform = ''
      cancelSmoothScroll(body)
    }
  }, [bodyRef, e.streaming, hasThoughtText, thoughtLines])

  return (
    <div
      ref={bodyRef}
      className={
        truncated
          ? 'mt-1 border-l pl-3 text-[12.5px] leading-relaxed'
          : 'gn-thought-scroll relative mt-1 min-h-[1.2em] overflow-hidden border-l pl-3 text-[12.5px] leading-relaxed'
      }
      style={{
        borderColor: 'color-mix(in srgb, var(--color-gn-gray-dim) 40%, transparent)',
        maxHeight: bodyMaxHeight,
      }}
    >
      {e.liteOmitted && e.liteState !== 'filled' && !e.streaming ? (
        <div className="text-[12px] text-gn-gutter italic">
          {e.liteState === 'loading'
            ? `思考加载中${Glyphs.ellipsis}`
            : e.liteState === 'error'
              ? '思考加载失败，点击重试'
              : '思考已省略'}
        </div>
      ) : thoughtText ? (
        <div
          ref={contentRef}
          className={`italic text-gn-muted whitespace-pre-wrap break-words${e.streaming ? ' will-change-transform' : ''}`}
        >
          {e.streaming ? (
            <>
              {streamWindow != null && streamWindow.start > 0 && (
                <>
                  {Glyphs.ellipsis}
                  {'\n'}
                </>
              )}
              <SmoothStreamText
                text={streamText ?? ''}
                enabled={smoothStream}
                revealInitial={chrome.revealStreamInitial !== false}
                fadeKey={e.id}
                onSettledAt={chrome.onStreamSettledAt}
              />
            </>
          ) : truncated ? (
            truncatedThoughtLines(thoughtText).join('\n')
          ) : (
            thoughtText
          )}
        </div>
      ) : e.streaming ? (
        <div className="text-[12px] text-gn-gutter italic">
          reasoning{Glyphs.ellipsis}
        </div>
      ) : null}
      {!truncated && (
        <div
          aria-hidden
          className="gn-thought-fade pointer-events-none absolute inset-x-0 top-0 h-[1.4em]"
        />
      )}
    </div>
  )
}

export function ThoughtEntry({
  e,
  chrome,
}: {
  e: Extract<ScrollEntry, { kind: 'thought' }>
  chrome: EntryChrome
}) {
  const {
    shell,
    bullet,
    caret,
    bulletGlyph,
    rowBtn,
    toggleThought,
    openViewer,
  } = chrome
  const mode = thoughtDisplayMode(e)
  const showView = e.streaming || mode !== 'collapsed'
  const showBody = e.streaming || mode !== 'collapsed'
  const truncated = mode === 'truncated' && !e.streaming

  return (
    <EntryShell {...shell}>
      <HeaderWithView
        className={rowBtn}
        title="click fold · 查看 / enter view"
        onFold={() => {
          if (e.streaming) {
            shell.onSelect()
            return
          }
          toggleThought(e.id)
        }}
        viewVisible={showView}
        onOpen={() => openViewer(e.id)}
      >
        <Bullet
          color={bullet.color}
          animated={bullet.animated && !caret}
          glyph={bulletGlyph}
          codexIcon={caret ? undefined : Brain}
        />
        {e.streaming ? (
          <span className="font-bold" style={{ color: Accents.thinkingDefault }}>
            Thinking{Glyphs.ellipsis}
          </span>
        ) : (
          <>
            <span className="font-bold text-gn-muted">Thought</span>
            {e.elapsed && (
              <span className="text-gn-muted"> for {e.elapsed}</span>
            )}
          </>
        )}
      </HeaderWithView>
      <AnimatedCollapse open={showBody} animate={!e.streaming}>
        {showBody ? <ThoughtBody e={e} chrome={chrome} truncated={truncated} /> : null}
      </AnimatedCollapse>
    </EntryShell>
  )
}
