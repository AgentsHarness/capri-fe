import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { usePins } from '../../store/historyPins'
import { AnimatedCollapse } from './AnimatedCollapse'

class ROStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
window.ResizeObserver = window.ResizeObserver ?? (ROStub as unknown as typeof ResizeObserver)

describe('AnimatedCollapse', () => {
  it('回放已展开内容时先按自然高度排版，之后使用尺寸通知里的实际高度', () => {
    let resize!: (entries: Partial<ResizeObserverEntry>[]) => void
    vi.stubGlobal('ResizeObserver', class extends ROStub {
      constructor(callback: typeof resize) {
        super()
        resize = callback
      }
    })
    try {
      const { container } = render(<AnimatedCollapse open>输出</AnimatedCollapse>)
      const box = container.querySelector<HTMLElement>('.gn-collapse')!
      expect(box.style.getPropertyValue('--gn-collapse-h')).toBe('')
      for (const blockSize of [42.5, 81]) {
        resize([{ borderBoxSize: [{ blockSize, inlineSize: 200 }] }])
        expect(box.style.getPropertyValue('--gn-collapse-h')).toBe(blockSize + 'px')
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('高度过渡结束后立刻卸载正文', () => {
    const r = render(
      <AnimatedCollapse open>
        <div>body</div>
      </AnimatedCollapse>,
    )
    expect(screen.getByText('body')).toBeInTheDocument()

    r.rerender(
      <AnimatedCollapse open={false}>
        <div>body</div>
      </AnimatedCollapse>,
    )
    expect(screen.getByText('body')).toBeInTheDocument()

    fireEvent.transitionEnd(r.container.querySelector('.gn-collapse')!, {
      propertyName: 'height',
    })
    expect(screen.queryByText('body')).not.toBeInTheDocument()
  })

  it('uiMotion 关闭时收起立即卸载正文', () => {
    const prev = usePins.getState().fePrefs
    usePins.setState({ fePrefs: { ...prev, uiMotion: false } })
    try {
      const r = render(
        <AnimatedCollapse open>
          <div>body</div>
        </AnimatedCollapse>,
      )
      expect(screen.getByText('body')).toBeInTheDocument()

      r.rerender(
        <AnimatedCollapse open={false}>
          <div>body</div>
        </AnimatedCollapse>,
      )
      expect(screen.queryByText('body')).not.toBeInTheDocument()
    } finally {
      usePins.setState({ fePrefs: prev })
    }
  })

  it('收起态不挂载正文，展开后才出现', () => {
    const r = render(
      <AnimatedCollapse open={false}>
        <div>body</div>
      </AnimatedCollapse>,
    )
    expect(screen.queryByText('body')).not.toBeInTheDocument()

    r.rerender(
      <AnimatedCollapse open>
        <div>body</div>
      </AnimatedCollapse>,
    )
    expect(screen.getByText('body')).toBeInTheDocument()
  })

  it('关闭过渡结束后清空旧子树，再次展开渲染新内容', () => {
    const r = render(
      <AnimatedCollapse open>
        <div>first</div>
      </AnimatedCollapse>,
    )
    expect(screen.getByText('first')).toBeInTheDocument()

    r.rerender(
      <AnimatedCollapse open={false}>
        <div>second</div>
      </AnimatedCollapse>,
    )
    expect(screen.getByText('first')).toBeInTheDocument()
    fireEvent.transitionEnd(r.container.querySelector('.gn-collapse')!, {
      propertyName: 'height',
    })
    expect(screen.queryByText('first')).not.toBeInTheDocument()

    r.rerender(
      <AnimatedCollapse open>
        <div>second</div>
      </AnimatedCollapse>,
    )
    expect(screen.getByText('second')).toBeInTheDocument()
  })
})
