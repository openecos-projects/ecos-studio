// @vitest-environment happy-dom

import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import ShortcutsDialog from './ShortcutsDialog.vue'

enableAutoUnmount(afterEach)

describe('ShortcutsDialog', () => {
  it('shows every shortcut group, supports Escape and backdrop dismissal, and restores focus', async () => {
    const trigger = document.createElement('button')
    document.body.append(trigger)
    trigger.focus()
    const wrapper = mount(ShortcutsDialog, { attachTo: document.body })
    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog?.querySelectorAll('h3')).toHaveLength(3)
    expect(
      [...dialog!.querySelectorAll('kbd')].map(({ textContent }) => textContent),
    ).toEqual([
      'Ctrl+K',
      '⌘K',
      '?',
      'Ctrl+`',
      '+',
      '−',
      '0',
      'n',
      'Shift+N',
      'F',
      'R',
      'B',
      'G',
      'C',
      '[',
      ']',
    ])
    const close = dialog?.querySelector('button')
    expect(document.activeElement).toBe(close)
    close?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    document.body
      .querySelector('.shell-modal-backdrop')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(wrapper.emitted('close')).toHaveLength(2)
    wrapper.unmount()
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })
})
