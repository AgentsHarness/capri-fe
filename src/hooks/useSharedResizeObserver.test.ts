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

  it('多个元素共享同一个 ResizeObserver，并按 target 精确派发', () => {
    const a = document.createElement('div')
    const b = document.createElement('div')
    const cbA = vi.fn()
    const cbB = vi.fn()
    const stopA = observeResize(a, cbA)
    const stopB = observeResize(b, cbB)

    expect(MockRO.instances).toHaveLength(1)
    const ro = MockRO.instances[0]
    ro.callback([{ target: a } as unknown as ResizeObserverEntry], ro as unknown as ResizeObserver)
    expect(cbA).toHaveBeenCalledTimes(1)
    expect(cbB).not.toHaveBeenCalled()

    stopA()
    expect(ro.disconnected).toBe(false)
    expect(ro.observed.has(a)).toBe(false)

    stopB()
    expect(ro.disconnected).toBe(true)
  })

  it('全局 ResizeObserver 构造函数替换时重建共享实例', () => {
    const el = document.createElement('div')
    const stop1 = observeResize(el, vi.fn())
    const first = MockRO.instances[0]
    expect(first).toBeDefined()

    class SecondRO extends MockRO {}
    vi.stubGlobal('ResizeObserver', SecondRO)
    const stop2 = observeResize(el, vi.fn())
    expect(first.disconnected).toBe(true)
    expect(MockRO.instances).toHaveLength(2)

    stop1()
    stop2()
  })
})
