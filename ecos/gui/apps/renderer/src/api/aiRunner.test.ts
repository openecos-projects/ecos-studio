import { it, expect, afterEach, vi } from 'vitest'
import { aiRunnerApi } from './aiRunner'
afterEach(() => vi.unstubAllGlobals())
it('round trips status, cursors, updates and subscription cleanup through preload', async () => {
  const stop = vi.fn()
  const api = {
    getStatus: vi.fn(async () => ({ persistenceMode: 'detached_daemon' })),
    subscribe: vi.fn(async () => 8),
    unsubscribe: vi.fn(),
    onEvent: vi.fn(() => stop),
  }
  vi.stubGlobal('window', { ecosDesktop: { aiRunner: api } })
  const ref = { projectRoot: '/design', sessionId: 'abc' }
  expect((await aiRunnerApi.getStatus()).persistenceMode).toBe('detached_daemon')
  const listener = vi.fn()
  const off = aiRunnerApi.onEvent(listener)
  expect(await aiRunnerApi.subscribe({ ...ref, afterSeq: 4 })).toBe(8)
  expect(api.onEvent).toHaveBeenCalledWith(listener)
  off()
  expect(stop).toHaveBeenCalledOnce()
  await aiRunnerApi.unsubscribe(ref)
  expect(api.unsubscribe).toHaveBeenCalledWith(ref)
})
it('reports an unavailable desktop bridge', () => {
  vi.stubGlobal('window', { ecosDesktop: {} })
  expect(() => aiRunnerApi.getStatus()).toThrow('desktop')
})
