import type { ITheme } from '@xterm/xterm'
import type { editor } from 'monaco-editor'

export const DEFAULT_THEME_PRESET = 'silicon-obsidian'
export type ThemePresetId =
  | typeof DEFAULT_THEME_PRESET
  | 'quantum-indigo'
  | 'foundry-emerald'
  | 'amber-litho'
  | 'rose-titanium'

export const glassLevels = ['crystal', 'balanced', 'solid'] as const
export const motionLevels = ['fluid', 'calm'] as const
export type GlassLevel = (typeof glassLevels)[number]
export type MotionLevel = (typeof motionLevels)[number]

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
  accentSecondary: string
  aurora: readonly [string, string, string]
}

export interface ThemePresetDefinition {
  primePrimary: PrimaryScale
  monacoColors: Record<ThemeMode, { colors: editor.IColors; accent: string }>
  terminalThemes: Record<ThemeMode, ITheme>
  preview: {
    darkBg: string
    darkSurface: string
    darkAccent: string
    darkAccentSecondary: string
    darkAurora: Appearance['aurora']
    lightBg: string
    lightSurface: string
    lightAccent: string
    lightAccentSecondary: string
    lightAurora: Appearance['aurora']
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
    black: '#17171B',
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
    blue: '#2563EB',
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
      darkAccentSecondary: dark.accentSecondary,
      darkAurora: dark.aurora,
      lightBg: light.background,
      lightSurface: light.surface,
      lightAccent: light.accent,
      lightAccentSecondary: light.accentSecondary,
      lightAurora: light.aurora,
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
      700: '#036499',
      800: '#07547d',
      900: '#0c4a6e',
      950: '#082f49',
    },
    {
      background: '#05070B',
      surface: '#111218',
      hover: '#232530',
      foreground: '#F5F4FA',
      muted: '#C9C7D2',
      accent: '#38BDF8',
      accentSecondary: '#818CF8',
      aurora: ['#007EFF', '#583BEB', '#00BFAF'],
    },
    {
      background: '#F4F6FB',
      surface: '#FFFFFF',
      hover: '#E4E8F4',
      foreground: '#1B1924',
      muted: '#484451',
      accent: '#0284C7',
      accentSecondary: '#4F46E5',
      aurora: ['#A5D1FF', '#BCB5FA', '#9FE8D9'],
    },
  ),
  'quantum-indigo': defineThemePreset(
    {
      50: '#f5f3ff',
      100: '#ede9fe',
      200: '#ddd6fe',
      300: '#c4b5fd',
      400: '#a78bfa',
      500: '#8b5cf6',
      600: '#7c3aed',
      700: '#6d28d9',
      800: '#5b21b6',
      900: '#4c1d95',
      950: '#2e1065',
    },
    {
      background: '#07060D',
      surface: '#14111B',
      hover: '#282132',
      foreground: '#F5F4FA',
      muted: '#C9C7D2',
      accent: '#8B5CF6',
      accentSecondary: '#EC4899',
      aurora: ['#7035FD', '#DC277E', '#23CBE5'],
    },
    {
      background: '#F6F4FC',
      surface: '#FFFFFF',
      hover: '#EBE4F4',
      foreground: '#1B1924',
      muted: '#484451',
      accent: '#6D28D9',
      accentSecondary: '#C026D3',
      aurora: ['#C5AAFA', '#F2AFDF', '#AEDEF9'],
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
      700: '#047454',
      800: '#065f46',
      900: '#064e3b',
      950: '#022c22',
    },
    {
      background: '#050A09',
      surface: '#101917',
      hover: '#202D2A',
      foreground: '#F5F4FA',
      muted: '#C9C7D2',
      accent: '#10B981',
      accentSecondary: '#06B6D4',
      aurora: ['#00BD82', '#02B1D7', '#63CE8F'],
    },
    {
      background: '#F2F8F6',
      surface: '#FFFFFF',
      hover: '#DFEFEA',
      foreground: '#1B1924',
      muted: '#484451',
      accent: '#059669',
      accentSecondary: '#0891B2',
      aurora: ['#A0DEC5', '#9DDDEB', '#C3E5B7'],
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
      700: '#9c4d06',
      800: '#873907',
      900: '#733008',
      950: '#451a03',
    },
    {
      background: '#0A0807',
      surface: '#1B1512',
      hover: '#2D241E',
      foreground: '#F5F4FA',
      muted: '#C9C7D2',
      accent: '#F59E0B',
      accentSecondary: '#F97316',
      aurora: ['#F0A31A', '#CF521B', '#F7CD82'],
    },
    {
      background: '#FAF7F2',
      surface: '#FFFFFF',
      hover: '#F2E7D9',
      foreground: '#1B1924',
      muted: '#484451',
      accent: '#D97706',
      accentSecondary: '#EA580C',
      aurora: ['#F4D497', '#F8BBA1', '#F9E8BC'],
    },
  ),
  'rose-titanium': defineThemePreset(
    {
      50: '#fff1f2',
      100: '#ffe4e6',
      200: '#fecdd3',
      300: '#fda4af',
      400: '#fb7185',
      500: '#f43f5e',
      600: '#e11d48',
      700: '#be123c',
      800: '#9f1239',
      900: '#881337',
      950: '#4c0519',
    },
    {
      background: '#080608',
      surface: '#1B1117',
      hover: '#312129',
      foreground: '#F5F4FA',
      muted: '#C9C7D2',
      accent: '#F43F5E',
      accentSecondary: '#FB7185',
      aurora: ['#D72351', '#F15E78', '#8D38E7'],
    },
    {
      background: '#FBF5F7',
      surface: '#FFFFFF',
      hover: '#F2E4ED',
      foreground: '#1B1924',
      muted: '#484451',
      accent: '#E11D48',
      accentSecondary: '#9333EA',
      aurora: ['#F8B6C8', '#F9CEDA', '#D1B4F5'],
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
