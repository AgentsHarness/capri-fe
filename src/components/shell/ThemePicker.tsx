import { useState } from 'react'
import { Check, ChevronDown, Palette } from 'lucide-react'
import { THEMES, useCodexTheme, useThemeStore } from '../../store/theme'
import type { ThemeId } from '../../theme/tokens'
import { chromeBtnClass } from '../../theme/layout'

const OPTIONS: { id: ThemeId; label: string; hint: string }[] = [
  { id: 'auto', label: 'Auto', hint: 'Follow system light/dark' },
  ...THEMES.map((t) => ({
    id: t.id as ThemeId,
    label: t.name,
    hint: t.description,
  })),
]

/**
 * Theme option rows — shared by the standalone ThemePicker dropdown and
 * the mobile top-bar "更多" menu (inline accordion), so both offer the
 * same choices. `onSelect` fires after a choice is applied (used to
 * close the enclosing panel).
 */
export function ThemeOptions({ onSelect }: { onSelect?: (id: ThemeId) => void }) {
  const preference = useThemeStore((s) => s.preference)
  const codex = useCodexTheme()
  const setTheme = useThemeStore((s) => s.setTheme)

  return (
    <>
      {OPTIONS.map((opt) => {
        const active = preference === opt.id
        const swatch =
          opt.id === 'auto'
            ? null
            : THEMES.find((t) => t.id === opt.id)?.tokens
        return (
          <button
            key={opt.id}
            aria-pressed={active}
            type="button"
            onClick={() => {
              setTheme(opt.id)
              onSelect?.(opt.id)
            }}
            className={`gn-theme-option flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] hover:bg-gn-bg-highlight ${ active ? 'bg-gn-bg-highlight/60' : '' }`}
          >
            {swatch ? (
              <span
                className="h-4 w-4 shrink-0 rounded border border-gn-prompt-border"
                style={{
                  background: `linear-gradient(135deg, ${swatch.bgBase} 50%, ${swatch.magenta} 50%)`,
                }}
              />
            ) : (
              <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded border border-gn-prompt-border text-[9px] text-gn-muted">
                A
              </span>
            )}
            <div className="min-w-0 flex-1">
              <div className={`truncate ${active ? 'text-gn-magenta' : 'text-gn-fg'}`}>
                {opt.label}
                {active && !codex && ' ·'}
              </div>
              <div className="truncate text-[10px] text-gn-muted">{opt.hint}</div>
            </div>
            {active && codex && <Check size={16} aria-hidden />}
          </button>
        )
      })}
    </>
  )
}

export function ThemePicker() {
  const preference = useThemeStore((s) => s.preference)
  const resolved = useThemeStore((s) => s.resolved)
  const [open, setOpen] = useState(false)

  const currentLabel =
    preference === 'auto'
      ? `Auto (${THEMES.find((t) => t.id === resolved)?.name ?? resolved})`
      : THEMES.find((t) => t.id === preference)?.name ?? preference

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-pressed={open}
        className={chromeBtnClass(open)}
        title="Theme"
      >
        {/* 窄屏只放图标：访客顶栏那一行还要塞 host、只读徽标与令牌入口，
            「theme」这个词会把整行挤到换行。桌面仍是完整主题名。 */}
        <span className="hidden sm:inline truncate max-w-[7rem]">{currentLabel}</span>
        <Palette size={13} strokeWidth={2} className="sm:hidden" aria-hidden />
        <ChevronDown size={12} strokeWidth={2} className="shrink-0 text-gn-gutter" aria-hidden />
      </button>
      {open && (
        <>
          <button
            type="button"
            className="fixed inset-0 z-30 cursor-default"
            aria-label="close theme menu"
            onClick={() => setOpen(false)}
          />
          <div className="absolute right-0 top-full z-40 mt-1 w-64 max-w-[90vw] max-h-[75dvh] overflow-y-auto! gn-menu gn-theme-menu">
            <div className="px-3 pb-1 pt-1.5 text-[10px] uppercase tracking-wider text-gn-gutter">
              {resolved === 'codex' ? '主题' : 'theme'}
            </div>
            <ThemeOptions onSelect={() => setOpen(false)} />
          </div>
        </>
      )}
    </div>
  )
}
