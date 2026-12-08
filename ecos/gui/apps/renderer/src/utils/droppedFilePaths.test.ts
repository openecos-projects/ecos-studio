// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { droppedFilePaths } from './droppedFilePaths'

afterEach(() => vi.unstubAllGlobals())

it.each(['/rtl/top.v', 'D:\\rtl\\top.v', '\\\\host\\share\\top.v'])(
  'uses the desktop path %s',
  (path) => {
    const file = new File([], 'top.v')
    const getPathForFile = vi.fn(() => path)
    vi.stubGlobal('ecosDesktop', { getPathForFile })
    expect(droppedFilePaths([file])).toEqual([path])
    expect(getPathForFile).toHaveBeenCalledWith(file)
  },
)

it('accepts a legacy absolute path only when the helper is absent', () => {
  const file = Object.assign(new File([], 'top.v'), { path: '/rtl/top.v' })
  expect(droppedFilePaths([file])).toEqual(['/rtl/top.v'])
  for (const resolve of [
    () => '',
    () => 'top.v',
    () => {
      throw new Error()
    },
  ]) {
    vi.stubGlobal('ecosDesktop', { getPathForFile: resolve })
    expect(droppedFilePaths([file])).toBeNull()
  }
})
