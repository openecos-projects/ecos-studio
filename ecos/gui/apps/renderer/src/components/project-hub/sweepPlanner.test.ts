import { describe, expect, it } from 'vitest'
import { earliestAffectedStep, planParameterSweep } from './sweepPlanner'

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

  it('allows PlaceOpt timing_opt.hold_margin sweeps at CTS', () => {
    expect(
      planParameterSweep({
        ...input,
        key: 'timing_opt.hold_margin',
        values: '0.02,0.04',
      }).plan,
    ).toMatchObject({
      fromStep: 'CTS',
      variants: [
        { sets: ['timing_opt.hold_margin=0.02'] },
        { sets: ['timing_opt.hold_margin=0.04'] },
      ],
    })
  })

  it.each([
    'timing_optimization:timing_opt.hold_margin',
    'diff_opt:place.target_density',
    'sizer.vt_suffixes',
  ])('keeps %s out of new sweeps', (key) => {
    expect(planParameterSweep({ ...input, key }).error).toBe('key')
  })

  it('rejects malformed, duplicate and out-of-range values', () => {
    expect(planParameterSweep({ ...input, prefix: '../bad' }).error).toBe('prefix')
    expect(planParameterSweep({ ...input, values: '0.55,0.550' }).error).toBe('values')
    expect(planParameterSweep({ ...input, values: '0.55,1.05' }).error).toBe('density')
    expect(
      planParameterSweep({ ...input, kind: 'frequency', values: '100,-10' }).error,
    ).toBe('frequency')
  })
})
