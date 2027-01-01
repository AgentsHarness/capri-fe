// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { normalizeMathDelimiters } from './mathDelimiters'

describe('normalizeMathDelimiters', () => {
  it('$$...$$ 保留并整理内容', () => {
    expect(normalizeMathDelimiters('a $$  x+y  $$ b')).toBe('a $$x+y$$ b')
  })

  it('$...$（非空白开头）归一', () => {
    expect(normalizeMathDelimiters('a $x$ b')).toBe('a $x$ b')
  })

  it('\\(...\\) / \\[...\\] → $ 形式', () => {
    expect(normalizeMathDelimiters('a \\(x+y\\) b')).toBe('a $x+y$ b')
    expect(normalizeMathDelimiters('\\[x+y\\]')).toBe('$$\nx+y\n$$')
  })

  it('\\begin{equation*}…\\end{equation*} → $$ 形式', () => {
    expect(normalizeMathDelimiters('\\begin{equation*}\nx+y\n\\end{equation*}')).toBe(
      '$$\nx+y\n$$',
    )
  })

  it('行首 $$ 输出为 remark-math 的 display 块', () => {
    expect(normalizeMathDelimiters('$$x+y$$')).toBe('$$\nx+y\n$$')
    expect(normalizeMathDelimiters('a $$x+y$$ b')).toBe('a $$x+y$$ b')
  })

  it('多行内容 join，数学内反斜杠原样保留', () => {
    expect(normalizeMathDelimiters('$a\\\\b\nc$')).toBe('$a\\\\b c$')
    expect(normalizeMathDelimiters('$\\frac{a}{b}$')).toBe('$\\frac{a}{b}$')
  })

  it('未闭合分隔符原样保留', () => {
    expect(normalizeMathDelimiters('a $x b')).toBe('a $x b')
    expect(normalizeMathDelimiters('a \\(x b')).toBe('a \\(x b')
    expect(normalizeMathDelimiters('$$x')).toBe('$$x')
    // 转义 \\ 对不触发开符
    expect(normalizeMathDelimiters('a \\\\( b')).toBe('a \\\\( b')
  })

  it('代码块 / 行内代码不转换', () => {
    expect(normalizeMathDelimiters('```\n$x$\n```')).toBe('```\n$x$\n```')
    expect(normalizeMathDelimiters('~~~\n$x$\n~~~')).toBe('~~~\n$x$\n~~~')
    expect(normalizeMathDelimiters('`$x$`')).toBe('`$x$`')
  })

  it('$ 转义美元不是开符', () => {
    expect(normalizeMathDelimiters('\\$5')).toBe('\\$5')
  })

  it('只在匹配的行内代码结束后恢复同一行的公式转换', () => {
    const code = '``a`\\(b\\)``'
    expect(normalizeMathDelimiters(code + ' \\(x\\)')).toBe(code + ' $x$')
  })

  it('围栏必须同类、足够长且独占一行才能结束代码块', () => {
    const code = '~~~~text\r\n~~~\r\n```\r\n~~~~ more\r\n\\[x\\]\r\n  ~~~~~ \r\n'
    expect(normalizeMathDelimiters(code + '\\[y\\]')).toBe(code + '$$\ny\n$$')
  })
})
