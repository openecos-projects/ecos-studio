import type { ITheme } from '@xterm/xterm'
import type { editor } from 'monaco-editor'

export const DEFAULT_THEME_PRESET = 'silicon-obsidian'
export type ThemePresetId =
  | typeof DEFAULT_THEME_PRESET
  | 'quantum-indigo'
  | 'foundry-emerald'
  | 'amber-litho'

type ThemeMode = 'dark' | 'light'
type PrimaryScale = Record<
  50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900 | 950,
  string
>

interface Appearance {
  background: string
  surface: string
  hover: string
  foreground: string
  muted: string
  accent: string
}

export interface ThemePresetDefinition {
  primePrimary: PrimaryScale
  monacoColors: Record<ThemeMode, { colors: editor.IColors; accent: string }>
  terminalThemes: Record<ThemeMode, ITheme>
  preview: Record<ThemeMode, Pick<Appearance, 'background' | 'surface' | 'accent'>>
}

function monacoColors({
  background,
  surface,
  hover,
  foreground,
  muted,
  accent,
}: Appearance) {
  return {
    accent: accent.slice(1),
    colors: {
      'editor.background': background,
      'editor.foreground': foreground,
      'editorCursor.foreground': accent,
      'editorLineNumber.foreground': muted,
      'editorLineNumber.activeForeground': foreground,
      'editorGutter.background': background,
      'editor.lineHighlightBackground': surface,
      'editor.selectionBackground': accent + '44',
      'editor.inactiveSelectionBackground': accent + '26',
      'editor.findMatchBackground': '#F59E0B66',
      'editor.findMatchHighlightBackground': '#F59E0B33',
      'editorWidget.background': surface,
      'editorWidget.border': hover,
      'input.background': background,
      'input.foreground': foreground,
      'input.border': hover,
      'scrollbarSlider.background': muted + '2E',
      'scrollbarSlider.hoverBackground': muted + '5C',
      'scrollbarSlider.activeBackground': muted + '75',
    } satisfies editor.IColors,
  }
}

const terminalAnsi = {
  dark: {
    black: '#A4AFBF',
    blue: '#60A5FA',
    brightBlack: '#9C9CA7',
    brightBlue: '#93C5FD',
    brightCyan: '#67E8F9',
    brightGreen: '#6EE7B7',
    brightMagenta: '#E9A8F2',
    brightRed: '#FDA4AF',
    brightWhite: '#F8FAFC',
    brightYellow: '#FDE68A',
    cyan: '#22D3EE',
    green: '#34D399',
    magenta: '#D8A0F0',
    red: '#FB7185',
    white: '#E9E9EF',
    yellow: '#FBBF24',
  },
  light: {
    black: '#17171B',
    blue: '#1D57A8',
    brightBlack: '#666670',
    brightBlue: '#1D4ED8',
    brightCyan: '#0E7490',
    brightGreen: '#047857',
    brightMagenta: '#7E22CE',
    brightRed: '#B91C1C',
    brightWhite: '#111827',
    brightYellow: '#B45309',
    cyan: '#0E7490',
    green: '#047857',
    magenta: '#7730A5',
    red: '#B4232A',
    white: '#374151',
    yellow: '#86540C',
  },
} satisfies Record<ThemeMode, ITheme>

function terminalTheme(
  mode: ThemeMode,
  { background, foreground, accent }: Appearance,
): ITheme {
  return {
    ...terminalAnsi[mode],
    background,
    foreground,
    cursor: accent,
    cursorAccent: background,
    selectionBackground: accent + '44',
  }
}

function preview({ background, surface, accent }: Appearance) {
  return { background, surface, accent }
}

function defineThemePreset(
  primePrimary: PrimaryScale,
  dark: Appearance,
  light: Appearance,
): ThemePresetDefinition {
  return {
    primePrimary,
    monacoColors: { dark: monacoColors(dark), light: monacoColors(light) },
    terminalThemes: {
      dark: terminalTheme('dark', dark),
      light: terminalTheme('light', light),
    },
    preview: { dark: preview(dark), light: preview(light) },
  }
}

// Keep the shared appearance colors aligned with the corresponding blocks in themes.css.
export const THEME_PRESETS = {
  'silicon-obsidian': defineThemePreset(
    {
      50: '#F4F8FF',
      100: '#EAF1FF',
      200: '#CDDFFF',
      300: '#A9C8FF',
      400: '#7EADFF',
      500: '#4C8DFF',
      600: '#3374E9',
      700: '#1D5FD6',
      800: '#174BA9',
      900: '#123A83',
      950: '#0B2553',
    },
    {
      background: '#14161A',
      surface: '#1E2229',
      hover: '#2D333E',
      foreground: '#E8ECF2',
      muted: '#98A2B3',
      accent: '#4C8DFF',
    },
    {
      background: '#F4F5F7',
      surface: '#FFFFFF',
      hover: '#E2E6EC',
      foreground: '#181C24',
      muted: '#525C6C',
      accent: '#1D5FD6',
    },
  ),
  'quantum-indigo': defineThemePreset(
    {
      50: '#F5FAFF',
      100: '#EBF4FF',
      200: '#D0E6FF',
      300: '#AFD4FF',
      400: '#87BFFF',
      500: '#58A6FF',
      600: '#3478D3',
      700: '#1651AD',
      800: '#114089',
      900: '#0D316A',
      950: '#092043',
    },
    {
      background: '#0D1117',
      surface: '#161B22',
      hover: '#27303D',
      foreground: '#E6EDF3',
      muted: '#8B949E',
      accent: '#58A6FF',
    },
    {
      background: '#F2F5FA',
      surface: '#FFFFFF',
      hover: '#DCE5F2',
      foreground: '#142139',
      muted: '#52637C',
      accent: '#1651AD',
    },
  ),
  'foundry-emerald': defineThemePreset(
    {
      50: '#F1FBFA',
      100: '#E3F6F4',
      200: '#BDEBE6',
      300: '#8EDDD4',
      400: '#56CCBF',
      500: '#14B8A6',
      600: '#099F8C',
      700: '#008975',
      800: '#006C5C',
      900: '#005447',
      950: '#00352E',
    },
    {
      background: '#18181C',
      surface: '#222328',
      hover: '#32343C',
      foreground: '#E4E5EA',
      muted: '#9C9FA9',
      accent: '#14B8A6',
    },
    {
      background: '#F6F8F8',
      surface: '#FFFFFF',
      hover: '#DDE5E5',
      foreground: '#1E282E',
      muted: '#56646D',
      accent: '#008975',
    },
  ),
  'amber-litho': defineThemePreset(
    {
      50: '#FDF9F3',
      100: '#FCF3E7',
      200: '#F8E3C7',
      300: '#F3CF9F',
      400: '#ECB670',
      500: '#E59A38',
      600: '#CB741F',
      700: '#B45309',
      800: '#8E4207',
      900: '#6E3305',
      950: '#462004',
    },
    {
      background: '#171614',
      surface: '#22201D',
      hover: '#33302B',
      foreground: '#ECE8E1',
      muted: '#A49D92',
      accent: '#E59A38',
    },
    {
      background: '#F6F4EF',
      surface: '#FFFDF9',
      hover: '#DFD9CE',
      foreground: '#221F1A',
      muted: '#5D564C',
      accent: '#B45309',
    },
  ),
} satisfies Record<ThemePresetId, ThemePresetDefinition>

export function isThemePresetId(value: unknown): value is ThemePresetId {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(THEME_PRESETS, value)
  )
}

export function getThemePreset(id: ThemePresetId): ThemePresetDefinition {
  return THEME_PRESETS[id]
}
