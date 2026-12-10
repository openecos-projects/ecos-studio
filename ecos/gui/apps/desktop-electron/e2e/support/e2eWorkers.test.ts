import { describe, expect, it } from 'vitest'
import { resolveE2EParallelConfig } from './e2eWorkers'

describe('resolveE2EParallelConfig', () => {
  it.each([undefined, '', ' ', '1', '0', '-2', 'abc', '2.5', '1e2'])(
    'runs files serially for %s',
    (value) => {
      expect(resolveE2EParallelConfig(value)).toEqual({ fileParallelism: false })
    },
  )

  it.each([
    [2, 1],
    [4, 1],
    [8, 2],
    [16, 4],
    [64, 4],
  ])('auto on %i CPUs uses %i worker(s)', (cpus, workers) => {
    expect(resolveE2EParallelConfig(' AUTO ', cpus)).toEqual(
      workers === 1
        ? { fileParallelism: false }
        : { fileParallelism: true, maxWorkers: workers, pool: 'forks' },
    )
  })

  it('uses the explicit worker count', () => {
    expect(resolveE2EParallelConfig(' 3 ', 2)).toEqual({
      fileParallelism: true,
      maxWorkers: 3,
      pool: 'forks',
    })
  })
})
