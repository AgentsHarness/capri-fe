import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ScrollEntry } from '../../api/types'
import { useStickyPin } from './useStickyPin'
import { useStickyBand } from './useStickyBand'

const U1 = { id: 'u1', kind: 'user', text: '第一轮' } as ScrollEntry
const U2 = { id: 'u2', kind: 'user', text: '第二轮' } as ScrollEntry

const BAR_H = 37
const ROW_H = 40

describe('sticky prompt handoff', () => {
  const rows = [
    { id: 'first', top: 0, bottom: 40 },
    { id: 'second', top: 200, bottom: 240 },
  ]

  it('旧条在卸载前就让位，同一帧反向滚动时恢复可见', () => {
    const { result } = renderHook(useStickyBand)
    const el = document.createElement('div')
    el.getBoundingClientRect = () => new DOMRect(0, 0, 400, 46)
    act(() => { result.current.updateBand(rows, 150) })
    result.current.bandRef(el)
    act(() => {
      result.current.updateBand(rows, 199)
      expect(el.style.transform).toBe('translateY(-45px)')
      result.current.updateBand(rows, 200)
      // The old node is still mounted until React commits after this callback.
      expect(el.style.visibility).toBe('hidden')
      result.current.updateBand(rows, 198)
      expect(el.style.visibility).toBe('')
      expect(el.style.transform).toBe('translateY(-44px)')
    })
  })

  it('在交接区反向滚动后立即停下，首帧按新条实高定位', () => {
    const { result } = renderHook(useStickyBand)
    act(() => { result.current.updateBand(rows, 180) })
    const el = document.createElement('div')
    el.getBoundingClientRect = () => new DOMRect(0, 0, 900, 52)
    result.current.bandRef(el)
    expect(el.style.transform).toBe('translateY(-32px)')
    act(() => { result.current.updateBand(rows, 250) })
    expect(el.style.visibility).toBe('hidden')
    result.current.bandRef(el)
    expect(el.style.visibility).toBe('')
    expect(el.style.transform).toBe('')
  })
})

function makeBox(scrollTop = 0) {
  const box = document.createElement('div')
  let top = scrollTop
  Object.defineProperty(box, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (v: number) => {
      top = v
    },
  })
  Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 2000 })
  Object.defineProperty(box, 'clientHeight', { configurable: true, value: 400 })
  box.getBoundingClientRect = () => ({ top: 0 }) as DOMRect
  return { box, setScrollTop: (v: number) => (top = v) }
}

function makeRow(top: number) {
  const el = document.createElement('div')
  Object.defineProperty(el, 'offsetHeight', { configurable: true, value: ROW_H })
  el.getBoundingClientRect = () => ({ top }) as DOMRect
  return el
}

function setup(rows: Array<[ScrollEntry, HTMLElement]>) {
  const { box, setScrollTop } = makeBox(1200)
  const userById = new Map(rows.map(([e]) => [e.id, e]))
  const { result } = renderHook(() =>
    useStickyPin(
      { current: box },
      { current: 1200 },
      { current: true },
      { current: null },
      BAR_H,
      userById,
    ),
  )
  act(() => {
    for (const [e, el] of rows) result.current.userEls.current.set(e.id, el)
    result.current.updatePinned()
  })
  return { result, setScrollTop }
}

describe('useStickyPin directory active', () => {
  it('滚到顶后目录高亮第一轮，而不是上一轮', () => {
    // 文档坐标：u1 在 200，u2 在 1000。
    const { result, setScrollTop } = setup([
      [U1, makeRow(200)],
      [U2, makeRow(1000)],
    ])
    act(() => {
      setScrollTop(0)
      result.current.updatePinned()
    })
    expect(result.current.navActiveId).toBe('u1')
  })

  it('用户行全部卸载后目录高亮清空', () => {
    const { result } = setup([
      [U1, makeRow(200)],
      [U2, makeRow(1000)],
    ])
    act(() => {
      result.current.userEls.current.clear()
      result.current.updatePinned()
    })
    expect(result.current.navActiveId).toBeNull()
  })
})
