import { Profiler } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import { Markdown } from './Markdown'

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: async (id: string) => ({ svg: '<svg id="' + id + '"></svg>' }),
  },
}))

describe('流式 Markdown', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const advance = (ms = 100) => act(() => { vi.advanceTimersByTime(ms) })

  it('连续到达时合并解析，行内语法跨包闭合后在输出中生效，收口立即包含最后一包', () => {
    const view = render(<Markdown source="" streaming />)
    let source = '## 进展\n\n**未完'
    view.rerender(<Markdown source={source} streaming />)
    expect(view.container.querySelector('h2')).toHaveTextContent('进展')
    expect(view.container.querySelector('strong')).toBeNull()
    source += '成**'
    for (let i = 0; i < 10; i++) {
      source += String(i)
      view.rerender(<Markdown source={source} streaming />)
      advance(10)
    }
    expect(view.container.querySelector('strong')).toHaveTextContent('未完成')
    expect(view.container.textContent).not.toContain('0123456789')
    view.rerender(<Markdown source={source + ' `结束`'} />)
    expect(view.container.querySelector('code')).toHaveTextContent('结束')
    advance()
    expect(view.container.querySelector('p')?.textContent).toBe('未完成0123456789 结束')
  })

  it('长围栏内的短围栏和空行保留在代码中，闭合后高亮，追加和收口复用代码节点', async () => {
    const open = '说明\n\n````js\nconst n = 1\n\n```\n'
    const view = render(<Markdown source={open} streaming />)
    const code = () => view.container.querySelector('pre code')
    expect(code()?.textContent).toBe('const n = 1\n\n```\n')
    expect(code()?.querySelector('.hljs-keyword')).toBeNull()
    const fence = open + '````'
    view.rerender(<Markdown source={fence} streaming />)
    advance()
    await act(() => vi.dynamicImportSettled())
    const highlighted = code()
    expect(highlighted?.querySelector('.hljs-keyword')).toHaveTextContent('const')
    const closed = fence + '\n\n**下一段**'
    view.rerender(<Markdown source={closed} streaming />)
    advance()
    expect(view.container.querySelector('strong')).toHaveTextContent('下一段')
    view.rerender(<Markdown source={closed + ' 和 $a$'} streaming />)
    advance()
    await act(() => vi.dynamicImportSettled())
    expect(view.container.querySelector('.katex')).toBeTruthy()
    expect(code()).toBe(highlighted)
    view.rerender(<Markdown source={closed + ' 和 $a$'} />)
    expect(code()).toBe(highlighted)
  })

  it('长回复首包分批排版，每次显示的都是已排好的连续段落', () => {
    const paragraphs = Array.from({ length: 100 }, (_, i) => '**段落' + i + '**')
    const container = document.createElement('div')
    const batches: number[] = []
    const record = () => {
      const count = container.querySelectorAll('strong').length
      expect(container.textContent).toBe(paragraphs.slice(0, count).join('').replaceAll('**', ''))
      batches.push(count)
    }
    render(
      <Profiler id="markdown" onRender={record}>
        <Markdown source={paragraphs.join('\n\n')} streaming />
      </Profiler>,
      { container },
    )
    expect(batches[0]).toBeGreaterThan(0)
    expect(batches[0]).toBeLessThan(paragraphs.length)
    expect(batches.at(-1)).toBe(paragraphs.length)
  })

  it('大段补发在流式期间排版到末尾，收口时复用已完成的段落且不漏字、不重复', () => {
    const paragraphs = Array.from({ length: 48 }, (_, i) => '**段落' + i + '**')
    const source = paragraphs.join('\n\n') + '\n\n~~~ts\nlet x = 42'
    const view = render(<Markdown source={paragraphs[0] + '\n\n'} streaming />)
    view.rerender(<Markdown source={source} streaming />)
    advance()
    expect(view.container.querySelectorAll('strong')).toHaveLength(paragraphs.length)
    expect(view.container.querySelector('pre code')?.textContent).toBe('let x = 42')
    expect(view.container.textContent).not.toContain('**')
    const first = view.container.querySelector('strong')
    view.rerender(<Markdown source={source + '\n~~~\n\n## 完成'} />)
    expect(view.container.querySelector('h2')).toHaveTextContent('完成')
    expect(view.container.querySelector('strong')).toBe(first)
    expect(view.container.querySelectorAll('strong')).toHaveLength(paragraphs.length)
    expect(view.container.querySelector('pre code')?.textContent).toBe('let x = 42\n')
    expect(view.container.textContent?.match(/let x/g)).toHaveLength(1)
  })

  it('列表中缩进的代码保持层级，等匹配的围栏到达后再高亮', async () => {
    const open = '- 示例\n\n  ~~~js\n  const n = 2'
    const view = render(<Markdown source={open} streaming />)
    expect(view.container.querySelector('li pre code')).toHaveTextContent('const n = 2')
    expect(view.container.querySelector('.hljs-keyword')).toBeNull()
    view.rerender(<Markdown source={open + '\n  ~~~\n\n- 后续'} streaming />)
    advance()
    await act(() => vi.dynamicImportSettled())
    expect(view.container.querySelector('li pre .hljs-keyword')).toHaveTextContent('const')
    expect(view.container.querySelectorAll('ul')).toHaveLength(1)
    expect(view.container.querySelectorAll('li')).toHaveLength(2)
  })

  it('有空行的列表、表格和引用式链接在结束时与直接加载一致', () => {
    const start = '1. 甲\n\n2'
    const view = render(<Markdown source={start} streaming />)
    const list = start + '. 乙\n\n   续行\n\n| 名字 |\n| --- |\n| 值 |'
    view.rerender(<Markdown source={list} streaming />)
    advance()
    expect(view.container.querySelectorAll('ol')).toHaveLength(1)
    expect(view.container.querySelector('li:last-child')).toHaveTextContent('乙 续行')
    expect(view.container.querySelector('td')).toHaveTextContent('值')
    const full = list + '\n\n[文档][doc]\n\n[doc]: https://example.org/'
    view.rerender(<Markdown source={full} />)
    expect(view.container.querySelector('a')).toHaveAttribute('href', 'https://example.org/')
    expect(view.container.innerHTML).toBe(render(<Markdown source={full} />).container.innerHTML)
  })

  it.each(['> ', '- ', '1. '])('收口时识别 %s 中带转义括号的跨段链接定义', prefix => {
    const source = '查看 [详情][a\\]b]。'
    const view = render(<Markdown source={source} streaming />)
    const full = source + '\n\n' + prefix + '[a\\]b]: https://example.org/details'
    view.rerender(<Markdown source={full} />)
    expect(view.container.querySelector('a')).toHaveAttribute('href', 'https://example.org/details')
  })

  it('长列表跨包追加序号时维持一个列表、原始起始序号和已排好的行', () => {
    const list = Array.from({ length: 40 }, (_, i) => (i + 7) + '. `项目` ' + i).join('\n')
    const view = render(<Markdown source={list} streaming />)
    const first = view.container.querySelector('li code')
    expect(first).toHaveTextContent('项目')
    view.rerender(<Markdown source={list + '\n47'} streaming />)
    advance()
    expect(view.container.querySelector('li code')).toBe(first)
    view.rerender(<Markdown source={list + '\n47. **新增**\n\n下一段'} />)
    expect(view.container.querySelectorAll('ol')).toHaveLength(1)
    expect(view.container.querySelector('ol')).toHaveAttribute('start', '7')
    expect(view.container.querySelectorAll('li')).toHaveLength(41)
    expect(view.container.querySelector('li:last-child strong')).toHaveTextContent('新增')
    expect(view.container.querySelector('li code')).toBe(first)
  })

  it('长表格只渲染一个表头，复用已完成的行且每组沿用原列对齐', () => {
    const table = '| 标题 | 数量 |\n| :--- | ---: |\n' + '| 甲 | 2 |\n'.repeat(40)
    const view = render(<Markdown source={table} streaming />)
    const first = view.container.querySelector('tbody tr')
    view.rerender(<Markdown source={table + '| **乙** | 3 |'} streaming />)
    advance()
    expect(view.container.querySelectorAll('table')).toHaveLength(1)
    expect(view.container.querySelectorAll('thead tr')).toHaveLength(1)
    expect(view.container.querySelectorAll('tbody tr')).toHaveLength(41)
    expect(view.container.querySelector('tbody tr')).toBe(first)
    expect(view.container.querySelector('tbody tr:last-child strong')).toHaveTextContent('乙')
    expect(view.container.querySelector('tbody tr:last-child td:last-child')).toHaveAttribute('data-align', 'right')
  })

  it('平滑出字只影响活动段落，替换正文、暂停或再次开始都不残留旧字', () => {
    const view = render(<Markdown source={'# 标题\n\n逐字出现'} streaming smoothStream />)
    const title = view.container.querySelector('h1')
    expect(title?.textContent).toBe('标题')
    expect(view.container.querySelector('p')?.textContent).toBe('逐')
    for (let i = 0; i < 10; i++) advance(16)
    expect(view.container.querySelector('p')?.textContent).toBe('逐字出现')
    view.rerender(<Markdown source={'# 标题\n\n逐字出现，后续'} streaming smoothStream />)
    advance()
    expect(view.container.querySelector('h1')).toBe(title)
    view.rerender(<Markdown source="**新内容**" streaming smoothStream />)
    advance()
    expect(view.container.textContent).toBe('新内容')
    view.rerender(<Markdown source="**新内容**已停" smoothStream />)
    expect(view.container.textContent).toBe('新内容已停')
    view.rerender(<Markdown source="**新内容**已停 `恢复`" streaming smoothStream />)
    advance()
    expect(view.container.querySelector('code')).toHaveTextContent('恢复')
  })
})

describe('Markdown 正文', () => {
  it('普通段落切换到 GFM 链接、实体和列表时仍按 Markdown 解析', () => {
    const view = render(<Markdown source="检查 1 项，已完成。" />)
    expect(view.container.querySelector('p')?.textContent).toBe('检查 1 项，已完成。')
    view.rerender(<Markdown source="访问 www.example.org" />)
    expect(view.container.querySelector('a')).toHaveAttribute('href', 'http://www.example.org')
    view.rerender(<Markdown source="联系 a@example.org" />)
    expect(view.container.querySelector('a')).toHaveAttribute('href', 'mailto:a@example.org')
    view.rerender(<Markdown source="3) 甲 &amp; 乙" />)
    expect(view.container.querySelector('ol li')?.textContent).toBe('甲 & 乙')
    view.rerender(<Markdown source="已完成！" />)
    expect(view.container.innerHTML).toBe(render(<Markdown source={'已完成！\n'} />).container.innerHTML)
  })
})

describe('Markdown math', () => {
  it('$x^2$ 与 TUI 的 \\(...\\) 都渲染为 KaTeX', async () => {
    const { container } = render(<Markdown source={'$x^2$ and \\(y+1\\)'} />)
    await waitFor(() => expect(container.querySelectorAll('.katex')).toHaveLength(2))
  })

  it('单行 $$ 与 \\[...\\] 渲染为 display 数学块', async () => {
    const { container } = render(<Markdown source={'$$x^2$$\n\n\\[y+1\\]'} />)
    await waitFor(() => expect(container.querySelectorAll('.katex-display')).toHaveLength(2))
  })

  it('没有美元定界符的 math 围栏也能按块排版', async () => {
    const { container } = render(<Markdown source={'~~~math\nx^2\n~~~'} />)
    await waitFor(() => expect(container.querySelector('.katex-display')).toBeTruthy())
    expect(container.querySelector('pre')).toBeNull()
  })

  it('历史消息中代码块之后的多行公式和短公式都能排版', async () => {
    const source = [
      '```text', '\\[example\\]', '```', '',
      '由此定义待补偿对象序列：', '',
      '\\[', 'F= [v\\in D(t)\\mid', 'C(v)=\\mathrm{KEEP\\_WORLD\\_POSITION}]', '\\]', '',
      '在这个例子中：', '', '\\[ F=[sensor] \\]',
    ].join('\n')
    const { container } = render(<Markdown source={source} />)
    await waitFor(() => expect(container.querySelectorAll('.katex-display')).toHaveLength(2))
    expect(container.querySelector('pre code')).toHaveTextContent('\\[example\\]')
    expect(container.querySelector('.katex-display annotation')).toHaveTextContent('v\\in D(t)\\mid C(v)')
  })

  it('代码内的 $ 不渲染为数学', () => {
    const { container } = render(<Markdown source={'`$x$`\n\n```\n$y$\n```'} />)
    expect(container.querySelector('.katex')).toBeNull()
    expect(container.textContent).toContain('$x$')
    expect(container.textContent).toContain('$y$')
  })

  it('代码高亮仍然生效', async () => {
    const { container } = render(<Markdown source={'```js\nconst x = 1\n```'} />)
    await waitFor(() => expect(container.querySelector('code.hljs')).not.toBeNull())
  })
})

describe('静态 Markdown', () => {
  it('助手回复中未标语言的流程图只在围栏闭合后绘制，显式 text 代码块保留源码', async () => {
    const diagram = 'flowchart TD\n    A[读取独立验收标准] --> B[创建 Blender 场景临时副本]\n\n    style A fill:#fff2cc,stroke:#d6b656\n'
    const open = '```\n' + diagram
    const view = render(<Markdown workspaceFiles source={open} streaming />)
    expect(view.container.querySelector('pre code')).toHaveTextContent('flowchart TD')
    view.rerender(<Markdown workspaceFiles source={open + '```'} />)
    await waitFor(() => expect(view.container.querySelector('svg')).toBeInTheDocument())
    view.rerender(<Markdown workspaceFiles source={'```text\n' + diagram + '```'} />)
    expect(view.container.querySelector('pre code')).toHaveTextContent('flowchart TD')
  })

  it.each([
    '1. 流程\n\n   ```mermaid\n   flowchart TD\n       A --> B\n   ```',
    '> > ~~~mermaid\r\n> > flowchart TD\r\n> >     A --> B\r\n> > ~~~~',
    '````mermaid\nflowchart TD\n    A --> B\n````',
  ])('按 Markdown 解析出的围栏渲染 Mermaid，替换整个代码块 %s', async source => {
    const { container } = render(<Markdown source={source} />)
    await waitFor(() => expect(container.querySelector('svg')).toBeInTheDocument())
    expect(container.querySelector('pre')).toBeNull()
  })

  it('相同源码的第二个 Mermaid 围栏尚未闭合时只渲染第一张图', async () => {
    const open = '```mermaid\nflowchart TD\n    A --> B\n'
    const { container } = render(<Markdown source={open + '```\n\n' + open} />)
    await waitFor(() => expect(container.querySelector('svg')).toBeInTheDocument())
    expect(container.querySelectorAll('svg')).toHaveLength(1)
    expect(container.querySelector('pre code')).toHaveTextContent('A --> B')
  })

  it('长文档中的链接能使用另一段引用块里的定义', async () => {
    const doc = [
      '## 概述',
      '普通段落文本内容。'.repeat(200),
      '请查看 [文档链接][ref-doc]。',
      '~~~js\nconst ok = true\n~~~',
      '> [ref-doc]: https://example.com/docs',
    ].join('\n\n')
    const { container } = render(<Markdown source={doc} />)
    expect(container.querySelector('a')).toHaveAttribute('href', 'https://example.com/docs')
    await waitFor(() => expect(container.querySelector('code.hljs')).not.toBeNull())
  })

  it('不同视图同时显示相同的 Mermaid 图时各有独立的 SVG ID', async () => {
    const src = '```mermaid\ngraph LR\n  A-->B\n```'
    const first = render(<Markdown source={src} />)
    await waitFor(() => expect(first.container.querySelector('svg[id]')).not.toBeNull())
    const second = render(<Markdown source={src} />)
    await waitFor(() => expect(second.container.querySelector('svg[id]')).not.toBeNull())
    expect(second.container.querySelector('svg[id]')?.id).not.toBe(first.container.querySelector('svg[id]')?.id)
  })
})
