import { expect, it } from 'vitest'
import measurement from '../../../ai-core/src/__tests__/timing.json'
import {
  parseTimingMeasurement,
  parseTimingRun,
  parseTimingWhatIf,
} from './timingEstimate.ts'

const source = { targetProfile: 'free', workspacePath: '/project' }
it('defaults to combined, rejects arbitrary flags, unsafe SDC and invalid clock or planning options', () => {
  expect(parseTimingRun(source)).toMatchObject({
    mode: 'combined',
    profile: 'fast-timing-v1',
    topPaths: 10,
  })
  for (const bad of [
    { profile: 'other' },
    { mode: 'area' },
    { topPaths: 101 },
    { topPaths: 1.5 },
    { sdcContent: '[exec ls]' },
    { sdcContent: 'x'.repeat(262145) },
    { sdcPath: '/etc/passwd' },
    { clockPort: 'clk', noClock: true },
    { overrideUtilizations: { compact: 1 } },
    { targetFrequencyMhz: NaN },
  ]) {
    expect(() => parseTimingRun({ ...source, ...bad })).toThrow(/请|SDC/)
  }
  expect(() =>
    parseTimingWhatIf({
      targetProfile: 'free',
      snapshotId: 'a'.repeat(36),
      congestionAssumption: 'arbitrary',
    }),
  ).toThrow('布线拥塞')
})
it('validates all timing and embedded measurement fields before projection', () => {
  const parse = (change: object) =>
    parseTimingMeasurement({ ...measurement, ...change }, 'fast-timing-v1')
  expect(parse({})).toEqual(measurement)
  for (const change of [
    { areaMeasurement: null },
    { postSynthSta: { ...measurement.postSynthSta, verifiedSignoffFmaxMhz: 200 } },
    { areaMeasurement: { ...measurement.areaMeasurement, topModule: 'other' } },
    { criticalPaths: [{ ...measurement.criticalPaths[0], logicLevels: NaN }] },
    { status: 'failed' },
  ])
    expect(() => parse(change)).toThrow('时序数据')
  expect(
    parse({ postSynthSta: null, status: 'sta_failed', criticalPaths: [] }),
  ).toMatchObject({ status: 'sta_failed' })
})
