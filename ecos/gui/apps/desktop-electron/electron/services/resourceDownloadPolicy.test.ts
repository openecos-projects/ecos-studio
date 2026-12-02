import { describe, expect, it } from 'vitest'
import {
  canFailOver,
  hasDownloadMirror,
  orderDownloadSources,
} from './resourceDownloadPolicy'
import type { ResourceMirrorMode } from '@ecos-studio/shared'

describe('resource download policy', () => {
  it.each<[ResourceMirrorMode, boolean, string, string | null]>([
    ['auto', false, 'primary', 'mirror'],
    ['auto', true, 'mirror', 'primary'],
    ['cnb', false, 'mirror', 'primary'],
    ['github', true, 'primary', null],
  ])(
    'orders sources for %s with remembered mirror = %s',
    (mode, remembered, first, second) => {
      expect(orderDownloadSources('primary', ' mirror ', mode, remembered)).toMatchObject(
        { first, second },
      )
    },
  )

  it('keeps mirrorless downloads on the primary and detects mirrors on PDK parts', () => {
    expect(orderDownloadSources('primary', ' ', 'cnb', true)).toEqual({
      first: 'primary',
      second: null,
      mirror: null,
    })
    expect(hasDownloadMirror({ cnb_url: ' ' })).toBe(false)
    expect(
      hasDownloadMirror({ packages: [{ cnb_url: 'https://mirror.example/lib.tar' }] }),
    ).toBe(true)
    expect(
      hasDownloadMirror({
        supplemental_assets: [{ cnb_url: 'https://mirror.example/model.tar' }],
      }),
    ).toBe(true)
  })

  it('fails over only when another source is available and the download was not aborted', () => {
    expect(canFailOver('mirror', new Error('download failed'))).toBe(true)
    expect(canFailOver(null, new Error('download failed'))).toBe(false)
    expect(canFailOver('mirror', new DOMException('Cancelled', 'AbortError'))).toBe(false)
    expect(canFailOver('mirror', new Error('download failed'), AbortSignal.abort())).toBe(
      false,
    )
  })
})
