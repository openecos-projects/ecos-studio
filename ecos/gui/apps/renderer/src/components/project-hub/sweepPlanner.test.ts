import { describe, expect, it } from 'vitest'
import {
  earliestAffectedStep,
  planParameterSweep,
  rollupSweepBatch,
} from './sweepPlanner'
import type { SweepBatchRecord } from '@ecos-studio/shared'

const input = {
  kind: 'parameter' as const,
  sourceWorkspaceId: 'base',
  prefix: 'density',
  key: 'config.placement.density',
  values: '0.55,0.65,0.75',
  requestedStep: 'Route',
  occupiedIds: ['DENSITY_0_55', 'density_0_55_2'],
}

describe('sweep planner', () => {
  it('resolves the earliest affected step and stable collision-free IDs', () => {
    expect(planParameterSweep(input).plan).toMatchObject({
      fromStep: 'Place',
      variants: [
        { id: 'density_0_55_3', sets: ['place.target_density=0.55'] },
        { id: 'density_0_65', sets: ['place.target_density=0.65'] },
        { id: 'density_0_75', sets: ['place.target_density=0.75'] },
      ],
    })
    expect(earliestAffectedStep(['sta.something', 'cts.param'])).toBe('CTS')
    expect(
      planParameterSweep({ ...input, kind: 'frequency', values: '80,100,120' }).plan,
    ).toMatchObject({
      fromStep: 'Synth',
      variants: [{ id: 'density_80', sets: ['design.frequency_mhz=80'] }, {}, {}],
    })
  })

  it('rejects malformed, duplicate and out-of-range values', () => {
    expect(planParameterSweep({ ...input, prefix: '../bad' }).error).toBe('prefix')
    expect(planParameterSweep({ ...input, values: '0.55,0.550' }).error).toBe('values')
    expect(planParameterSweep({ ...input, values: '0.55,1.05' }).error).toBe('density')
    expect(
      planParameterSweep({ ...input, kind: 'frequency', values: '100,-10' }).error,
    ).toBe('frequency')
  })

  it('rolls up progress and excludes baseline, pinned, and tied best workspaces from cleanup', () => {
    const batch: SweepBatchRecord = {
      id: 'b',
      prefix: 'test',
      sourceWorkspaceId: 'base',
      fromStep: 'Place',
      kind: 'parameter',
      createdAt: '',
      workspaceIds: ['best', 'tie', 'baseline', 'locked', 'other', 'active'],
    }
    const workspaces = [
      { id: 'best', status: 'succeeded', qorScore: 90 },
      { id: 'tie', status: 'succeeded', qorScore: 90 },
      { id: 'baseline', status: 'succeeded', qorScore: 85 },
      { id: 'locked', status: 'failed' },
      { id: 'other', status: 'succeeded', qorScore: 82 },
      { id: 'active', status: 'running' },
    ] as const
    expect(
      rollupSweepBatch(batch, workspaces, new Set(['baseline', 'locked'])),
    ).toMatchObject({
      status: 'running',
      counts: { succeeded: 4, failed: 1, running: 1, queued: 0 },
      best: { id: 'best' },
      cleanupIds: ['other'],
    })
    expect(rollupSweepBatch(batch, workspaces.slice(0, 5), new Set()).status).toBe(
      'failed',
    )
  })
})
