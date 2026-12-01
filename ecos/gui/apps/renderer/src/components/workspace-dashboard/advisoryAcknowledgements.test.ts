// @vitest-environment happy-dom
import { computed } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const key = {
  workspacePath: '/work/demo',
  workspaceRevision: 4,
  stepId: 'place',
  itemId: 'check.a',
}

describe('local advisory acknowledgements', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.resetModules()
  })

  it('updates the count and saves the reason across reloads', async () => {
    const store = await import('./advisoryAcknowledgements')
    const count = computed(() => store.acknowledgedCountForStep(key))
    expect(count.value).toBe(0)

    store.acknowledgeItem(key, '  Reviewed report  ')
    expect(count.value).toBe(1)
    expect(store.getAcknowledgement(key)).toEqual({ reason: 'Reviewed report' })

    vi.resetModules()
    const reloaded = await import('./advisoryAcknowledgements')
    expect(reloaded.getAcknowledgement(key)).toEqual({ reason: 'Reviewed report' })
    reloaded.clearAcknowledgement(key)
    expect(reloaded.getAcknowledgement(key)).toBeUndefined()
    expect(reloaded.acknowledgedCountForStep(key)).toBe(0)

    vi.resetModules()
    expect(
      (await import('./advisoryAcknowledgements')).getAcknowledgement(key),
    ).toBeUndefined()
  })

  it('isolates revisions, workspaces, steps, and findings', async () => {
    const store = await import('./advisoryAcknowledgements')
    store.acknowledgeItem(key)
    expect(store.getAcknowledgement(key)).toEqual({ reason: '' })
    for (const other of [
      { ...key, workspaceRevision: 5 },
      { ...key, workspaceRevision: undefined },
      { ...key, workspacePath: '/work/other' },
      { ...key, stepId: 'route' },
      { ...key, itemId: 'check.b' },
    ]) {
      expect(store.getAcknowledgement(other)).toBeUndefined()
    }
  })

  it('keeps the acknowledgement usable if localStorage rejects a write', async () => {
    const store = await import('./advisoryAcknowledgements')
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    })
    try {
      store.acknowledgeItem(key)
      expect(store.getAcknowledgement(key)).toEqual({ reason: '' })
      store.clearAcknowledgement(key)
      expect(store.getAcknowledgement(key)).toBeUndefined()
    } finally {
      write.mockRestore()
    }
  })
})
