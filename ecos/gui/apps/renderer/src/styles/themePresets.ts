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
  preview: {
    darkBg: string
    darkSurface: string
    darkAccent: string
    lightBg: string
    lightSurface: string
    lightAccent: string
  }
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
    black: '#111827',
    blue: '#60A5FA',
    brightBlack: '#94A3B8',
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
    white: '#E2E8F0',
    yellow: '#FBBF24',
  },
  light: {
    black: '#111827',
    blue: '#2563EB',
    brightBlack: '#64748B',
    brightBlue: '#1D4ED8',
    brightCyan: '#0E7490',
    brightGreen: '#047857',
    brightMagenta: '#7E22CE',
    brightRed: '#B91C1C',
    brightWhite: '#111827',
    brightYellow: '#B45309',
    cyan: '#0E7490',
    green: '#047857',
    magenta: '#9333EA',
    red: '#DC2626',
    white: '#374151',
    yellow: '#A16207',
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
    preview: {
      darkBg: dark.background,
      darkSurface: dark.surface,
      darkAccent: dark.accent,
      lightBg: light.background,
      lightSurface: light.surface,
      lightAccent: light.accent,
    },
  }
}

// Keep the shared appearance colors aligned with the corresponding blocks in themes.css.
export const THEME_PRESETS = {
  'silicon-obsidian': defineThemePreset(
    {
      50: '#f0f9ff',
      100: '#e0f2fe',
      200: '#bae6fd',
      300: '#7dd3fc',
      400: '#38bdf8',
      500: '#0ea5e9',
      600: '#0284c7',
      700: '#0369a1',
      800: '#075985',
      900: '#0c4a6e',
      950: '#082f49',
    },
    {
      background: '#070B14',
      surface: '#0F172A',
      hover: '#1D2A42',
      foreground: '#F1F5F9',
      muted: '#94A3B8',
      accent: '#38BDF8',
    },
    {
      background: '#F4F7FB',
      surface: '#FFFFFF',
      hover: '#E6EEF8',
      foreground: '#0F172A',
      muted: '#475569',
      accent: '#0284C7',
    },
  ),
  'quantum-indigo': defineThemePreset(
    {
      50: '#eef2ff',
      100: '#e0e7ff',
      200: '#c7d2fe',
      300: '#a5b4fc',
      400: '#818cf8',
      500: '#6366f1',
      600: '#4f46e5',
      700: '#4338ca',
      800: '#3730a3',
      900: '#312e81',
      950: '#1e1b4b',
    },
    {
      background: '#090916',
      surface: '#13152B',
      hover: '#23274B',
      foreground: '#F3F4FA',
      muted: '#A1A6C7',
      accent: '#818CF8',
    },
    {
      background: '#F5F6FC',
      surface: '#FFFFFF',
      hover: '#E8EBF9',
      foreground: '#11132A',
      muted: '#4B4F72',
      accent: '#4F46E5',
    },
  ),
  'foundry-emerald': defineThemePreset(
    {
      50: '#ecfdf5',
      100: '#d1fae5',
      200: '#a7f3d0',
      300: '#6ee7b7',
      400: '#34d399',
      500: '#10b981',
      600: '#059669',
      700: '#047857',
      800: '#065f46',
      900: '#064e3b',
      950: '#022c22',
    },
    {
      background: '#061110',
      surface: '#0E2220',
      hover: '#1B3B37',
      foreground: '#ECFDF5',
      muted: '#8EB8AF',
      accent: '#10B981',
    },
    {
      background: '#F3F8F7',
      surface: '#FFFFFF',
      hover: '#E3F0ED',
      foreground: '#0B1F1C',
      muted: '#3E5C56',
      accent: '#059669',
    },
  ),
  'amber-litho': defineThemePreset(
    {
      50: '#fffbeb',
      100: '#fef3c7',
      200: '#fde68a',
      300: '#fcd34d',
      400: '#fbbf24',
      500: '#f59e0b',
      600: '#d97706',
      700: '#b45309',
      800: '#92400e',
      900: '#78350f',
      950: '#451a03',
    },
    {
      background: '#0D0B0A',
      surface: '#1B1714',
      hover: '#302822',
      foreground: '#FAF5EE',
      muted: '#B8ABA0',
      accent: '#F59E0B',
    },
    {
      background: '#F8F6F2',
      surface: '#FFFFFF',
      hover: '#ECE7DE',
      foreground: '#1C1917',
      muted: '#57534E',
      accent: '#D97706',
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
