import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { observeResize } from './useSharedResizeObserver'

class MockRO {
  static instances: MockRO[] = []
  callback: ResizeObserverCallback
  observed = new Set<Element>()
  disconnected = false
  constructor(cb: ResizeObserverCallback) {
    this.callback = cb
    MockRO.instances.push(this)
  }
  observe(target: Element) {
    this.observed.add(target)
  }
  unobserve(target: Element) {
    this.observed.delete(target)
  }
  disconnect() {
    this.disconnected = true
    this.observed.clear()
  }
}

describe('observeResize', () => {
  beforeEach(() => {
    MockRO.instances = []
    vi.stubGlobal('ResizeObserver', MockRO)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('多个元素共享同一个 ResizeObserver，按 target 经 rAF 合并派发', () => {
    vi.useFakeTimers()
    try {
      const a = document.createElement('div')
      const b = document.createElement('div')
      const cbA = vi.fn()
      const cbB = vi.fn()
      const stopA = observeResize(a, cbA)
      const stopB = observeResize(b, cbB)

      expect(MockRO.instances).toHaveLength(1)
      const ro = MockRO.instances[0]
      const e1 = { target: a, borderBoxSize: [{ blockSize: 40, inlineSize: 100 }] } as unknown as ResizeObserverEntry
      const e2 = { target: a, borderBoxSize: [{ blockSize: 80, inlineSize: 100 }] } as unknown as ResizeObserverEntry
      ro.callback([e1], ro as unknown as ResizeObserver)
      ro.callback([e2], ro as unknown as ResizeObserver)
      // 不在 ResizeObserver 回调期同步触发，避免引发 ResizeObserver loop 错误
      expect(cbA).not.toHaveBeenCalled()
      expect(cbB).not.toHaveBeenCalled()

      vi.advanceTimersToNextFrame()
      expect(cbA).toHaveBeenCalledTimes(1)
      expect(cbA).toHaveBeenCalledWith(e2)
      expect(cbB).not.toHaveBeenCalled()

      stopA()
      expect(ro.disconnected).toBe(false)
      expect(ro.observed.has(a)).toBe(false)

      stopB()
      expect(ro.disconnected).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('在 rAF 触发前停止观察会取消待派发回调并清理动画帧', () => {
    vi.useFakeTimers()
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame')
    try {
      const a = document.createElement('div')
      const cbA = vi.fn()
      const stopA = observeResize(a, cbA)
      const ro = MockRO.instances[0]

      ro.callback([{ target: a } as unknown as ResizeObserverEntry], ro as unknown as ResizeObserver)
      stopA()
      vi.advanceTimersToNextFrame()

      expect(cbA).not.toHaveBeenCalled()
      expect(cancelSpy).toHaveBeenCalled()
    } finally {
      cancelSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('全局 ResizeObserver 构造函数替换时重建共享实例并取消残留帧', () => {
    vi.useFakeTimers()
    try {
      const el = document.createElement('div')
      const cb1 = vi.fn()
      const stop1 = observeResize(el, cb1)
      const first = MockRO.instances[0]
      expect(first).toBeDefined()
      first.callback([{ target: el } as unknown as ResizeObserverEntry], first as unknown as ResizeObserver)

      class SecondRO extends MockRO {}
      vi.stubGlobal('ResizeObserver', SecondRO)
      const stop2 = observeResize(el, vi.fn())
      expect(first.disconnected).toBe(true)
      expect(MockRO.instances).toHaveLength(2)

      vi.advanceTimersToNextFrame()
      expect(cb1).not.toHaveBeenCalled()

      stop1()
      stop2()
    } finally {
      vi.useRealTimers()
    }
  })
})
