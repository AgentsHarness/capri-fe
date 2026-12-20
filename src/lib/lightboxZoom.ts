import { wheelDeltaPx } from './wheelDeltaPx'

const MAX_SCALE = 8
type Point = { clientX: number; clientY: number }

function midpoint(a: Point, b: Point) {
  return { clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 }
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
}

function clampOffset(offset: number, size: number, scale: number) {
  const limit = size * (scale - 1) / 2
  return Math.max(-limit, Math.min(limit, offset))
}

// 每张预览图独享手势状态。画廊换图时 React 释放旧图的 ref 和监听器。
export function attachLightboxZoom(image: HTMLImageElement) {
  const box = image.parentElement!
  const controller = new AbortController()
  const { signal } = controller
  const pointers = new Map<number, Point>()
  let scale = 1
  let x = 0
  let y = 0
  let dragged = false

  function transform(factor: number, from: Point, to = from) {
    const next = Math.max(1, Math.min(MAX_SCALE, scale * factor))
    const ratio = next / scale
    const bounds = box.getBoundingClientRect()
    // 缩放前指尖下的点跟随手势中心移动，边缘最多拖到初始图片边界。
    const anchorX = from.clientX - bounds.left - bounds.width / 2
    const anchorY = from.clientY - bounds.top - bounds.height / 2
    const dx = to.clientX - from.clientX
    const dy = to.clientY - from.clientY
    x = clampOffset(x * ratio + anchorX * (1 - ratio) + dx, image.offsetWidth, next)
    y = clampOffset(y * ratio + anchorY * (1 - ratio) + dy, image.offsetHeight, next)
    scale = next
    image.style.transform = scale === 1 ? '' : `translate(${x}px, ${y}px) scale(${scale})`
    image.style.cursor = scale === 1 ? '' : 'grab'
  }

  // 触控板捏合在 Chromium / Firefox 上表现为 Ctrl + wheel。
  box.addEventListener('wheel', event => {
    event.preventDefault()
    event.stopPropagation()
    const delta = wheelDeltaPx(event, box)
    transform(Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.002)), event)
  }, { passive: false, signal })

  box.addEventListener('pointerdown', event => {
    const target = event.target
    if (event.button !== 0 || pointers.size >= 2) return
    if (!(target instanceof HTMLElement) || (target !== image && target !== box)) return
    dragged = pointers.size > 0
    pointers.set(event.pointerId, event)
    target.setPointerCapture?.(event.pointerId)
  }, { signal })

  box.addEventListener('pointermove', event => {
    const previous = pointers.get(event.pointerId)
    if (!previous) return
    if (!dragged && distance(previous, event) < 4) return
    dragged = true
    const other = [...pointers.values()].find(point => point !== previous)
    pointers.set(event.pointerId, event)
    if (other) {
      const before = distance(previous, other)
      if (before > 0) {
        transform(distance(event, other) / before, midpoint(previous, other), midpoint(event, other))
      }
    } else if (scale > 1) {
      transform(1, previous, event)
    }
  }, { signal })

  const release = (event: PointerEvent) => pointers.delete(event.pointerId)
  box.addEventListener('pointerup', release, { signal })
  box.addEventListener('pointercancel', release, { signal })
  box.addEventListener('lostpointercapture', release, { signal })
  box.addEventListener('click', event => {
    if (dragged && event.target === box) event.stopPropagation()
  }, { signal })

  // Portal 内的触摸事件仍会冒泡到 React 父组件，避免触发聊天记录翻页。
  for (const type of ['touchstart', 'touchmove', 'touchend']) {
    box.addEventListener(type, event => event.stopPropagation(), { signal })
  }

  // Safari 触控板发送独立的 gesture 事件，触屏已有 pointer 事件时只阻止网页缩放。
  let lastScale = 1
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
    box.addEventListener(type, event => {
      event.preventDefault()
      if (type !== 'gesturechange') {
        lastScale = 1
        return
      }
      const gesture = event as Event & Point & { scale: number }
      if (pointers.size || !(gesture.scale > 0)) return
      const bounds = box.getBoundingClientRect()
      transform(gesture.scale / lastScale, {
        clientX: gesture.clientX ?? bounds.left + bounds.width / 2,
        clientY: gesture.clientY ?? bounds.top + bounds.height / 2,
      })
      lastScale = gesture.scale
    }, { passive: false, signal })
  }

  return () => controller.abort()
}
