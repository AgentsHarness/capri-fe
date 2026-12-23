import type { ThemeTokens } from './tokens'

function hex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
  )
}

const groknight: ThemeTokens = {
  // groknight.rs
  bg: hex(10, 10, 10),
  bgBase: hex(20, 20, 20),
  bgDark: hex(12, 12, 12),
  bgHighlight: hex(36, 36, 36),
  bgCode: hex(28, 28, 28),
  bgHover: hex(44, 44, 44),
  bgVisual: hex(54, 54, 54),
  fg: hex(225, 225, 225),
  fg2: hex(200, 200, 200),
  muted: hex(108, 108, 108),
  gray: hex(120, 120, 120),
  grayDim: hex(88, 88, 88),
  gutter: hex(65, 65, 65),
  magenta: hex(187, 154, 247),
  blue: hex(122, 162, 247),
  cyan: hex(125, 207, 255),
  green: hex(158, 206, 106),
  green1: hex(115, 218, 202),
  orange: hex(255, 158, 100),
  yellow: hex(224, 175, 104),
  red: hex(247, 118, 142),
  teal: hex(26, 188, 156),
  purple: hex(157, 124, 216),
  plan: hex(255, 219, 141),
  promptBorder: hex(50, 50, 55),
  promptBorderActive: hex(80, 80, 88),
  selection: hex(60, 60, 65),
  hoverBorder: hex(30, 30, 34), // groknight hover_border
  diffDelBg: hex(66, 14, 20),
  diffDelFg: hex(247, 118, 142),
  diffInsBg: hex(6, 56, 6),
  diffInsFg: hex(158, 206, 106),
  link: hex(122, 166, 218),
  mdCode: hex(58, 149, 171),
}

const grokday: ThemeTokens = {
  // grokday.rs — light counterpart (pure-white bg, grays shifted +10 to match)
  bg: hex(255, 255, 255),
  // bgBase 是页面可见主背景（body / 主框架），同样纯白
  bgBase: hex(255, 255, 255),
  // 其余灰色背景层统一 #F5F5F5（扁平两层色调：纯白底 + 浅灰面）
  bgDark: hex(245, 245, 245),
  bgHighlight: hex(245, 245, 245),
  bgCode: hex(245, 245, 245),
  bgHover: hex(245, 245, 245),
  bgVisual: hex(245, 245, 245),
  fg: hex(38, 38, 38),
  fg2: hex(68, 68, 68),
  muted: hex(128, 128, 128),
  gray: hex(108, 108, 108),
  grayDim: hex(175, 175, 175),
  gutter: hex(188, 188, 188),
  magenta: hex(125, 75, 198),
  blue: hex(47, 100, 210),
  cyan: hex(0, 130, 170),
  green: hex(55, 142, 35),
  green1: hex(12, 148, 124),
  orange: hex(195, 105, 30),
  yellow: hex(162, 118, 18),
  red: hex(205, 48, 72),
  teal: hex(10, 142, 112),
  purple: hex(108, 62, 178),
  plan: hex(168, 120, 10),
  promptBorder: hex(210, 210, 215),
  promptBorderActive: hex(175, 175, 185),
  selection: hex(195, 195, 200),
  hoverBorder: hex(222, 222, 226), // grokday hover_border
  diffDelBg: hex(245, 218, 222),
  diffDelFg: hex(205, 48, 72),
  diffInsBg: hex(218, 242, 220),
  diffInsFg: hex(55, 142, 35),
  link: hex(47, 100, 210),
  mdCode: hex(15, 135, 162),
}

const codex: ThemeTokens = {
  bg: '#ffffff',
  bgBase: '#ffffff',
  bgDark: '#f9f9fa',
  bgHighlight: '#ededee',
  bgCode: '#f5f5f6',
  bgHover: '#f2f2f3',
  bgVisual: '#e5f1ff',
  fg: '#1d2024',
  fg2: '#41454a',
  muted: '#6c7178',
  gray: '#60656c',
  grayDim: '#83888f',
  gutter: '#787e86',
  magenta: '#275fa7',
  blue: '#1966bd',
  cyan: '#255e96',
  green: '#187346',
  green1: '#137467',
  orange: '#a15210',
  yellow: '#906300',
  red: '#bd343e',
  teal: '#08736d',
  purple: '#7446ad',
  plan: '#8f5c12',
  promptBorder: '#e4e5e7',
  promptBorderActive: '#cdd0d4',
  selection: '#adc5df',
  hoverBorder: '#e9eaec',
  diffDelBg: '#ffebec',
  diffDelFg: '#a52b36',
  diffInsBg: '#e5f6eb',
  diffInsFg: '#16663f',
  link: '#1466b8',
  mdCode: '#24282d',
}

const codexNight: ThemeTokens = {
  bg: '#1f1f20',
  bgBase: '#1f1f20',
  bgDark: '#181819',
  bgHighlight: '#38383b',
  bgCode: '#18181a',
  bgHover: '#303032',
  bgVisual: '#233f5c',
  fg: '#f0f0f1',
  fg2: '#d2d2d5',
  muted: '#aaaab0',
  gray: '#b8b8be',
  grayDim: '#9999a1',
  gutter: '#9d9da4',
  magenta: '#91beff',
  blue: '#80baff',
  cyan: '#a2ceff',
  green: '#7bdaa5',
  green1: '#65d9ba',
  orange: '#ffb477',
  yellow: '#edc279',
  red: '#ff9095',
  teal: '#7edcd7',
  purple: '#c8abff',
  plan: '#ebc184',
  promptBorder: '#3e3e42',
  promptBorderActive: '#606066',
  selection: '#365982',
  hoverBorder: '#505055',
  diffDelBg: '#47272c',
  diffDelFg: '#ffabb0',
  diffInsBg: '#1d3b2c',
  diffInsFg: '#8fe4ad',
  link: '#85bdff',
  mdCode: '#ededf0',
}

// 主题和明暗独立切换，保留已有的配色 ID 供本地存储和 data-theme 使用。
export const THEMES = [
  { id: 'grok', name: 'Grok', dark: 'groknight', light: 'grokday' },
  { id: 'codex', name: 'Codex', dark: 'codex-night', light: 'codex' },
] as const

const palettes = { groknight, grokday, codex, 'codex-night': codexNight }
export type ThemeId = keyof typeof palettes

/** 新用户与无效旧主题使用的默认配色。 */
export const DEFAULT_THEME_ID: ThemeId = 'codex'

const variants = THEMES.flatMap(family =>
  (['dark', 'light'] as const).map(polarity => {
    const id = family[polarity]
    return { id, family, polarity, tokens: palettes[id] }
  }),
)

export function getTheme(id: string | null) {
  return variants.find(theme => theme.id === id)
    ?? variants.find(theme => theme.id === DEFAULT_THEME_ID)!
}
