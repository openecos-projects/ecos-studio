// @vitest-environment happy-dom

import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { useThemeStore } from '@/stores/themeStore'
import ThemePaletteButton from './ThemePaletteButton.vue'

afterEach(() => {
  localStorage.removeItem('ecos-glass-level')
  localStorage.removeItem('ecos-motion-level')
  delete document.documentElement.dataset.glassLevel
  delete document.documentElement.dataset.motionLevel
})

it('applies material and motion from the Appearance Studio controls', async () => {
  const pinia = createPinia()
  const wrapper = mount(ThemePaletteButton, {
    attachTo: document.body,
    global: { plugins: [pinia] },
  })

  try {
    await wrapper.get('button').trigger('click')
    const panel = document.querySelector('.theme-palette-popover')!
    expect(panel.getAttribute('aria-label')).toBe('Appearance Studio')
    const [glass, motion] = panel.querySelectorAll('.appearance-settings [role="group"]')
    const [crystal, balanced, solid] = glass!.querySelectorAll('button')
    const [fluid, calm] = motion!.querySelectorAll('button')

    expect(crystal?.getAttribute('aria-pressed')).toBe('true')
    expect(fluid?.getAttribute('aria-pressed')).toBe('true')
    for (const [button, level] of [
      [balanced!, 'balanced'],
      [solid!, 'solid'],
    ] as const) {
      button.click()
      await nextTick()
      expect(useThemeStore(pinia).glassLevel).toBe(level)
      expect(button.getAttribute('aria-pressed')).toBe('true')
    }

    calm!.click()
    await nextTick()
    expect(useThemeStore(pinia).motionLevel).toBe('calm')
    expect(calm?.getAttribute('aria-pressed')).toBe('true')
    expect(fluid?.getAttribute('aria-pressed')).toBe('false')
    expect(document.querySelector('.theme-palette-popover')).toBe(panel)
  } finally {
    wrapper.unmount()
  }
})
