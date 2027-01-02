import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { useChatStore } from '../../store/chat'
import type { DisplayRow } from '../../scrollback/verbGroup'
import { VerbGroupSection } from './VerbGroupSection'

class ROStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
window.ResizeObserver = ROStub as unknown as typeof ResizeObserver
window.matchMedia = window.matchMedia ?? (() => ({ matches: false })) as never

function headerRow(expanded: boolean): Extract<DisplayRow, { type: 'group_header' }> {
  return {
    type: 'group_header',
    id: 'gh_t1',
    span: {
      range: { start: 0, end: 2 },
      kind: { type: 'verb', members: 2 },
      expanded,
      anchorId: 't1',
    },
    label: { text: 'Explored 2 files', running: false, failed: false },
  }
}

describe('VerbGroupSection', () => {
  beforeEach(() => {
    useChatStore.setState({ selectEntry: vi.fn() })
  })

  it('纯收起保留组体走高度过渡直到 transitionend；混合收起立即卸载旧副本避免重复', () => {
    const onToggle = vi.fn()
    const view = render(
      <VerbGroupSection
        row={headerRow(true)}
        selected={false}
        pendingFreeze={false}
        now={0}
        onToggle={onToggle}
        expandedBody={<div>member-a</div>}
        collapsedBody={null}
      />,
    )
    expect(view.container.querySelector('[data-verb-group-header]')?.getAttribute('data-expanded')).toBe('1')
    expect(screen.getByText('member-a')).toBeInTheDocument()

    view.rerender(
      <VerbGroupSection
        row={headerRow(false)}
        selected={false}
        pendingFreeze={false}
        now={0}
        onToggle={onToggle}
        expandedBody={null}
        collapsedBody={null}
      />,
    )
    expect(view.container.querySelector('[data-verb-group-header]')?.getAttribute('data-expanded')).toBeNull()
    expect(screen.getByText('member-a')).toBeInTheDocument()

    fireEvent.transitionEnd(view.container.querySelector('.gn-collapse')!, { propertyName: 'height' })
    expect(screen.queryByText('member-a')).not.toBeInTheDocument()

    // 展开后再混合收起（保留一个手动展开的常驻成员）：不出现两份 member-b
    view.rerender(
      <VerbGroupSection
        row={headerRow(true)}
        selected={false}
        pendingFreeze={false}
        now={0}
        onToggle={onToggle}
        expandedBody={<div>member-b</div>}
        collapsedBody={null}
      />,
    )
    view.rerender(
      <VerbGroupSection
        row={headerRow(false)}
        selected={false}
        pendingFreeze={false}
        now={0}
        onToggle={onToggle}
        expandedBody={null}
        collapsedBody={<div>member-b</div>}
      />,
    )
    expect(screen.getAllByText('member-b')).toHaveLength(1)
  })

  it('吸顶状态点击收起时将滚动条对齐回组头停靠线，未吸顶时不改动滚动位置', () => {
    const onToggle = vi.fn()
    const { container } = render(
      <div data-scrollback-box="" style={{ '--gn-group-sticky-top': '80px' } as React.CSSProperties}>
        <VerbGroupSection
          row={headerRow(true)}
          selected={false}
          pendingFreeze={false}
          now={0}
          onToggle={onToggle}
          expandedBody={<div>member</div>}
          collapsedBody={null}
        />
      </div>,
    )
    const box = container.querySelector<HTMLElement>('[data-scrollback-box]')!
    const section = container.querySelector<HTMLElement>('[data-verb-group]')!
    let scrollTop = 500
    Object.defineProperty(box, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (v: number) => {
        scrollTop = v
      },
    })
    box.getBoundingClientRect = () => new DOMRect(0, 20, 400, 600)
    // dockY = 20 + 80 = 100；sectionTop = -200（已滚过停靠线 300px）
    section.getBoundingClientRect = () => new DOMRect(0, -200, 400, 900)

    fireEvent.click(screen.getByRole('button'))
    expect(scrollTop).toBe(200)
    expect(onToggle).toHaveBeenCalledWith('t1')

    // 未吸顶（sectionTop = 150 > dockY = 100）：不改 scrollTop
    scrollTop = 200
    section.getBoundingClientRect = () => new DOMRect(0, 150, 400, 900)
    fireEvent.click(screen.getByRole('button'))
    expect(scrollTop).toBe(200)
  })
})
