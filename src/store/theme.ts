import { create } from 'zustand'
import { loadStr, saveStr } from '../lib/storage'
import { KEY } from '../lib/keys'
import { applyTokens } from '../theme/tokens'
import { DEFAULT_THEME_ID, getTheme, type ThemeId } from '../theme/palettes'

type ThemeState = {
  preference: ThemeId
  setTheme: (id: ThemeId) => void
  toggleDarkMode: () => void
  init: () => () => void
}

function apply(id: ThemeId) {
  const { tokens, polarity, family } = getTheme(id)
  applyTokens(tokens, polarity)
  document.documentElement.dataset.theme = id
  document.documentElement.toggleAttribute('data-codex', family.id === 'codex')
  document.documentElement.dataset.polarity = polarity
}

export const useThemeStore = create<ThemeState>((set, get) => ({
  preference: DEFAULT_THEME_ID,
  setTheme: (id) => {
    saveStr(KEY.theme, id)
    apply(id)
    set({ preference: id })
  },
  toggleDarkMode: () => {
    const { family, polarity } = getTheme(get().preference)
    get().setTheme(polarity === 'dark' ? family.light : family.dark)
  },
  init: () => {
    const restore = () => {
      const saved = loadStr(KEY.theme)
      // 旧版 Auto 按当前系统外观迁移一次，其余已移除的旧主题回落到默认的 Codex 浅色。
      const preference = saved === 'auto'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches ? 'codex-night' : DEFAULT_THEME_ID
        : getTheme(saved).id
      if (saved && saved !== preference) saveStr(KEY.theme, preference)
      apply(preference)
      set({ preference })
    }
    restore()
    const onStorage = (event: StorageEvent) => {
      if (event.key === KEY.theme) restore()
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  },
}))

export function useActiveTheme() {
  return useThemeStore(state => getTheme(state.preference))
}

export function useCodexTheme() {
  return useThemeStore(state => getTheme(state.preference).family.id === 'codex')
}

export function canShowCodexDialog() {
  return getTheme(useThemeStore.getState().preference).family.id === 'codex'
    && typeof HTMLDialogElement !== 'undefined'
    && typeof HTMLDialogElement.prototype.showModal === 'function'
}
