// @vitest-environment happy-dom

import { enableAutoUnmount, mount } from '@vue/test-utils'
import PrimeVue from 'primevue/config'
import { nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useConfirmDialog } from '@/composables/useConfirmDialog'
import AppConfirmDialog from './AppConfirmDialog.vue'

enableAutoUnmount(afterEach)

const options = {
  title: 'Remove resource?',
  message: 'The installed files will be removed.',
  confirmLabel: 'Remove',
  cancelLabel: 'Keep resource',
  tone: 'danger',
} as const

function mountDialog() {
  return mount(AppConfirmDialog, {
    attachTo: document.body,
    global: { plugins: [PrimeVue], stubs: { transition: false } },
  })
}

describe('AppConfirmDialog', () => {
  it('renders the requested copy and displays queued requests after closing', async () => {
    mountDialog()
    const { requestConfirmation } = useConfirmDialog()
    const first = requestConfirmation(options)
    const second = requestConfirmation({ ...options, title: 'Remove second resource?' })
    await nextTick()

    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain(options.title)
    expect(dialog.textContent).toContain(options.message)
    expect(dialog.querySelector('.app-confirm-cancel')?.textContent).toBe(
      options.cancelLabel,
    )
    const action = dialog.querySelector<HTMLButtonElement>('.app-confirm-action.danger')!
    expect(action.textContent).toBe(options.confirmLabel)
    action.click()
    await expect(first).resolves.toBe(true)

    await vi.waitFor(() => {
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
        'Remove second resource?',
      )
    })
    document.querySelector<HTMLButtonElement>('.app-confirm-cancel')!.click()
    await expect(second).resolves.toBe(false)
  })

  it.each(['Escape', 'close button', 'overlay'] as const)(
    'dismisses through %s',
    async (method) => {
      mountDialog()
      const result = useConfirmDialog().requestConfirmation(options)
      await nextTick()

      if (method === 'Escape') {
        const listener = vi.fn()
        document.addEventListener('keydown', listener)
        try {
          document.querySelector('[role="dialog"]')!.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'Escape',
              code: 'Escape',
              bubbles: true,
            }),
          )
          expect(listener).not.toHaveBeenCalled()
        } finally {
          document.removeEventListener('keydown', listener)
        }
      } else if (method === 'close button') {
        document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click()
      } else {
        const mask = document.querySelector('[data-pc-section="mask"]')!
        mask.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
        mask.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      }

      await expect(result).resolves.toBe(false)
    },
  )
})
