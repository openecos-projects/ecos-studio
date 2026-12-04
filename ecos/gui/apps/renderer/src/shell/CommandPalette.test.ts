// @vitest-environment happy-dom

import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import CommandPalette from './CommandPalette.vue'
import type { PaletteCommand } from './commandPaletteIndex'

enableAutoUnmount(afterEach)

const commands: PaletteCommand[] = [
  {
    id: 'dashboard',
    label: 'Design Dashboard',
    group: 'navigation',
    icon: 'ri-home-5-line',
    action: { id: 'dashboard' },
  },
  {
    id: 'terminal',
    label: 'Toggle Integrated Terminal',
    group: 'tools',
    icon: 'ri-terminal-box-line',
    shortcut: 'Ctrl+`',
    action: { id: 'terminal' },
  },
]

function mountPalette() {
  return mount(CommandPalette, {
    props: { commands },
    attachTo: document.body,
    global: { stubs: { Teleport: true } },
  })
}

describe('CommandPalette', () => {
  it('focuses the search, presents group headers, wraps navigation, and selects with Enter', async () => {
    const wrapper = mountPalette()
    const input = wrapper.get('input')
    const options = wrapper.findAll('[role="option"]')
    expect(document.activeElement).toBe(input.element)
    expect(wrapper.findAll('.palette-group-label').map((item) => item.text())).toEqual([
      'Navigation',
      'Tools',
    ])
    expect(options[1]?.get('kbd').text()).toBe('Ctrl+`')
    expect(wrapper.get('input').attributes('aria-activedescendant')).toBe(
      options[0]?.attributes('id'),
    )
    await input.trigger('keydown', { key: 'ArrowUp' })
    expect(wrapper.get('input').attributes('aria-activedescendant')).toBe(
      options[1]?.attributes('id'),
    )
    await wrapper.get('input').trigger('keydown', { key: 'ArrowDown' })
    expect(wrapper.get('input').attributes('aria-activedescendant')).toBe(
      options[0]?.attributes('id'),
    )
    await wrapper.get('input').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('select')).toEqual([[commands[0]]])
  })

  it('filters from the top result, handles no results, and emits pointer selection', async () => {
    const wrapper = mountPalette()
    const input = wrapper.get('input')
    await input.setValue('integrated term')
    expect(wrapper.findAll('[role="option"]')).toHaveLength(1)
    const option = wrapper.get('[role="option"]')
    expect(option.attributes('aria-selected')).toBe('true')
    await option.trigger('click')
    expect(wrapper.emitted('select')).toEqual([[commands[1]]])
    await wrapper.get('input').setValue('does not match any command')
    expect(wrapper.get('[role="status"]').text()).toBe('No matching commands')
    expect(wrapper.get('input').attributes('aria-activedescendant')).toBeUndefined()
    await wrapper.get('input').trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('select')).toHaveLength(1)
  })

  it('ignores composing Enter and closes on Escape or backdrop click', async () => {
    const wrapper = mountPalette()
    const input = wrapper.get('input')
    await input.trigger('keydown', { key: 'Enter', isComposing: true })
    expect(wrapper.emitted('select')).toBeUndefined()
    await input.trigger('keydown', { key: 'Escape' })
    await wrapper.get('.palette-backdrop').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(2)
  })
})
