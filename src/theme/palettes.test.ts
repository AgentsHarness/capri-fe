import { describe, expect, it } from 'vitest'
import { THEMES, getTheme } from './palettes'
import { tokensToCssVars, applyTokens, acquireDarkStatusBar } from './tokens'

describe('主题配色', () => {
  it.each(THEMES)('$name 明暗配色都有完整的颜色变量', family => {
    for (const mode of ['light', 'dark'] as const) {
      const theme = getTheme(family[mode])
      expect(theme.family.id).toBe(family.id)
      expect(theme.polarity).toBe(mode)
      expect(Object.keys(theme.tokens).length).toBeGreaterThan(30)
      for (const color of Object.values(theme.tokens)) expect(color).toMatch(/^#[0-9a-f]{6}$/)
    }
  })
})

describe('tokensToCssVars / applyTokens', () => {
  it('映射 CSS 变量键名', () => {
    const vars = tokensToCssVars(getTheme('groknight').tokens)
    expect(vars['--color-gn-bg']).toBe(getTheme('groknight').tokens.bg)
    expect(vars['--color-gn-accent-running']).toBe(getTheme('groknight').tokens.magenta)
    expect(vars['--color-gn-warning']).toBe(getTheme('groknight').tokens.yellow)
  })

  it('applyTokens 写入 document 样式', () => {
    const meta = document.createElement('meta')
    meta.name = 'theme-color'
    document.head.appendChild(meta)
    applyTokens(getTheme('codex-night').tokens, 'dark')
    const root = document.documentElement.style
    expect(root.getPropertyValue('--color-gn-bg')).toBe(getTheme('codex-night').tokens.bg)
    expect(root.colorScheme).toBe('dark')
    // jsdom 会把 hex 序列化为 rgb
    expect(document.body.style.background).toBe('rgb(31, 31, 32)')
    expect(document.body.style.color).toBe('rgb(240, 240, 241)')
    expect(meta.getAttribute('content')).toBe(getTheme('codex-night').tokens.bgBase)
    document.head.removeChild(meta)
  })

  it('acquireDarkStatusBar 在引用持有期间保持 bgDark 并跟随主题切换', () => {
    const meta = document.createElement('meta')
    meta.name = 'theme-color'
    document.head.appendChild(meta)
    try {
      applyTokens(getTheme('codex').tokens, 'light')
      expect(meta.getAttribute('content')).toBe(getTheme('codex').tokens.bgBase)

      const releaseA = acquireDarkStatusBar()
      expect(meta.getAttribute('content')).toBe(getTheme('codex').tokens.bgDark)

      const releaseB = acquireDarkStatusBar()
      applyTokens(getTheme('codex-night').tokens, 'dark')
      expect(meta.getAttribute('content')).toBe(getTheme('codex-night').tokens.bgDark)

      releaseA()
      releaseA()
      expect(meta.getAttribute('content')).toBe(getTheme('codex-night').tokens.bgDark)

      releaseB()
      expect(meta.getAttribute('content')).toBe(getTheme('codex-night').tokens.bgBase)
    } finally {
      document.head.removeChild(meta)
    }
  })
})
