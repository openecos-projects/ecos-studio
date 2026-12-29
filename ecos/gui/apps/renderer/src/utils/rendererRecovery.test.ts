// @vitest-environment happy-dom
import { expect, it, vi, onTestFinished } from 'vitest'
import { installRendererRecovery } from './rendererRecovery'

it('offers recovery outside the app without automatic reloads or leaking rejection details', async () => {
  const reload = vi.fn()
  const recovery = installRendererRecovery(reload)
  onTestFinished(recovery.dispose)
  for (const type of ['unhandledrejection', 'vite:preloadError', 'unhandledrejection']) {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      reason: 'sk-private',
    })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(document.querySelectorAll('[role=alert]')).toHaveLength(1)
  }
  const banner = document.querySelector('[role=alert]')!
  expect(banner.textContent).toContain('Page failed to load')
  expect(banner.textContent).not.toContain('private')
  expect(reload).not.toHaveBeenCalled()
  const [retry, dismiss, copy] = banner.querySelectorAll('button')
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  onTestFinished(() => {
    write.mockRestore()
  })
  copy.click()
  await vi.waitFor(() => expect(write).toHaveBeenCalledOnce())
  expect(write.mock.calls[0][0]).toMatch(/^ECOS Studio · CHUNK_LOAD_FAILED · [\dT:.Z-]+$/)
  retry.click()
  expect(reload).toHaveBeenCalledOnce()
  dismiss.click()
  expect(banner.isConnected).toBe(false)
})
