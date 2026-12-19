import { useState } from 'react'
import { Check, Moon, Palette } from 'lucide-react'
import { useActiveTheme, useThemeStore } from '../../store/theme'
import { THEMES } from '../../theme/palettes'
import { chromeBtnClass } from '../../theme/layout'
import { ToggleTabs } from '../panels/settings/SettingsRows'
import { AgentIcon } from '../ui/AgentIcon'

/** 桌面主题菜单和移动端「更多」共用。切换明暗时保持菜单打开。 */
export function ThemeOptions({ onSelect }: { onSelect?: () => void }) {
  const { family, polarity } = useActiveTheme()
  const setTheme = useThemeStore(s => s.setTheme)
  const toggleDarkMode = useThemeStore(s => s.toggleDarkMode)
  const modeLabel = family.id === 'codex' ? '深色模式' : 'Dark Mode'

  return (
    <>
      {THEMES.map(theme => {
        const active = family.id === theme.id
        return (
          <button
            key={theme.id}
            type="button"
            aria-pressed={active}
            onClick={() => {
              setTheme(theme[polarity])
              onSelect?.()
            }}
            className="gn-theme-option flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] text-gn-fg hover:bg-gn-bg-highlight aria-pressed:bg-gn-bg-highlight/60"
          >
            <AgentIcon id={theme.id} size={16} />
            <span className="flex-1">{theme.name}</span>
            {active && <Check size={15} aria-hidden />}
          </button>
        )
      })}
      <div className="my-1 border-t border-gn-prompt-border" />
      <label className="gn-theme-option flex cursor-pointer items-center gap-2 px-3 py-2 text-[12px] text-gn-fg">
        <Moon size={16} aria-hidden />
        <span className="flex-1">{modeLabel}</span>
        <ToggleTabs on={polarity === 'dark'} title={modeLabel} onClick={toggleDarkMode} />
      </label>
    </>
  )
}

export function ThemePicker() {
  const { family } = useActiveTheme()
  const [open, setOpen] = useState(false)

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-pressed={open}
        aria-label="主题"
        className={chromeBtnClass(open)}
        title="Theme"
      >
        <Palette size={16} strokeWidth={1.8} aria-hidden />
      </button>
      {open && (
        <>
          <button
            type="button"
            className="fixed inset-0 z-30 cursor-default"
            aria-label="close theme menu"
            onClick={() => setOpen(false)}
          />
          <div className="absolute right-0 top-full z-40 mt-1 w-48 max-w-[90cqw] max-h-[75cqh] overflow-y-auto! gn-menu gn-theme-menu">
            <div className="px-3 pb-1 pt-1.5 text-[10px] uppercase tracking-wider text-gn-gutter">
              {family.id === 'codex' ? '主题' : 'theme'}
            </div>
            <ThemeOptions onSelect={() => setOpen(false)} />
          </div>
        </>
      )}
    </div>
  )
}
