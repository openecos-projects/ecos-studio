import { expect, it } from 'vitest'
import {
  buildDrcRuleLayerMatrix,
  buildPowerBreakdown,
  buildQorRadarOption,
  buildStageDelaySegments,
} from './engineeringAnalysisModels'
import type { StaCriticalPath } from '@/components/flow-insights/flowInsightsData'

it('sorts layers numerically and rules by total while keeping the source columns aligned', () => {
  const matrix = buildDrcRuleLayerMatrix({
    headers: [],
    totalColumn: 'Total',
    totalByLayer: [3, 11],
    totalCount: 14,
    layerColumns: ['M10', 'M2'],
    types: [
      { name: 'spacing', values: [1, 11], total: 12, maxLayer: 'M2' },
      { name: 'width', values: [2, 0], total: 2, maxLayer: 'M10' },
    ],
  })
  expect(matrix).toEqual({
    columns: ['M2', 'M10'],
    rows: [
      { rule: 'spacing', cells: [11, 1], total: 12 },
      { rule: 'width', cells: [0, 2], total: 2 },
    ],
    maxCellCount: 11,
  })
  expect(buildDrcRuleLayerMatrix(null)).toEqual({
    columns: [],
    rows: [],
    maxCellCount: 0,
  })
})
it('splits positive STA increments into cell and net contributions', () => {
  const stages = [
    { cell: 'buf', pin: 'Y', delayNs: 3, arrivalNs: 3 },
    { cell: '', pin: 'A', delayNs: 1, arrivalNs: 4 },
    { cell: '', pin: 'clk', delayNs: -1, arrivalNs: null },
  ]
  const path: StaCriticalPath = {
    id: 'p0',
    corner: 'ss',
    analysisType: 'setup',
    slackNs: -0.1,
    stageCount: stages.length,
    stages,
  }
  expect(
    buildStageDelaySegments(path).map(({ kind, percent }) => [kind, percent]),
  ).toEqual([
    ['cell', 75],
    ['net', 25],
  ])
  expect(buildStageDelaySegments(null)).toEqual([])
})
it('uses total internal, switching and leakage power and handles a zero result', () => {
  expect(
    buildPowerBreakdown({ internalUw: 5, switchingUw: 3, leakageUw: 2, dynamicUw: 8 }),
  ).toEqual({
    totalUw: 10,
    parts: [
      { id: 'internal', powerUw: 5, percent: 50 },
      { id: 'switching', powerUw: 3, percent: 30 },
      { id: 'leakage', powerUw: 2, percent: 20 },
    ],
  })
  expect(
    buildPowerBreakdown({
      internalUw: 0,
      switchingUw: -1,
      leakageUw: NaN,
      dynamicUw: 0,
    })?.parts.map(({ percent }) => percent),
  ).toEqual([0, 0, 0])
})
it('builds a matched-axis radar and drops unavailable scores', () => {
  const option = buildQorRadarOption(
    { timing: 90, power: 80, area: null },
    { timing: 70, power: 82, area: 90 },
    true,
  )
  expect(option.radar).toMatchObject({
    indicator: [
      { name: 'timing', max: 100 },
      { name: 'power', max: 100 },
    ],
  })
  expect(option.series).toMatchObject([
    {
      data: [
        { name: 'Current', value: [90, 80] },
        { name: 'Baseline', value: [70, 82] },
      ],
    },
  ])
})

it('anchors the legend at the bottom and raises the radar to leave room for axis labels', () => {
  const option = buildQorRadarOption(
    { timing: 90, power: 80, area: 85 },
    { timing: 70, power: 82, area: 90 },
    true,
  )
  expect(option.legend).toMatchObject({ bottom: 0 })
  expect(option.radar).toMatchObject({
    center: ['50%', '42%'],
    radius: '54%',
    axisNameGap: 8,
  })
})
