import { afterEach, describe, expect, it } from 'vitest'
import { useConfirmDialog } from './useConfirmDialog'

const { active, requestConfirmation, settle, dismissAll } = useConfirmDialog()
const options = {
  title: 'Apply changes?',
  message: 'The workspace will be updated.',
  confirmLabel: 'Apply',
  cancelLabel: 'Cancel',
} as const

afterEach(dismissAll)

describe('useConfirmDialog', () => {
  it('settles requests in order and ignores duplicate answers from the previous dialog', async () => {
    const first = requestConfirmation(options)
    const displayed = active.value!
    const second = requestConfirmation({ ...options, title: 'Second request' })
    expect(active.value?.options.title).toBe(options.title)

    settle(displayed, true)
    await expect(first).resolves.toBe(true)
    expect(active.value?.options.title).toBe('Second request')

    settle(displayed, true)
    expect(active.value?.options.title).toBe('Second request')
    settle(active.value!, false)
    await expect(second).resolves.toBe(false)
    expect(active.value).toBeUndefined()
  })

  it('dismisses outstanding requests when the host is removed and accepts future requests', async () => {
    const first = requestConfirmation(options)
    const second = requestConfirmation(options)
    dismissAll()
    await expect(Promise.all([first, second])).resolves.toEqual([false, false])

    const next = requestConfirmation(options)
    settle(active.value!, true)
    await expect(next).resolves.toBe(true)
  })
})
