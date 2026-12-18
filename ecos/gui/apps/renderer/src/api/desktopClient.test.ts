import { describe, expect, it } from 'vitest'
import {
  DesktopClientError,
  toDesktopClientError,
  unwrapDesktop,
  type DesktopResult,
} from './desktopClient'

describe('SPI-15 Renderer desktopClient', () => {
  it('unwraps successful DTOs and throws typed DesktopClientError on failure DTOs', () => {
    const ok: DesktopResult<{ count: number }> = { ok: true, data: { count: 7 } }
    expect(unwrapDesktop(ok)).toEqual({ count: 7 })

    const fail: DesktopResult<never> = {
      ok: false,
      error: {
        code: 'EAGAIN',
        name: 'Error',
        message: 'Resource busy',
        requestId: 'req-9',
        retryable: true,
        ecos_error: {
          schema_version: 1,
          occurrence_id: 'err_desktop_test_01',
          code: 'desktop.eagain',
          category: 'concurrency',
          retryable: true,
          retry_mode: 'transient',
          request_id: 'req-9',
          message: 'Resource busy',
        },
      },
    }
    expect(() => unwrapDesktop(fail)).toThrow(DesktopClientError)
    const err = toDesktopClientError(fail)
    expect(err.code).toBe('EAGAIN')
    expect(err.requestId).toBe('req-9')
    expect(err.retryable).toBe(true)
    expect(err.ecosError?.code).toBe('desktop.eagain')
  })
})
