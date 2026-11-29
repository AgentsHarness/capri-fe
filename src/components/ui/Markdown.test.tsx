import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { Markdown } from './Markdown'

describe('Markdown math', () => {
  it('$x^2$ 与 TUI 的 \\(...\\) 都渲染为 KaTeX', () => {
    const { container } = render(<Markdown source={'$x^2$ and \\(y+1\\)'} />)
    expect(container.querySelectorAll('.katex')).toHaveLength(2)
  })

  it('单行 $$ 与 \\[...\\] 渲染为 display 数学块', () => {
    const { container } = render(<Markdown source={'$$x^2$$\n\n\\[y+1\\]'} />)
    expect(container.querySelectorAll('.katex-display')).toHaveLength(2)
  })

  it('代码内的 $ 不渲染为数学', () => {
    const { container } = render(<Markdown source={'`$x$`\n\n```\n$y$\n```'} />)
    expect(container.querySelector('.katex')).toBeNull()
    expect(container.textContent).toContain('$x$')
    expect(container.textContent).toContain('$y$')
  })

  it('代码高亮仍然生效', () => {
    const { container } = render(<Markdown source={'```js\nconst x = 1\n```'} />)
    expect(container.querySelector('code.hljs')).not.toBeNull()
  })
})
