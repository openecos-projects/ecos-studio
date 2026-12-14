// @vitest-environment happy-dom
import { ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import { useWorkbenchLayout } from './useWorkbenchLayout'

vi.mock('@/composables/useHomeSnapshots', () => ({ useHomeSnapshots: () => ({}) }))
afterEach(() => vi.unstubAllGlobals())

it('opens one layout at a time and releases the guard on failure', async () => {
  const error = new Error('Missing layout')
  const open = vi.fn().mockRejectedValueOnce(error).mockResolvedValue(undefined)
  vi.stubGlobal('ecosDesktop', { chipViewer: { open } })
  const report = vi.fn()
  const { openLayoutStep } = useWorkbenchLayout(ref('/workspace'), report)
  const first = openLayoutStep('sta')
  expect(await openLayoutStep('drc')).toBe(false)
  expect(await first).toBe(false)
  expect(report).toHaveBeenCalledWith(error)
  expect(await openLayoutStep('drc')).toBe(true)
  expect(open).toHaveBeenCalledTimes(2)
  expect(open).toHaveBeenLastCalledWith(
    expect.objectContaining({ projectPath: '/workspace', step: 'drc', mode: 'view' }),
  )
})
