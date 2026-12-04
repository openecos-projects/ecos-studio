import { updatePrimaryPalette } from '@primevue/themes'
import { defineStore, getActivePinia } from 'pinia'
import { computed, ref } from 'vue'
import { chipViewerActions } from '@/composables/useChipViewerBridge'
import { syncMonacoThemeIfLoaded } from '@/styles/monacoThemeSync'
import {
  DEFAULT_THEME_PRESET,
  THEME_PRESETS,
  getThemePreset,
  isThemePresetId,
  type ThemePresetId,
} from '@/styles/themePresets'
import type { ThemeName } from '@/applications/editor'

const modeStorageKey = 'theme'
const presetStorageKey = 'ecos-theme-preset'
const presetIds = Object.keys(THEME_PRESETS).filter(isThemePresetId)

export const useThemeStore = defineStore('theme', () => {
  const themeName = ref<ThemeName>('dark')
  const themePreset = ref<ThemePresetId>(DEFAULT_THEME_PRESET)
  const activePreset = computed(() => getThemePreset(themePreset.value))

  const initTheme = () => {
    const savedTheme = localStorage.getItem(modeStorageKey)
    const savedPreset = localStorage.getItem(presetStorageKey)
    themeName.value =
      savedTheme === 'dark' || savedTheme === 'light'
        ? savedTheme
        : window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'
    themePreset.value = isThemePresetId(savedPreset) ? savedPreset : DEFAULT_THEME_PRESET
    applyTheme(themeName.value, themePreset.value)
  }

  const setTheme = (name: ThemeName) => {
    themeName.value = name
    applyTheme(name, themePreset.value)
    localStorage.setItem(modeStorageKey, name)
  }

  const toggleTheme = () => {
    setTheme(themeName.value === 'dark' ? 'light' : 'dark')
  }

  const setThemePreset = (id: ThemePresetId) => {
    if (!isThemePresetId(id)) return
    themePreset.value = id
    applyTheme(themeName.value, id)
    localStorage.setItem(presetStorageKey, id)
  }

  const cycleThemePreset = () => {
    const nextPreset =
      presetIds[(presetIds.indexOf(themePreset.value) + 1) % presetIds.length]
    if (nextPreset) setThemePreset(nextPreset)
  }

  const isDark = () => themeName.value === 'dark'

  return {
    themeName,
    themePreset,
    activePreset,
    presets: THEME_PRESETS,
    initTheme,
    toggleTheme,
    setTheme,
    setThemePreset,
    cycleThemePreset,
    isDark,
  }
})

function applyTheme(mode: ThemeName, preset: ThemePresetId): void {
  const root = document.documentElement
  root.classList.toggle('dark', mode === 'dark')
  root.dataset.themePreset = preset
  root.style.colorScheme = mode

  try {
    updatePrimaryPalette(getThemePreset(preset).primePrimary)
  } catch {
    // CSS tokens and native surfaces also work without PrimeVue's style service.
  }
  syncMonacoThemeIfLoaded(mode, preset)
  void chipViewerActions.syncTheme(mode)?.catch(() => undefined)
}

export function currentStudioTheme(): ThemeName | undefined {
  const pinia = getActivePinia()
  return pinia ? useThemeStore(pinia).themeName : undefined
}

export function currentStudioThemePreset(): ThemePresetId | undefined {
  const pinia = getActivePinia()
  return pinia ? useThemeStore(pinia).themePreset : undefined
}
