import { describe, expect, it, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { ThemePicker, ThemeOptions } from './ThemePicker'
import { useThemeStore } from '../../store/theme'

afterEach(() => {
  cleanup()
  useThemeStore.getState().setTheme('groknight')
})

describe('ThemeOptions', () => {
  it('同一开关分别切换两种主题的明暗配色，选择主题时保留明暗状态', () => {
    render(<ThemeOptions />)
    const root = document.documentElement
    const toggle = screen.getByRole('switch')
    const grok = screen.getByRole('button', { name: 'Grok' })
    const codex = screen.getByRole('button', { name: 'Codex' })
    expect(screen.getAllByRole('button')).toHaveLength(2)
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(codex)
    expect(codex).toHaveAttribute('aria-pressed', 'true')
    expect(root).toHaveAttribute('data-codex')
    expect(root.dataset.theme).toBe('codex-night')
    expect(root.style.colorScheme).toBe('dark')
    expect(document.body.style.background).toBe('rgb(31, 31, 32)')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    expect(root).toHaveAttribute('data-codex')
    expect(root.dataset.theme).toBe('codex')
    expect(root.style.colorScheme).toBe('light')
    fireEvent.click(grok)
    expect(root).not.toHaveAttribute('data-codex')
    expect(root.dataset.theme).toBe('grokday')
    fireEvent.click(toggle)
    expect(root.dataset.theme).toBe('groknight')
  })
})

describe('ThemePicker', () => {
  it('切换深色模式保留菜单，选定主题后关闭菜单', () => {
    render(<ThemePicker />)
    const trigger = screen.getByRole('button', { name: '主题' })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('switch'))
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Codex' }))
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(useThemeStore.getState().preference).toBe('codex')
  })
})
