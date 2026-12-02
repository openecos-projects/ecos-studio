// @vitest-environment happy-dom

import { createPinia, setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { buildChipViewerOpenRequest } from '@/components/drawingAreaChipViewer'
import { useThemeStore } from './themeStore'

const setTheme = vi.hoisted(() => vi.fn())
vi.mock('@/platform/desktop', () => ({
  getOptionalDesktopApi: () => ({ chipViewer: { setTheme } }),
}))

afterEach(() => {
  localStorage.removeItem('theme')
  document.documentElement.classList.remove('dark')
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
