// @vitest-environment happy-dom

import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { useThemeStore } from '@/stores/themeStore'
import ThemePaletteButton from './ThemePaletteButton.vue'

afterEach(() => {
  localStorage.removeItem('theme')
  localStorage.removeItem('ecos-theme-preset')
  document.documentElement.classList.remove('dark')
  document.documentElement.style.removeProperty('color-scheme')
  delete document.documentElement.dataset.themePreset
})

it('keeps four flat previews in sync with the mode and selected preset', async () => {
  const pinia = createPinia()
  const wrapper = mount(ThemePaletteButton, {
    attachTo: document.body,
    global: { plugins: [pinia] },
  })

  try {
    await wrapper.get('button').trigger('click')
    const panel = document.querySelector('.theme-palette-popover')!
    expect(panel.getAttribute('aria-label')).toBe('Appearance')
    const cards = panel.querySelectorAll<HTMLButtonElement>('.theme-preset-card')
    expect(cards).toHaveLength(4)
    expect(panel.querySelectorAll('button')).toHaveLength(6)

    const first = cards[0]!
    const swatch = first.querySelector<HTMLElement>('.preset-swatch')!
    expect(swatch.children).toHaveLength(3)
    expect(swatch.style.getPropertyValue('--swatch-bg')).toBe('#14161A')
    expect(first.textContent).toContain('Engineering blue · neutral graphite')
    expect(first.getAttribute('aria-pressed')).toBe('true')

    panel.querySelectorAll<HTMLButtonElement>('.theme-mode-picker button')[1]!.click()
    await nextTick()
    expect(useThemeStore(pinia).themeName).toBe('light')
    expect(swatch.style.getPropertyValue('--swatch-bg')).toBe('#F4F5F7')
    expect(first.textContent).toContain('Engineering blue · clean white')

    const warm = cards[3]!
    warm.click()
    await nextTick()
    expect(useThemeStore(pinia).themePreset).toBe('amber-litho')
    expect(warm.getAttribute('aria-pressed')).toBe('true')
    expect(first.getAttribute('aria-pressed')).toBe('false')
  } finally {
    wrapper.unmount()
  }
})
