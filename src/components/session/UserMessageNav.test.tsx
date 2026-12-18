import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { createRef } from 'react'
import { useChatStore } from '../../store/chat'
import { UserMessageNav, type UserMessageNavItem } from './UserMessageNav'

function items(n: number): UserMessageNavItem[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    seq: i * 10,
    preview: `消息 ${i}`,
    turnIdx: i,
    loaded: true,
  }))
}

/**
 * jsdom 无 matchMedia → isTouchUi() 默认 false（桌面）。触控用例临时改写
 * 让 `(hover: none), (pointer: coarse)` 命中。
 */
function stubTouchUi() {
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

describe('UserMessageNav', () => {
  const originalMatchMedia = window.matchMedia

  afterEach(() => {
    vi.useRealTimers()
    window.matchMedia = originalMatchMedia
  })

  it('少于 2 条用户消息 → null（MIN_TURNS）', () => {
    const { container } = render(
      <UserMessageNav items={items(1)} activeId={null} onJump={vi.fn()} />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('桌面悬停切换单轮预览，移出轨道收起，点击刻度直接跳转', () => {
    const onJump = vi.fn()
    const turns = items(3)
    turns[0].reply = { id: 'a0', text: '第一轮回答' }
    turns[1].reply = { id: 'a1', text: '第二轮回答' }
    const { container } = render(<UserMessageNav items={turns} activeId="m1" onJump={onJump} />)
    const [first, second] = screen.getAllByRole('button')
    expect(second).toHaveAttribute('aria-current', 'true')
    expect(first).not.toHaveAttribute('aria-current')
    expect(screen.queryByText('第一轮回答')).toBeNull()
    fireEvent.mouseEnter(first)
    expect(first).toHaveAccessibleDescription(/第一轮回答/)
    fireEvent.mouseEnter(second)
    expect(screen.queryByText('第一轮回答')).toBeNull()
    expect(second).toHaveAccessibleDescription(/第二轮回答/)
    fireEvent.mouseLeave(container.querySelector('[data-user-nav-zone]')!)
    expect(screen.queryByText('第二轮回答')).toBeNull()
    expect(onJump).not.toHaveBeenCalled()
    fireEvent.click(first)
    expect(onJump).toHaveBeenCalledWith(turns[0])
  })

  it('仅将同一条流式回答的增量并入预览，点击卡片也能跳转', () => {
    const turns = items(2)
    turns[1].reply = { id: 'a1', text: '开头' }
    const onJump = vi.fn()
    const before = useChatStore.getState().liveStream
    try {
      render(<UserMessageNav items={turns} activeId="m1" onJump={onJump} />)
      fireEvent.mouseEnter(screen.getAllByRole('button')[1])
      act(() => useChatStore.setState({ liveStream: { entryId: 'thought', text: '思考' } }))
      expect(screen.getByText('开头')).toBeInTheDocument()
      act(() => useChatStore.setState({ liveStream: { entryId: 'a1', text: '后续' } }))
      fireEvent.click(screen.getByText('开头后续'))
      expect(onJump).toHaveBeenCalledWith(turns[1])
      expect(screen.queryByText('开头后续')).toBeNull()
    } finally {
      useChatStore.setState({ liveStream: before })
    }
  })

  it('长对话折叠时只显示当前轮附近的 28 条，浏览时可跳到窗口外', () => {
    const turns = items(40)
    const onJump = vi.fn()
    render(<UserMessageNav items={turns} activeId="m39" onJump={onJump} />)
    const ticks = screen.getAllByRole('button')
    expect(ticks).toHaveLength(28)
    const current = ticks[27]
    expect(ticks.filter((tick) => tick.tabIndex === 0)).toEqual([current])
    act(() => current.focus())
    fireEvent.keyDown(current, { key: 'ArrowUp' })
    expect(ticks[26]).toHaveFocus()
    expect(ticks[26]).toHaveAccessibleDescription('消息 38')
    fireEvent.keyDown(ticks[26], { key: 'Escape' })
    expect(screen.queryByText('消息 38')).toBeNull()
    expect(onJump).not.toHaveBeenCalled()
    fireEvent.mouseEnter(current)
    fireEvent.click(screen.getByLabelText('跳转到消息 1：消息 0'))
    expect(onJump).toHaveBeenCalledWith(turns[0])
  })

  it('短目录上的滚轮转发给对话，触顶时重派发，长目录独立滚动', () => {
    const boxRef = createRef<HTMLDivElement>()
    render(
      <div>
        <div ref={boxRef} />
        <UserMessageNav items={items(3)} activeId={null} onJump={vi.fn()} scrollParentRef={boxRef} />
      </div>,
    )
    const box = boxRef.current!
    const tick = screen.getAllByRole('button')[0]
    fireEvent.wheel(tick, { deltaY: 50 })
    expect(box.scrollTop).toBe(50)
    Object.defineProperty(box, 'scrollTop', { configurable: true, get: () => 0, set: () => {} })
    const wheel = vi.fn()
    box.addEventListener('wheel', wheel)
    fireEvent.wheel(tick, { deltaY: -50 })
    expect(wheel).toHaveBeenCalledWith(expect.objectContaining({ deltaY: -50 }))
    Object.defineProperty(tick.parentElement!, 'scrollHeight', { value: 400 })
    fireEvent.wheel(tick, { deltaY: -50 })
    expect(wheel).toHaveBeenCalledTimes(1)
  })

  it('预览未加载轮不触发加载，点击传递原始 seq', () => {
    const onJump = vi.fn()
    const turns = items(2)
    turns[0] = { id: 'prompt:0', seq: 0, preview: '最早一轮', turnIdx: 0, loaded: false }
    const { rerender } = render(<UserMessageNav items={turns} activeId="m1" onJump={onJump} />)
    const tick = screen.getAllByRole('button')[0]
    fireEvent.mouseEnter(tick)
    expect(tick).toHaveAccessibleDescription(/最早一轮/)
    expect(onJump).not.toHaveBeenCalled()
    fireEvent.click(tick)
    expect(onJump).toHaveBeenCalledWith(turns[0])

    const loaded = { ...turns[0], id: 'm0', loaded: true, reply: { id: 'a0', text: '历史回答' } }
    rerender(<UserMessageNav items={[loaded, turns[1]]} activeId="m0" onJump={onJump} />)
    const current = screen.getAllByRole('button')[0]
    fireEvent.mouseEnter(current)
    expect(screen.queryByText('历史回答')).toBeNull()
    fireEvent.mouseMove(current)
    expect(screen.getByText('历史回答')).toBeInTheDocument()
  })

  describe('触控（滚动显现 + 点击展开）', () => {
    beforeEach(() => {
      stubTouchUi()
      vi.useFakeTimers()
    })

    function renderTouch() {
      const onJump = vi.fn()
      const turns = items(40)
      render(
        <div>
          <div data-scrollback-box data-testid="box" />
          <UserMessageNav items={turns} activeId="m39" onJump={onJump} />
        </div>,
      )
      const box = screen.getByTestId('box')
      const trigger = screen.getByLabelText('打开用户消息目录')
      return { box, trigger, onJump, turns }
    }

    it('滚动显现轨道，悬停不展开，2s 空闲后淡出', () => {
      const { box, trigger } = renderTouch()
      expect(trigger).toBeDisabled()
      fireEvent.scroll(box)
      expect(trigger).toBeEnabled()
      fireEvent.mouseEnter(trigger)
      expect(screen.queryByRole('list')).toBeNull()
      act(() => vi.advanceTimersByTime(2000))
      expect(trigger).toBeDisabled()
    })

    it('展开完整目录后保持显示，点外侧收起并重启淡出计时', () => {
      const { box, trigger } = renderTouch()
      fireEvent.scroll(box)
      fireEvent.click(trigger)
      act(() => vi.advanceTimersByTime(3000))
      expect(screen.getAllByRole('listitem')).toHaveLength(40)
      expect(screen.getByText('消息 39').parentElement).toHaveAttribute('aria-current', 'true')
      fireEvent.pointerDown(box)
      expect(screen.queryByRole('list')).toBeNull()
      expect(trigger).toBeEnabled()
      act(() => vi.advanceTimersByTime(2000))
      expect(trigger).toBeDisabled()
    })

    it('点选窗口外的轮次跳转，随后收起目录', () => {
      const { box, trigger, onJump, turns } = renderTouch()
      fireEvent.scroll(box)
      fireEvent.click(trigger)
      expect(onJump).not.toHaveBeenCalled()
      fireEvent.click(screen.getByText('消息 0'))
      expect(onJump).toHaveBeenCalledWith(turns[0])
      expect(screen.queryByRole('list')).toBeNull()
    })
  })
})
