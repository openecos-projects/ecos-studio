import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import {
  analyzePostSynthTiming as analyze,
  type EccTimingMeasurementV1,
} from './index.js'

const fixture = (): EccTimingMeasurementV1 =>
  JSON.parse(readFileSync(new URL('./__tests__/timing.json', import.meta.url), 'utf8'))

it('derates the measured delay in order and never reports signoff frequency', () => {
  const measurement = fixture()
  const result = analyze({ measurement })
  expect(result).toMatchObject({
    status: 'complete',
    scenarioMode: 'measured_baseline',
    verifiedSignoffFmaxMhz: null,
    evidenceLevel: 'zero_wireload_sta_plus_model',
    requiresResynthesisForVerification: false,
    measuredPostSynth: { maxLogicLevels: 12, postSynthFmaxMhz: 279.33, setupWnsNs: 6.42 },
  })
  const { optimistic, expected, conservative } = result.postRouteReference!
  expect(optimistic.estimatedPostRouteFmaxMhz).toBeGreaterThan(
    expected.estimatedPostRouteFmaxMhz,
  )
  expect(expected.estimatedPathDelayNs).toBeCloseTo(
    3.58 * (1 + expected.netAndClockOverheadPct / 100),
    3,
  )
  expect(conservative.estimatedPathDelayNs).toBeGreaterThan(expected.estimatedPathDelayNs)
  expect(JSON.stringify(result)).not.toMatch(/confidence/i)
  expect(result.disclaimer).toContain('非签核 STA')
})

it('shifts required times and slacks without inventing missing TNS or changing the measured netlist', () => {
  const measurement = fixture()
  const result = analyze({
    measurement,
    overrideTargetFrequencyMhz: 400,
    scenarioMode: 'measured_baseline',
  })
  expect(result).toMatchObject({
    scenarioMode: 'fixed_netlist_projection',
    requiresResynthesisForVerification: true,
    measuredPostSynth: {
      clockPeriodNs: 2.5,
      setupTnsNs: null,
      setupNvp: null,
      postSynthFmaxMhz: 279.33,
    },
    postRouteReference: { expected: { meetsTarget: 'unlikely' } },
  })
  expect(result.measuredPostSynth?.setupWnsNs).toBeCloseTo(-1.08)
  expect(result.measuredPostSynth?.pathGroups[0].worstSlackNs).toBeCloseTo(-1.08)
  expect(result.measuredPostSynth?.pathGroups[0].worstRequiredNs).toBe(2.5)
  expect(measurement).toEqual(fixture())
  expect(() => analyze({ measurement, overrideTargetFrequencyMhz: 0 })).toThrow(
    'Invalid target frequency',
  )
})

it('uses structure, congestion and IO path evidence for planning and actionable hints', () => {
  const measurement = fixture()
  measurement.criticalPaths[0].logicLevels = 24
  measurement.postSynthSta!.pathGroups[0].group = 'in2reg'
  measurement.areaMeasurement!.structureFeatures.highFanoutNetCount = 80
  const high = analyze({
    measurement,
    congestionAssumption: 'high',
    overrideTargetFrequencyMhz: 268,
  })
  const low = analyze({ measurement, congestionAssumption: 'low' })
  expect(high.postRouteReference!.expected.netAndClockOverheadPct).toBeGreaterThan(
    low.postRouteReference!.expected.netAndClockOverheadPct,
  )
  expect(high.rtlRecommendations.map((r) => r.code)).toEqual(
    expect.arrayContaining(['logic_depth', 'io_budget', 'high_fanout', 'timing_opt']),
  )
  measurement.postSynthSta!.setupWnsNs = 10
  expect(analyze({ measurement })).toMatchObject({
    postRouteReference: null,
    measuredPostSynth: { postSynthFmaxMhz: null },
  })
})

it.each([
  'no_constrained_paths',
  'unmapped_memory',
  'sta_failed',
  'unresolved_blackbox',
  'failed',
  'resource_limit',
] as const)('does not model %s', (status) => {
  const measurement = { ...fixture(), status, postSynthSta: null, criticalPaths: [] }
  expect(analyze({ measurement })).toMatchObject({
    evidenceLevel: 'incomplete',
    measuredPostSynth: null,
    postRouteReference: null,
    verifiedSignoffFmaxMhz: null,
  })
})
