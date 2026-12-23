import { describe, expect, it, vi, afterEach } from 'vitest'
import { useThemeStore } from './theme'

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.removeItem('capri-fe.theme')
})

describe('useThemeStore', () => {
  it.each(['groknight', 'grokday', 'codex', 'codex-night'])('恢复原有 %s 设置', (theme) => {
    localStorage.setItem('capri-fe.theme', theme)
    const off = useThemeStore.getState().init()
    expect(document.documentElement.dataset.theme).toBe(theme)
    off()
  })

  it.each(['tokyonight', 'rosepine-moon', 'oscura-midnight'])('旧主题 %s 回落到 Codex 浅色', (theme) => {
    localStorage.setItem('capri-fe.theme', theme)
    const off = useThemeStore.getState().init()
    expect(localStorage.getItem('capri-fe.theme')).toBe('codex')
    expect(document.documentElement.dataset.theme).toBe('codex')
    off()
  })

  it.each([true, false])('旧版 Auto 按系统明暗迁移一次，深色为 %s', dark => {
    localStorage.setItem('capri-fe.theme', 'auto')
    vi.stubGlobal('matchMedia', () => ({ matches: dark }))
    const off = useThemeStore.getState().init()
    expect(localStorage.getItem('capri-fe.theme')).toBe(dark ? 'codex-night' : 'codex')
    off()
  })

  it('默认 Codex 浅色，跨标签页同步并保存当前主题的明暗切换', () => {
    const off = useThemeStore.getState().init()
    expect(document.documentElement.dataset.theme).toBe('codex')
    localStorage.setItem('capri-fe.theme', 'codex-night')
    window.dispatchEvent(new StorageEvent('storage', { key: 'capri-fe.theme', newValue: 'codex-night' }))
    expect(document.documentElement.dataset.theme).toBe('codex-night')
    useThemeStore.getState().toggleDarkMode()
    expect(localStorage.getItem('capri-fe.theme')).toBe('codex')
    expect(document.documentElement.dataset.polarity).toBe('light')
    off()
  })
})
