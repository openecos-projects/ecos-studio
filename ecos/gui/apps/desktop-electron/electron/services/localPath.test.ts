import { LocalPathOutsideRootError, resolveContainedLocalPath } from '@ecos-studio/shared'
import { describe, expect, it } from 'vitest'

describe('resolveContainedLocalPath', () => {
  it('resolves project resource paths inside the allowed root', () => {
    expect(resolveContainedLocalPath('/tmp/project', 'output/preview.bin')).toBe(
      '/tmp/project/output/preview.bin',
    )
  })

  it('rejects escape attempts outside the allowed root', () => {
    expect(() => resolveContainedLocalPath('/tmp/project', '../secrets.txt')).toThrow(
      LocalPathOutsideRootError,
    )
  })
})
