import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { SessionStateIcon } from './SessionStateIcon'

describe('SessionStateIcon', () => {
  it('工作区汇总由父级提供运行数，图标不重复播报', () => {
    const { container } = render(<SessionStateIcon state="active" pending={false} />)
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true')
    expect(container.textContent).toBe('')
  })

  it('等待用户处理时优先显示菱形，隐藏之前的运行阶段', () => {
    const { container, queryByRole } = render(<SessionStateIcon state="active" sessionId="run" pending />)
    expect(container.querySelector('svg')).not.toBeNull()
    expect(queryByRole('img')).toBeNull()
  })

  it('idle → 不画图标，只留等宽占位（标题列仍对齐）', () => {
    const { container } = render(<SessionStateIcon state="idle" pending={false} />)
    expect(container.querySelector('svg')).toBeNull()
    expect(container.textContent).toBe('')
    expect(container.querySelector('span')?.className).toContain('w-[1.25em]')
  })
})
