import type { ThemePresetId } from './themePresets'

type MonacoThemeSync = (mode: 'dark' | 'light', preset: ThemePresetId) => void

let syncTheme: MonacoThemeSync | undefined

export function registerMonacoThemeSync(sync: MonacoThemeSync): void {
  syncTheme = sync
}

export function syncMonacoThemeIfLoaded(
  mode: 'dark' | 'light',
  preset: ThemePresetId,
): void {
  syncTheme?.(mode, preset)
}
