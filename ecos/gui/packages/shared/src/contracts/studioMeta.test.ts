import { describe, expect, it } from 'vitest'
import {
  createEmptyStudioMeta,
  mergeStudioMeta,
  normalizeProjectStudioMeta,
} from './studioMeta'

describe('Studio metadata contract', () => {
  it.each([null, undefined, [], 12, 'bad'] as unknown[])(
    'normalizes invalid documents',
    (value) => {
      expect(normalizeProjectStudioMeta(value)).toEqual(createEmptyStudioMeta())
    },
  )

  it('keeps usable fields in a partially corrupt document', () => {
    const result = normalizeProjectStudioMeta({
      schemaVersion: 1,
      updatedAt: 123,
      specTargets: {
        minSetupWnsNs: 0,
        maxPowerMw: NaN,
        maxDrcCount: null,
        notes: 'Signoff',
      },
      workspaceAnnotations: {
        ws0: { tags: [' fast ', 'fast', 5, ''], note: 7, pinned: 'true' },
        ws1: { pinned: true },
        ws2: [],
      },
      sweepBatches: [
        { id: 'bad' },
        {
          id: 'b',
          kind: 'frequency',
          prefix: 'freq',
          sourceWorkspaceId: 'ws0',
          fromStep: 'Synth',
          workspaceIds: ['ws1', 'ws1'],
        },
      ],
      iterations: [
        {
          id: 'i',
          workspaceId: 'ws1',
          sets: ['design.frequency_mhz=80'],
          source: 'recipe',
        },
        null,
      ],
    })
    expect(result.specTargets).toEqual({
      minSetupWnsNs: 0,
      maxDrcCount: null,
      notes: 'Signoff',
    })
    expect(result.workspaceAnnotations).toEqual({
      ws0: { tags: ['fast'], note: '', pinned: false },
      ws1: { tags: [], note: '', pinned: true },
    })
    expect(result.sweepBatches.map(({ workspaceIds }) => workspaceIds)).toEqual([['ws1']])
    expect(result.iterations[0]).toMatchObject({
      id: 'i',
      sets: ['design.frequency_mhz=80'],
      source: 'recipe',
    })
  })

  it('combines incremental updates and supports clearing targets', () => {
    const first = mergeStudioMeta(createEmptyStudioMeta(), {
      specTargets: { maxDrcCount: 0, notes: 'keep' },
      workspaceAnnotations: { a: { tags: ['baseline'], note: '', pinned: true } },
    })
    const next = mergeStudioMeta(first, {
      specTargets: { minSetupWnsNs: 0 },
      workspaceAnnotations: { b: { tags: [], note: 'new', pinned: false } },
    })
    expect(next.specTargets).toEqual({ maxDrcCount: 0, notes: 'keep', minSetupWnsNs: 0 })
    expect(Object.keys(next.workspaceAnnotations)).toEqual(['a', 'b'])
    expect(mergeStudioMeta(next, { specTargets: null }).specTargets).toBeNull()
  })
})
