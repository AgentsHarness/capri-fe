import { createElement, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { PaneContext, surfaceFor } from './usePane'
import { desktopPane } from '../store/paneScope'
import { useMinWidth } from './useMinWidth'

function mediaQuery(matches: boolean) {
  let listener: (() => void) | undefined
  const mq = {
    matches,
    media: '',
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn((event: string, cb: () => void) => {
      if (event === 'change') listener = cb
    }),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }
  return {
    mq,
    fire(next: boolean) {
      mq.matches = next
      listener?.()
    },
  }
}

describe('useMinWidth', () => {
  const originalMatchMedia = window.matchMedia

  afterEach(() => {
    window.matchMedia = originalMatchMedia
  })

  it('按当前媒体查询结果初始化', () => {
    window.matchMedia = vi.fn(() => mediaQuery(true).mq)
    const { result } = renderHook(() => useMinWidth(1024))
    expect(result.current).toBe(true)
  })

  it('媒体查询变更时更新，且变化前后都能区分', () => {
    const { mq, fire } = mediaQuery(false)
    window.matchMedia = vi.fn(() => mq)
    const { result } = renderHook(() => useMinWidth(1024))
    expect(result.current).toBe(false)

    act(() => fire(true))
    expect(result.current).toBe(true)

    act(() => fire(false))
    expect(result.current).toBe(false)
  })

  it('环境没有 matchMedia 时按 false', () => {
    // jsdom 默认没有 matchMedia；显式去掉，模拟非浏览器渲染环境。
    // @ts-expect-error 测试环境故意置空
    window.matchMedia = undefined
    const { result } = renderHook(() => useMinWidth(1024))
    expect(result.current).toBe(false)
  })

  it('分屏窗格模式下经 rAF 响应 ResizeObserver 并在卸载时取消残留帧', () => {
    vi.useFakeTimers()
    let roCallback: ResizeObserverCallback | undefined
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) { roCallback = cb }
      observe() {}
      unobserve() {}
      disconnect = disconnect
    })
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame')
    const root = document.createElement('div')
    let width = 320
    Object.defineProperty(root, 'clientWidth', { configurable: true, get: () => width })
    surfaceFor(desktopPane).root = root
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(PaneContext.Provider, { value: { paneScope: desktopPane, compactPane: true } }, children)
    try {
      const { result, unmount } = renderHook(() => useMinWidth(400), { wrapper })
      expect(result.current).toBe(false)

      width = 480
      act(() => roCallback?.([], {} as ResizeObserver))
      expect(result.current).toBe(false)
      act(() => vi.advanceTimersToNextFrame())
      expect(result.current).toBe(true)

      width = 300
      act(() => roCallback?.([], {} as ResizeObserver))
      unmount()
      expect(disconnect).toHaveBeenCalled()
      expect(cancelSpy).toHaveBeenCalled()
    } finally {
      surfaceFor(desktopPane).root = null
      cancelSpy.mockRestore()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })
})
