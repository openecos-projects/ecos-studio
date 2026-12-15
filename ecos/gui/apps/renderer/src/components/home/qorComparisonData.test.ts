import { describe, expect, it } from 'vitest'
import {
  buildHomeQorDetailModel,
  formatQorScore,
  formatQorValue,
  homeQorFlowStepForLabel,
  qorMetricComparisonLabel,
  qorScoreTone,
  qorScoreComparisonLabel,
  qorStepRouteTarget,
  summarizeHomeQorComparison,
} from './qorComparisonData'
import type { BackendWorkspaceQorComparison } from '@/composables/useBackendWorkspaceQor'

const directionalMetrics: BackendWorkspaceQorComparison['deltas'] = [
  {
    step: 'Route',
    metricName: 'route_wirelength',
    displayName: 'Route Wirelength',
    currentValue: 5000,
    baselineValue: 5200,
    absoluteDelta: -200,
    relativeDeltaPct: -3.8,
    state: 'improvement',
    polarity: 'lower_is_better',
    baselinePolarity: 'lower_is_better',
    isDirectional: true,
  },
  {
    step: 'Route',
    metricName: 'route_via_count',
    displayName: 'Route Via Count',
    currentValue: 1526,
    baselineValue: 1526,
    absoluteDelta: 0,
    relativeDeltaPct: 0,
    state: 'neutral',
    polarity: 'lower_is_better',
    baselinePolarity: 'lower_is_better',
    isDirectional: true,
  },
  {
    step: 'DRC',
    metricName: 'drc_count',
    displayName: 'DRC Count',
    currentValue: 1,
    baselineValue: 0,
    absoluteDelta: 1,
    relativeDeltaPct: null,
    state: 'regression',
    polarity: 'lower_is_better',
    baselinePolarity: 'lower_is_better',
    isDirectional: true,
  },
]

const comparison: BackendWorkspaceQorComparison = {
  workspaceId: 'ws_0004',
  workspaceName: 'ws_0004',
  score: 78.4,
  scalarStatus: 'YELLOW',
  baselineWorkspaceId: 'ws_0001',
  baselineWorkspaceName: 'baseline-run',
  baselineScore: 72.5,
  baselineScalarStatus: 'ORANGE',
  isBaselineWorkspace: false,
  available: true,
  metrics: [
    ...directionalMetrics,
    {
      step: 'Route',
      metricName: 'runtime_seconds',
      displayName: 'Runtime',
      currentValue: 85,
      baselineValue: 75,
      absoluteDelta: 10,
      relativeDeltaPct: 13.3,
      state: 'neutral',
      polarity: 'trend_only',
      baselinePolarity: 'trend_only',
      isDirectional: false,
    },
  ],
  deltas: directionalMetrics,
}

describe('Home QoR comparison data', () => {
  it('maps dashboard step labels to project QoR steps', () => {
    expect(homeQorFlowStepForLabel('Synthesis')).toBe('Synth')
    expect(homeQorFlowStepForLabel('Floorplan')).toBe('Floor')
    expect(homeQorFlowStepForLabel('Pre Floorplan')).toBe('Floor')
    expect(homeQorFlowStepForLabel('Macro Placement')).toBe('Floor')
    expect(homeQorFlowStepForLabel('Post Floorplan')).toBe('Floor')
    expect(homeQorFlowStepForLabel('LVS')).toBe('LVS')
    expect(homeQorFlowStepForLabel('lvs')).toBe('LVS')
    expect(homeQorFlowStepForLabel('unknown')).toBeNull()
  })

  it('resolves QoR step labels to persisted flow step ids for navigation', () => {
    const flowStepIds = [
      'Synthesis',
      'preFloorplan',
      'macroPlacement',
      'postFloorplan',
      'place',
      'CTS',
      'legalization',
      'Timing optimization',
      'route',
      'filler',
      'RCX',
      'sta',
      'powerAnalysis',
      'lvs',
      'postRouteLec',
      'drc',
      'Harden',
    ]
    expect(qorStepRouteTarget('Legal', flowStepIds)).toBe('legalization')
    expect(qorStepRouteTarget('Synth', flowStepIds)).toBe('Synthesis')
    expect(qorStepRouteTarget('Timing Opt', flowStepIds)).toBe('Timing optimization')
    expect(qorStepRouteTarget('Power Analysis', flowStepIds)).toBe('powerAnalysis')
    expect(qorStepRouteTarget('Post-route LEC', flowStepIds)).toBe('postRouteLec')
    expect(qorStepRouteTarget('STA', flowStepIds)).toBe('sta')
    expect(qorStepRouteTarget('Place', flowStepIds)).toBe('place')
  })

  it('opens the last flow step when a QoR step spans several flow steps', () => {
    const flowStepIds = ['preFloorplan', 'macroPlacement', 'postFloorplan', 'place']
    expect(qorStepRouteTarget('Floor', flowStepIds)).toBe('postFloorplan')
  })

  it('keeps the QoR label when no flow step matches', () => {
    expect(qorStepRouteTarget('Legal', [])).toBe('Legal')
    expect(qorStepRouteTarget('Legal', ['place', 'route'])).toBe('Legal')
  })

  it('keeps improved, regressed, unchanged, and comparable step totals distinct', () => {
    const summary = summarizeHomeQorComparison(comparison)

    expect(summary).toMatchObject({
      improvedCount: 1,
      regressedCount: 1,
      unchangedCount: 1,
      comparableCount: 3,
    })
    expect(summary.steps.find((step) => step.step === 'Route')).toMatchObject({
      improvedCount: 1,
      regressedCount: 0,
      unchangedCount: 1,
      comparableCount: 2,
    })
    expect(summary.steps.find((step) => step.step === 'DRC')).toMatchObject({
      improvedCount: 0,
      regressedCount: 1,
      unchangedCount: 0,
      comparableCount: 1,
    })
  })

  it('builds paired detail cards in flow order with matching baseline and current values', () => {
    const detail = buildHomeQorDetailModel({
      ...comparison,
      deltas: [...comparison.deltas].reverse(),
    })

    expect(detail).toMatchObject({
      baseline: { workspaceName: 'baseline-run', score: 72.5 },
      current: { workspaceName: 'ws_0004', score: 78.4 },
      scoreState: 'improvement',
    })
    expect(detail?.steps.map((step) => step.step)).toEqual(['Route', 'DRC'])
    expect(detail?.steps[0]).toMatchObject({
      label: 'Route',
      improvedCount: 1,
      unchangedCount: 1,
    })
    expect(detail?.steps[0]?.metrics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          metricName: 'runtime_seconds',
          baselineValue: 75,
          currentValue: 85,
          isDirectional: false,
          state: 'neutral',
        }),
        expect.objectContaining({
          metricName: 'route_via_count',
          baselineValue: 1526,
          currentValue: 1526,
          state: 'neutral',
        }),
        expect.objectContaining({
          metricName: 'route_wirelength',
          baselineValue: 5200,
          currentValue: 5000,
          state: 'improvement',
        }),
      ]),
    )
  })

  it('keeps current-only metrics in the detail model without inventing a baseline', () => {
    const detail = buildHomeQorDetailModel({
      ...comparison,
      baselineScore: null,
      baselineScalarStatus: 'NOT_RATED',
      baselineWorkspaceName: null,
      available: false,
      deltas: [],
      metrics: [
        {
          ...comparison.metrics[0]!,
          absoluteDelta: null,
          baselinePolarity: null,
          baselineValue: null,
          isDirectional: false,
          relativeDeltaPct: null,
          state: 'neutral',
        },
      ],
    })

    expect(detail).toMatchObject({
      baseline: { score: null },
      current: { score: 78.4 },
      steps: [
        {
          metrics: [
            expect.objectContaining({
              baselineValue: null,
              currentValue: 5000,
              metricName: 'route_wirelength',
            }),
          ],
          step: 'Route',
        },
      ],
    })
  })

  it('formats scores, values, and comparison labels for the detail dialog', () => {
    expect(formatQorScore(88)).toBe('88.0')
    expect(formatQorScore(81.45519607843136)).toBe('81.5')
    expect(formatQorScore(88.04)).toBe('88.0')
    expect(formatQorValue(60.824, 'MB')).toBe('60.824 MB')
    expect(
      qorMetricComparisonLabel({
        absoluteDelta: 0.246,
        relativeDeltaPct: 0.404446,
        state: 'regression',
        unit: 'MB',
        isDirectional: true,
        polarity: 'lower_is_better',
        baselinePolarity: 'lower_is_better',
      }),
    ).toBe('Regressed by 0.246 MB (0.404446%)')
    expect(qorScoreComparisonLabel(88, 87.7)).toBe('Improved 0.3')
    expect(
      qorMetricComparisonLabel({
        absoluteDelta: null,
        relativeDeltaPct: null,
        state: 'neutral',
        isDirectional: false,
        polarity: 'trend_only',
        baselinePolarity: 'trend_only',
      }),
    ).toBe('No directional QoR rule')
  })

  it('maps the qor-v3 scalar status to the score tone', () => {
    expect(qorScoreTone('GREEN')).toBe('green')
    expect(qorScoreTone('YELLOW')).toBe('yellow')
    expect(qorScoreTone('ORANGE')).toBe('orange')
    expect(qorScoreTone('RED')).toBe('red')
    expect(qorScoreTone('FAIL')).toBe('red')
    expect(qorScoreTone('NOT_RATED')).toBe('unrated')
    expect(qorScoreTone(null)).toBe('unrated')
  })
})
