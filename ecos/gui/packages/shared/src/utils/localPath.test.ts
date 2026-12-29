import { describe, expect, it } from 'vitest'

import {
  isAbsoluteLocalPath,
  isWindowsDrivePath,
  joinLocalPath,
  LocalPathOutsideRootError,
  normalizeLocalPath,
  resolveContainedLocalPath,
} from './localPath.ts'

describe('local path helpers', () => {
  it.each([
    ['C:\\Users\\ecos', true],
    ['D:/projects/chip', true],
    ['/home/ecos', false],
    ['relative/path', false],
  ])('detects Windows drive path %s', (path, expected) => {
    expect(isWindowsDrivePath(path)).toBe(expected)
  })

  it.each([
    ['/home/ecos', true],
    ['\\network\\share', true],
    ['C:\\Users\\ecos', true],
    ['D:/projects/chip', true],
    ['relative/path', false],
  ])('detects absolute local path %s', (path, expected) => {
    expect(isAbsoluteLocalPath(path)).toBe(expected)
  })

  it.each([
    ['foo//bar/./baz', 'foo/bar/baz'],
    ['foo/bar/../baz', 'foo/baz'],
    ['/home//ecos/../chip', '/home/chip'],
    ['C:/Users/ecos/../chip', 'C:\\Users\\chip'],
    ['C:\\Users\\ecos\\.\\chip', 'C:\\Users\\ecos\\chip'],
    ['\\\\server\\share\\..\\chip', '\\\\server\\chip'],
  ])('normalizes %s to %s', (path, expected) => {
    expect(normalizeLocalPath(path)).toBe(expected)
  })

  it.each([
    ['/home/ecos/project', 'rtl/top.v', '/home/ecos/project/rtl/top.v'],
    ['/home/ecos/project/', '/rtl/top.v', '/home/ecos/project/rtl/top.v'],
    ['C:\\Users\\ecos\\project', 'rtl/top.v', 'C:\\Users\\ecos\\project\\rtl\\top.v'],
  ])('joins %s and %s', (basePath, relativePath, expected) => {
    expect(joinLocalPath(basePath, relativePath)).toBe(expected)
  })

  it('resolves contained relative paths', () => {
    expect(resolveContainedLocalPath('/home/ecos/project', 'logs/run.log')).toBe(
      '/home/ecos/project/logs/run.log',
    )
  })

  it.each(['../outside.txt', '/tmp/outside.txt', ''])(
    'rejects path outside the root: %s',
    (relativePath) => {
      expect(() => resolveContainedLocalPath('/home/ecos/project', relativePath)).toThrow(
        LocalPathOutsideRootError,
      )
    },
  )
})
