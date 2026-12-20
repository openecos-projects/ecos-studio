import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import {
  analyzePostSynthTiming as analyze,
  type EccTimingMeasurementV1,
} from './index.js'

const fixture = (): EccTimingMeasurementV1 =>
  JSON.parse(readFileSync(new URL('./__tests__/timing.json', import.meta.url), 'utf8'))

it('keeps clock-only bands scoped to reg2reg and never reports signoff frequency', () => {
  const measurement = fixture()
  measurement.postSynthSta!.pathGroups.push({
    ...measurement.postSynthSta!.pathGroups[0],
    group: 'reg2out',
    pathCount: 0,
    worstSlackNs: -1,
  })
  const result = analyze({ measurement })
  expect(result).toMatchObject({
    status: 'complete',
    scenarioMode: 'measured_baseline',
    verifiedSignoffFmaxMhz: null,
    evidenceLevel: 'limited_evidence',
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
  expect(result.disclaimer).toContain('reg2reg')
  expect(result.disclaimer).toContain('SS/125°C')
  expect(result.disclaimer).toContain('TT/25°C')
  expect(result.rtlRecommendations).toContainEqual({
    code: 'IO_CONSTRAINTS_MISSING',
    message: expect.stringMatching(
      /reg2reg.*ICS55 9T.*set_input_delay.*set_output_delay/,
    ),
  })
  expect(result.rtlRecommendations.map((r) => r.code)).not.toContain('io_budget')
})

it.each(['in2reg', 'reg2out', 'in2out'] as const)(
  'keeps the fixed %s budget out of net and CTS overhead',
  (group) => {
    const measurement = fixture()
    const groups = measurement.postSynthSta!.pathGroups
    groups.push({ ...groups[0], group, pathCount: 1 })
    groups[0].worstSlackNs = 7
    Object.assign(measurement.criticalPaths[0], {
      pathGroup: group,
      cellDelayNs: 1.2,
      netDelayNs: 0.3,
    })
    const result = analyze({ measurement })
    expect(result.evidenceLevel).toBe('zero_wireload_sta_plus_model')
    expect(result.verifiedSignoffFmaxMhz).toBeNull()
    expect(result.disclaimer).toContain('包含已约束的 I/O')
    expect(result.rtlRecommendations.map((r) => r.code)).not.toContain(
      'IO_CONSTRAINTS_MISSING',
    )
    const { optimistic, expected, conservative } = result.postRouteReference!
    expect(optimistic.netAndClockOverheadPct).toBeCloseTo(
      expected.netAndClockOverheadPct - 6,
    )
    expect(conservative.netAndClockOverheadPct).toBeCloseTo(
      expected.netAndClockOverheadPct + 6,
    )
    for (const band of [optimistic, expected, conservative]) {
      const delay = 3.58 + (1.5 * band.netAndClockOverheadPct) / 100
      expect(band.estimatedPathDelayNs).toBeCloseTo(delay, 4)
      expect(band.estimatedPostRouteWnsNs).toBeCloseTo(10 - delay, 4)
      expect(band.estimatedPostRouteFmaxMhz).toBeCloseTo(1000 / delay, 2)
    }
  },
)

it('uses total delay when the worst I/O path has no matching breakdown', () => {
  const measurement = fixture()
  measurement.postSynthSta!.pathGroups[0].group = 'reg2out'
  measurement.criticalPaths[0].cellDelayNs = 1
  const io = { ...measurement.criticalPaths[0], pathGroup: 'reg2out' as const }
  for (const criticalPaths of [
    measurement.criticalPaths,
    [],
    [{ ...io, cellDelayNs: NaN }],
    [{ ...io, cellDelayNs: 10 }],
  ]) {
    const result = analyze({ measurement: { ...measurement, criticalPaths } })
    const band = result.postRouteReference!.expected
    expect(band.estimatedPathDelayNs).toBeCloseTo(
      3.58 * (1 + band.netAndClockOverheadPct / 100),
      3,
    )
    if (!criticalPaths.length) expect(result.evidenceLevel).toBe('limited_evidence')
  }
})

it('keeps full delay for a limiting internal path even with I/O constraints', () => {
  const measurement = fixture()
  const groups = measurement.postSynthSta!.pathGroups
  groups.push({ ...groups[0], group: 'in2reg', worstSlackNs: 7 })
  measurement.criticalPaths[0].cellDelayNs = 1
  const result = analyze({ measurement })
  expect(result.evidenceLevel).toBe('zero_wireload_sta_plus_model')
  const band = result.postRouteReference!.expected
  expect(band.estimatedPathDelayNs).toBeCloseTo(
    3.58 * (1 + band.netAndClockOverheadPct / 100),
    3,
  )
  measurement.sdcSummary.isVirtualClock = true
  expect(analyze({ measurement }).evidenceLevel).toBe('limited_evidence')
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

it.each(['in2reg', 'in2out', 'reg2out'] as const)(
  'uses the reported %s path to break a slack tie only when constrained',
  (group) => {
    const measurement = fixture()
    const path = measurement.criticalPaths[0]
    const groups = measurement.postSynthSta!.pathGroups
    groups.push({ ...groups[0], group, pathCount: 0 })
    const limited = analyze({ measurement })
    expect(limited.disclaimer).toContain('reg2reg-only')
    expect(limited.rtlRecommendations).toContainEqual({
      code: 'IO_CONSTRAINTS_MISSING',
      message: expect.stringMatching(/set_input_delay.*set_output_delay/),
    })
    groups[1].pathCount = 1
    Object.assign(path, { pathGroup: group, cellDelayNs: 0.7, netDelayNs: 0.1 })
    const result = analyze({ measurement })
    expect(result.evidenceLevel).toBe('zero_wireload_sta_plus_model')
    expect(result.verifiedSignoffFmaxMhz).toBeNull()
    for (const b of Object.values(result.postRouteReference!))
      expect(b.estimatedPathDelayNs).toBeCloseTo(
        3.58 + (0.8 * b.netAndClockOverheadPct) / 100,
        3,
      )
  },
)
