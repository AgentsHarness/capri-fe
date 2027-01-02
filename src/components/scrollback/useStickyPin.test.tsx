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

  it('向 onOffset 同步吸顶提问占位高度，供展开分组吸顶头避让', () => {
    const offsets: number[] = []
    const { result } = renderHook(() => useStickyBand((px) => offsets.push(px)))
    const el = document.createElement('div')
    el.getBoundingClientRect = () => new DOMRect(0, 0, 400, 46)
    act(() => { result.current.updateBand(rows, 150) })
    result.current.bandRef(el)
    expect(offsets.at(-1)).toBe(46)
    act(() => { result.current.updateBand(rows, 180) })
    // next.top=200, bandBottom=226 -> overlap=26, 可见占位 46-26=20
    expect(offsets.at(-1)).toBe(20)
    act(() => { result.current.updateBand(rows, 200) })
    expect(offsets.at(-1)).toBe(0)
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
  el.getBoundingClientRect = () => new DOMRect(0, top, 900, ROW_H)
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
    for (const [e, el] of rows) {
      el.dataset.entryId = e.id
      el.dataset.entryKind = 'user'
      box.append(el)
    }
    result.current.indexUserRows()
    result.current.updatePinned()
  })
  return { result, box, setScrollTop }
}

it('下一条消息的上边距进入吸顶区时保持完整，气泡进入后才上推', () => {
  const next = makeRow(BAR_H + 67)
  next.style.marginTop = '24px'
  const { result } = setup([[U1, makeRow(-100)], [U2, next]])
  const band = document.createElement('div')
  band.getBoundingClientRect = () => new DOMRect(0, BAR_H, 900, 52)
  result.current.bandRef(band)
  expect(band.style.visibility).not.toBe('hidden')
  expect(band.style.transform).toBe('')

  next.getBoundingClientRect = () => new DOMRect(0, BAR_H + 40, 900, ROW_H)
  act(() => result.current.updatePinned())
  expect(band.style.transform).toBe('translateY(-12px)')
})

describe('useStickyPin directory active', () => {
  it('长会话按上下边界选出不同轮次，内容变高后用最新位置重新定位', () => {
    let shift = 0
    let reads = 0
    const rows = Array.from({ length: 256 }, (_, index): [ScrollEntry, HTMLElement] => {
      const row = document.createElement('div')
      row.getBoundingClientRect = () => {
        reads++
        const top = BAR_H - ROW_H + (index - 100) * 100 + shift
        return new DOMRect(0, top, 900, ROW_H)
      }
      return [{ ...U1, id: String(index) }, row]
    })
    const { result } = setup(rows)
    // 第 100 行的底边恰在吸顶线，第 104 行的顶边还在视口内。
    expect(result.current.pinned?.id).toBe('100')
    expect(result.current.navActiveId).toBe('104')
    shift = 3
    reads = 0
    act(() => result.current.updatePinned())
    expect(result.current.pinned).toBeNull()
    expect(result.current.navActiveId).toBe('103')
    expect(reads).toBeLessThan(rows.length)
  })

  it('多轮在一屏内且无需滚动时高亮最后一轮', () => {
    const { result, box, setScrollTop } = setup([[U1, makeRow(60)], [U2, makeRow(210)]])
    Object.defineProperty(box, 'scrollHeight', { value: box.clientHeight })
    act(() => {
      setScrollTop(0)
      result.current.updatePinned()
    })
    expect(result.current.navActiveId).toBe('u2')
    expect(result.current.pinned).toBeNull()
  })

  it('贴底时旧提问仍吸顶，目录高亮下方的最后一轮', () => {
    const { result, setScrollTop } = setup([[U1, makeRow(-100)], [U2, makeRow(330)]])
    act(() => {
      setScrollTop(1600)
      result.current.updatePinned()
    })
    expect(result.current.pinned).toBe(U1)
    expect(result.current.navActiveId).toBe('u2')
  })

  it('回看时按视口下沿切换，下一轮完全离开屏幕后回到当前回答所属轮次', () => {
    const next = makeRow(380)
    const { result } = setup([[U1, makeRow(-100)], [U2, next]])
    expect(result.current.navActiveId).toBe('u2')
    next.getBoundingClientRect = () => new DOMRect(0, 400, 900, ROW_H)
    act(() => result.current.updatePinned())
    expect(result.current.navActiveId).toBe('u1')
  })

  it('手动跳转后保持目标高亮，再滚动时重新按最后可见轮次高亮', () => {
    const first = makeRow(BAR_H)
    const { result, setScrollTop } = setup([[U1, first], [U2, makeRow(230)]])
    act(() => result.current.jumpToUserEntry(U1.id))
    act(() => result.current.updatePinned())
    expect(result.current.navActiveId).toBe('u1')
    act(() => {
      setScrollTop(1210)
      result.current.updatePinned()
    })
    expect(result.current.navActiveId).toBe('u2')
  })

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
    const { result, box } = setup([
      [U1, makeRow(200)],
      [U2, makeRow(1000)],
    ])
    act(() => {
      box.replaceChildren()
      result.current.indexUserRows()
      result.current.updatePinned()
    })
    expect(result.current.navActiveId).toBeNull()
  })
})
