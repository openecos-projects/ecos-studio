import { describe, expect, it } from 'vitest'
import { timingOverview } from './timingOverview.fixture'
import {
  buildDrcRelatedMetrics,
  buildRuntimeWaterfallModel,
  buildStepResourcesModel,
  canonicalStepKey,
  flowInsightStepStateIcon,
  flowInsightStepTone,
  formatStaPathPreview,
  metricHeatLevel,
  parseDrcStatisCsv,
  selectStaCriticalPaths,
  selectStaPathGroup,
} from './flowInsightsData'

function insightStep(
  name: string,
  runtimeSeconds: number | null,
  peakMemoryMb: number | null = null,
) {
  return {
    name,
    key: canonicalStepKey(name),
    tool: 'ecc',
    state: runtimeSeconds === null ? 'Ongoing' : 'Success',
    runtimeSeconds,
    peakMemoryMb,
    successful: runtimeSeconds !== null,
    directory: `/ws/${name.toLowerCase()}_ecc`,
  }
}

describe('flow insights data', () => {
  it('normalizes step keys', () => {
    expect(canonicalStepKey('05_placement_placeopt')).toBe('Place')
    expect(canonicalStepKey('06_cts_placeopt')).toBe('CTS')
    expect(canonicalStepKey('07_routing_placeopt')).toBe('Route')
    expect(canonicalStepKey('pre_floorplan')).toBe('Floor')
    expect(canonicalStepKey('Timing optimization')).toBe('Sizer')
    expect(canonicalStepKey('timing_optimization_sizer')).toBe('Sizer')
    expect(canonicalStepKey('sta_ecc')).toBe('STA')
    expect(canonicalStepKey('preFloorplan')).toBe('Floor')
    expect(canonicalStepKey('macroPlacement')).toBe('Floor')
    expect(canonicalStepKey('postFloorplan')).toBe('Floor')
  })

  it('marks STA as the runtime and memory bottleneck for the ws_0007 sequence', () => {
    const names = [
      'Synthesis',
      'Floorplan',
      'place',
      'CTS',
      'legalization',
      'Timing optimization',
      'route',
      'drc',
      'filler',
      'RCX',
      'STA',
      'Harden',
    ]
    const runtimes = [22.8, 2.3, 2.1, 66.7, 30.7, 3.0, 11.1, 4.1, 3.5, 8.2, 215.479, 12.8]
    const memories = [1706, 73, 101, 865, 2024, 148, 166, 213, 120, 831, 11482.379, 831]
    const steps = names.map((name, index) =>
      insightStep(name, runtimes[index], memories[index]),
    )
    const model = buildStepResourcesModel(steps)
    expect(model.steps[model.runtimeBottleneckIndex]?.key).toBe('STA')
    expect(model.rows[0]?.values[10]).toBe(215.479)
    expect(model.peakMemoryMb).toBeCloseTo(11482.379)
    expect(model.steps[model.memoryBottleneckIndex]?.key).toBe('STA')
    expect(model.totalRuntimeSeconds).toBeCloseTo(382.779, 2)
  })

  it('keeps DRC related route/LA cards independent of the CSV total', () => {
    expect(
      buildDrcRelatedMetrics({
        drcCount: 0,
        routeDrViolations: 0,
        routeLaOverflow: 3,
        drcStepName: 'drc',
        routeStepName: 'route',
      }),
    ).toEqual({
      drcCount: 0,
      routeDrViolations: 0,
      routeLaOverflow: 3,
      drcStepName: 'drc',
      routeStepName: 'route',
    })
  })

  it('normalizes heat levels across reported values only', () => {
    expect(metricHeatLevel([1699, null, 5879], 5879)).toBe(1)
    expect(metricHeatLevel([1699, null, 5879], null)).toBeNull()
  })

  it('keeps a clean DRC matrix empty', () => {
    const drc = parseDrcStatisCsv(
      ['Type,MET1,VIA1,MET2,total', 'total,0,0,0,0', 'short,0,0,0,0'].join('\n'),
    )
    expect(drc?.totalCount).toBe(0)
    expect(drc?.totalByLayer).toEqual([0, 0, 0])
    expect(drc?.types[0]?.total).toBe(0)
  })

  it('filters STA overview by path group and keeps summary as the default view', () => {
    const model = timingOverview([
      {
        corner: 'MAX_125/Cworst',
        setup: { wns: 13.139, tns: 0, nvp: 0, frequencyMhz: 146 },
        hold: { wns: 0.182, tns: 0, nvp: 0 },
        groups: {
          in2out: {
            setup: { wns: -0.12, tns: -0.4, nvp: 2, frequencyMhz: 146 },
            hold: { wns: 0.05, tns: 0, nvp: 0 },
          },
        },
      },
    ])
    expect(model.worstSetup?.wns).toBe(13.139)
    const grouped = selectStaPathGroup(model, 'in2out')
    expect(grouped.selectedPathGroup).toBe('in2out')
    expect(grouped.worstSetup).toEqual({ corner: 'MAX_125/Cworst', wns: -0.12 })
    expect(grouped.setupViolationCount).toBe(2)
    expect(selectStaPathGroup(grouped, 'summary').worstSetup?.wns).toBe(13.139)
  })

  it('summarizes the first timing path for STA cell hover', () => {
    const preview = {
      corner: 'MAX_125/Cworst',
      pathId: 'timing_path_1',
      analysisType: 'setup' as const,
      pathGroup: 'clock',
      startPoint: 'launch:Q',
      endPoint: 'capture:D',
      slackNs: 13.139,
      stageCount: 2,
    }
    expect(formatStaPathPreview(preview)).toContain('launch:Q → capture:D')
  })

  it('maps step states to tones and icons', () => {
    expect(flowInsightStepTone('Ongoing')).toBe('warn')
    expect(flowInsightStepTone('')).toBe('neutral')
    expect(flowInsightStepStateIcon('good')).toBe('✓')
    expect(flowInsightStepStateIcon('neutral')).toBe('○')
  })

  it('builds a cumulative runtime waterfall and keeps pending steps as gaps', () => {
    const steps = [
      insightStep('Synthesis', 10),
      insightStep('Floorplan', 5),
      insightStep('STA', null),
    ]
    const waterfall = buildRuntimeWaterfallModel(steps)
    expect(waterfall.offsets).toEqual([0, 10, 15])
    expect(waterfall.durations).toEqual([10, 5, null])
    expect(waterfall.completedRuntimeSeconds).toBe(15)
    expect(waterfall.runningIndex).toBe(2)
  })

  it('scopes worst paths to the requested corner while keeping slack order', () => {
    const pathsByCorner = [
      {
        corner: 'MAX_125/Cworst',
        paths: [
          {
            id: 'MAX_125/Cworst:setup_slow',
            corner: 'MAX_125/Cworst',
            analysisType: 'setup' as const,
            slackNs: -0.12,
            stageCount: 1,
            stages: [],
          },
        ],
      },
      {
        corner: 'TYP/Cbest',
        paths: [
          {
            id: 'TYP/Cbest:setup_ok',
            corner: 'TYP/Cbest',
            analysisType: 'setup' as const,
            slackNs: 1.4,
            stageCount: 1,
            stages: [],
          },
          {
            id: 'TYP/Cbest:hold_bad',
            corner: 'TYP/Cbest',
            analysisType: 'hold' as const,
            slackNs: -0.03,
            stageCount: 1,
            stages: [],
          },
        ],
      },
    ]

    const acrossCorners = selectStaCriticalPaths(pathsByCorner, null)
    expect(acrossCorners.setup.map((path) => path.id)).toEqual([
      'MAX_125/Cworst:setup_slow',
      'TYP/Cbest:setup_ok',
    ])

    const scoped = selectStaCriticalPaths(pathsByCorner, 'TYP/Cbest')
    expect(scoped.setup.map((path) => path.id)).toEqual(['TYP/Cbest:setup_ok'])
    expect(scoped.hold.map((path) => path.id)).toEqual(['TYP/Cbest:hold_bad'])
  })
})
