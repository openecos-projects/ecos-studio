// @vitest-environment happy-dom

import { createPinia, setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { buildChipViewerOpenRequest } from '@/components/drawingAreaChipViewer'
import {
  DEFAULT_THEME_PRESET,
  THEME_PRESETS,
  type ThemePresetId,
} from '@/styles/themePresets'
import { currentStudioTheme, currentStudioThemePreset, useThemeStore } from './themeStore'

const { setTheme, updatePrimaryPalette, syncMonacoThemeIfLoaded } = vi.hoisted(() => ({
  setTheme: vi.fn(),
  updatePrimaryPalette: vi.fn(),
  syncMonacoThemeIfLoaded: vi.fn(),
}))
vi.mock('@primevue/themes', () => ({ updatePrimaryPalette }))
vi.mock('@/styles/monacoThemeSync', () => ({ syncMonacoThemeIfLoaded }))
vi.mock('@/platform/desktop', () => ({
  getOptionalDesktopApi: () => ({ chipViewer: { setTheme } }),
}))

afterEach(() => {
  localStorage.removeItem('theme')
  localStorage.removeItem('ecos-theme-preset')
  localStorage.removeItem('ecos-glass-level')
  localStorage.removeItem('ecos-motion-level')
  delete document.documentElement.dataset.glassLevel
  delete document.documentElement.dataset.motionLevel
  document.documentElement.classList.remove('dark')
  document.documentElement.style.removeProperty('color-scheme')
  delete document.documentElement.dataset.themePreset
  vi.clearAllMocks()
  setActivePinia(undefined)
})

it('syncs the initial, toggled, and selected theme and includes it on launch', () => {
  setActivePinia(createPinia())
  localStorage.setItem('theme', 'light')
  const theme = useThemeStore()
  theme.initTheme()
  theme.toggleTheme()
  theme.setTheme('light')
  expect(setTheme.mock.calls).toEqual([
    [{ theme: 'light' }],
    [{ theme: 'dark' }],
    [{ theme: 'light' }],
  ])
  expect(buildChipViewerOpenRequest('/work/demo', 'route', 'view')).toMatchObject({
    theme: 'light',
  })
})

it('restores a saved preset and applies the selected mode to every surface', () => {
  setActivePinia(createPinia())
  localStorage.setItem('theme', 'dark')
  localStorage.setItem('ecos-theme-preset', 'quantum-indigo')
  const theme = useThemeStore()

  theme.initTheme()

  const root = document.documentElement
  expect(root.classList.contains('dark')).toBe(true)
  expect(root.dataset.themePreset).toBe('quantum-indigo')
  expect(root.style.colorScheme).toBe('dark')
  expect(theme.presets).toEqual(THEME_PRESETS)
  expect(theme.activePreset).toEqual(THEME_PRESETS['quantum-indigo'])
  expect(currentStudioTheme()).toBe('dark')
  expect(currentStudioThemePreset()).toBe('quantum-indigo')
  expect(updatePrimaryPalette).toHaveBeenCalledWith(
    THEME_PRESETS['quantum-indigo'].primePrimary,
  )
  expect(syncMonacoThemeIfLoaded).toHaveBeenLastCalledWith('dark', 'quantum-indigo')
  expect(setTheme).toHaveBeenLastCalledWith({ theme: 'dark' })

  theme.setThemePreset('foundry-emerald')
  expect(localStorage.getItem('ecos-theme-preset')).toBe('foundry-emerald')
  expect(root.dataset.themePreset).toBe('foundry-emerald')
  expect(syncMonacoThemeIfLoaded).toHaveBeenLastCalledWith('dark', 'foundry-emerald')

  theme.toggleTheme()
  expect(localStorage.getItem('theme')).toBe('light')
  expect(localStorage.getItem('ecos-theme-preset')).toBe('foundry-emerald')
  expect(root.classList.contains('dark')).toBe(false)
  expect(root.style.colorScheme).toBe('light')
  expect(syncMonacoThemeIfLoaded).toHaveBeenLastCalledWith('light', 'foundry-emerald')
})

it.each([null, 'retired-theme', 'constructor'])(
  'falls back from preset %s',
  (savedPreset) => {
    setActivePinia(createPinia())
    if (savedPreset !== null) localStorage.setItem('ecos-theme-preset', savedPreset)
    const theme = useThemeStore()
    theme.initTheme()
    expect(theme.themePreset).toBe(DEFAULT_THEME_PRESET)
    theme.setThemePreset('constructor' as ThemePresetId)
    expect(theme.themePreset).toBe(DEFAULT_THEME_PRESET)
    expect(document.documentElement.dataset.themePreset).toBe(DEFAULT_THEME_PRESET)
    expect(localStorage.getItem('ecos-theme-preset')).toBe(savedPreset)
  },
)

it('cycles all five presets in display order and wraps to the default', () => {
  setActivePinia(createPinia())
  const theme = useThemeStore()
  for (const preset of [
    'quantum-indigo',
    'foundry-emerald',
    'amber-litho',
    'rose-titanium',
    DEFAULT_THEME_PRESET,
  ]) {
    theme.cycleThemePreset()
    expect(theme.themePreset).toBe(preset)
    expect(localStorage.getItem('ecos-theme-preset')).toBe(preset)
  }
})

it('updates the DOM and loaded editors if PrimeVue cannot apply its palette', () => {
  setActivePinia(createPinia())
  updatePrimaryPalette.mockImplementationOnce(() => {
    throw new Error('Style service unavailable')
  })
  useThemeStore().setThemePreset('amber-litho')
  expect(document.documentElement.dataset.themePreset).toBe('amber-litho')
  expect(syncMonacoThemeIfLoaded).toHaveBeenCalledWith('dark', 'amber-litho')
  expect(setTheme).toHaveBeenCalledWith({ theme: 'dark' })
})

it('does not require an active Pinia to read the current preset', () => {
  setActivePinia(undefined)
  expect(currentStudioThemePreset()).toBeUndefined()
})

it('restores appearance preferences across sessions and theme changes', () => {
  const theme = useThemeStore(createPinia())
  theme.setGlassLevel('balanced')
  theme.setMotionLevel('calm')
  expect(localStorage.getItem('ecos-glass-level')).toBe('balanced')
  expect(localStorage.getItem('ecos-motion-level')).toBe('calm')
  const root = document.documentElement
  expect(root.dataset.glassLevel).toBe('balanced')
  expect(root.dataset.motionLevel).toBe('calm')

  const restored = useThemeStore(createPinia())
  restored.initTheme()
  restored.setTheme('light')
  restored.setThemePreset('rose-titanium')
  expect(restored.glassLevel).toBe('balanced')
  expect(restored.motionLevel).toBe('calm')
  expect(root.dataset.glassLevel).toBe('balanced')
  expect(root.dataset.motionLevel).toBe('calm')
})

it.each([null, 'retired-option'])(
  'defaults missing or invalid appearance settings (%s)',
  (saved) => {
    localStorage.setItem('theme', 'dark')
    if (saved !== null) {
      localStorage.setItem('ecos-glass-level', saved)
      localStorage.setItem('ecos-motion-level', saved)
    }
    const theme = useThemeStore(createPinia())
    theme.initTheme()
    expect(theme.glassLevel).toBe('crystal')
    expect(theme.motionLevel).toBe('fluid')
    expect(document.documentElement.dataset.glassLevel).toBe('crystal')
    expect(document.documentElement.dataset.motionLevel).toBe('fluid')
  },
)
