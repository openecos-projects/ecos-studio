import type { InjectionKey } from 'vue'

export interface ShellActions {
  openCommandPalette: () => void
  openDoctor: () => void
  openStorage: () => void
  openShortcuts: () => void
  openNewBackendWizard: () => void
  openTerminal: (directory?: string) => void
  toggleTerminal: () => void
}

export const SHELL_ACTIONS_KEY: InjectionKey<ShellActions> = Symbol('Shell actions')

export function commandPaletteShortcut(platform: string): string {
  return /Mac/i.test(platform) ? '⌘K' : 'Ctrl+K'
}
