import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useReducedMotion } from '../../hooks/useReducedMotion'
import {
  advanceStreamTextView,
  EMPTY_STREAM_TEXT_VIEW,
  releaseStreamTextView,
  streamClockNow,
  streamViewSettledAt,
  type StreamTextView,
} from '../../scrollback/streamTextFade'
import {
  clearStreamFade,
  peekStreamFade,
  rememberStreamFade,
} from '../../scrollback/streamFadeCache'

let partSeq = 0
const nextPartId = () => ++partSeq

/** 不带动画、直接整体可见的视图（关闭平滑 / 弹窗打开已有内容时用）。 */
function stableView(text: string): StreamTextView {
  return {
    source: text,
    pending: [],
    parts:
      text === ''
        ? []
        : [
            {
              id: nextPartId(),
              text,
              fading: false,
              expiresAt: 0,
              delayMs: 0,
              durationMs: 0,
            },
          ],
    deadline: 0,
  }
}

/**
 * 流式正文半透明淡入。
 */
export function SmoothStreamText({
  text,
  enabled,
  className,
  revealInitial = true,
  fadeKey,
  onSettledAt,
}: {
  text: string
  enabled: boolean
  className?: string
  revealInitial?: boolean
  fadeKey?: string
  onSettledAt?: (at: number) => void
}) {
  const reducedMotion = useReducedMotion()
  const animate = enabled && !reducedMotion
  const [view, setView] = useState<StreamTextView>(() => {
    if (!animate) return stableView(text)
    if (fadeKey) {
      const cached = peekStreamFade(fadeKey, streamClockNow())
      if (cached) {
        // 从直播行留下的 pending / fading 片段继续，不整块重播淡入。
        return advanceStreamTextView(cached, text, streamClockNow(), nextPartId)
      }
    }
    return revealInitial
      ? advanceStreamTextView(
          EMPTY_STREAM_TEXT_VIEW,
          text,
          streamClockNow(),
          nextPartId,
        )
      : stableView(text)
  })
  const textRef = useRef(text)

  // 关闭平滑时同步一份稳定视图，之后重新打开平滑仍能接着增量。
  // 动画期间的「吸收 + 释放」合并到同一个 rAF 提交里，避免每次文本
  // 更新都先走一次 layout effect 再走一次 rAF（每帧多出一次 React 提交）。
  useLayoutEffect(() => {
    textRef.current = text
    if (animate) return
    setView((prev) => {
      const settled =
        prev.source === text &&
        prev.pending.length === 0 &&
        !prev.parts.some((part) => part.fading)
      return settled ? prev : stableView(text)
    })
  }, [text, animate])

  // 一个 rAF 同时负责吸收最新文本和释放一批；pending 未排空时 effect
  // 随 view 变化继续排下一帧，排空后自然停下。
  useEffect(() => {
    if (!animate) return
    if (view.source === text && view.pending.length === 0) return
    const frame = requestAnimationFrame(() => {
      const target = textRef.current
      setView((prev) =>
        target !== prev.source
          ? advanceStreamTextView(prev, target, streamClockNow(), nextPartId)
          : releaseStreamTextView(prev, streamClockNow(), nextPartId),
      )
    })
    return () => cancelAnimationFrame(frame)
  }, [animate, text, view])

  // 挂载时先清掉旧归属，再把本实例的视图持续写回：直播行卸载后，
  // 退出快照按同一 key 接手剩下的淡入。
  useLayoutEffect(() => {
    if (!fadeKey) return
    clearStreamFade(fadeKey)
  }, [fadeKey])

  useEffect(() => {
    if (!fadeKey || !animate) return
    rememberStreamFade(fadeKey, view)
  }, [fadeKey, animate, view])

  const settledAt = streamViewSettledAt(view, streamClockNow())
  useEffect(() => {
    onSettledAt?.(settledAt)
  }, [onSettledAt, settledAt])

  if (!animate) return <span className={className}>{text}</span>

  return (
    <span className={className}>
      {view.parts.map((part) =>
        part.fading ? (
          <span
            key={part.id}
            className="gn-stream-fade"
            style={{
              animationDelay: `${part.delayMs}ms`,
              animationDuration: `${part.durationMs}ms`,
            }}
          >
            {part.text}
          </span>
        ) : (
          <Fragment key={part.id}>{part.text}</Fragment>
        ),
      )}
    </span>
  )
}
