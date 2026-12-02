import { describe, expect, it } from 'vitest'
import { buildFlowKpis } from './flowKpiData'

const inputs: Parameters<typeof buildFlowKpis>[0] = {
  qor: null,
  checklist: { passed: 0, total: 0, blocked: 0, warning: 0 },
  sta: null,
  drc: null,
  lvs: null,
  trends: null,
}

describe('flow KPI data', () => {
  it('uses unavailable values without assigning a passing tone', () => {
    const items = buildFlowKpis(inputs)
    expect(items[0]).toMatchObject({ value: 'NR', tone: 'unrated' })
    expect(items.map((item) => item.tone)).toEqual(Array(6).fill('unrated'))
    expect(items[1].value).toBe('0/0')
  })

  it('keeps setup and hold signs independent and targets the failing verification insight', () => {
    const items = buildFlowKpis({
      ...inputs,
      checklist: { passed: 3, total: 5, blocked: 0, warning: 2 },
      sta: {
        corners: [],
        pathGroups: [],
        selectedPathGroup: '',
        worstSetup: { corner: 'SS', wns: 0 },
        worstHold: { corner: 'FF', wns: -0.025 },
        frequencyMhz: 124.56,
        setupViolationCount: 0,
        holdViolationCount: 3,
        allCornersMet: false,
      },
      drc: {
        headers: [],
        layerColumns: [],
        totalColumn: '',
        types: [],
        totalByLayer: [],
        totalCount: 0,
      },
      lvs: { sections: [], violationCount: 4 },
    })
    expect(items[1]).toMatchObject({
      value: '3/5',
      tone: 'yellow',
      badge: 'flowKpiWarning',
    })
    expect(items[2]).toMatchObject({
      value: '0.000 ns / 124.6 MHz',
      tone: 'green',
      target: 'timing',
    })
    expect(items[3]).toMatchObject({ value: '-0.025 ns', tone: 'red', target: 'timing' })
    expect(items[4]).toMatchObject({ value: '0 / 4', tone: 'red', target: 'lvs' })
  })

  it('selects the most recent populated area and falls back to comparison metrics', () => {
    const qor: NonNullable<typeof inputs.qor> = {
      workspaceId: 'one',
      workspaceName: 'One',
      score: 91.23,
      scalarStatus: 'GREEN',
      baselineWorkspaceId: null,
      baselineWorkspaceName: null,
      baselineScore: null,
      baselineScalarStatus: 'NOT_RATED',
      isBaselineWorkspace: false,
      available: true,
      deltas: [],
      metrics: [
        {
          currentValue: 500,
          metricName: 'die_area',
          step: 'Harden',
          unit: 'µm²',
          displayName: 'Die Area',
          baselineValue: null,
          absoluteDelta: null,
          relativeDeltaPct: null,
          state: 'neutral',
          polarity: 'lower_is_better',
          baselinePolarity: null,
          isDirectional: false,
        },
      ],
    }
    const trends: NonNullable<typeof inputs.trends> = {
      steps: [],
      rows: [
        {
          id: 'total_cell_area',
          label: 'Cell area',
          unit: 'um2',
          group: 'Area',
          polarity: 'lower_is_better',
          values: [3, 24.56, null],
          deltas: [],
          deltaStates: [],
        },
      ],
    }
    expect(buildFlowKpis({ ...inputs, qor, trends })[5].value).toBe('24.6 µm²')
    const items = buildFlowKpis({
      ...inputs,
      qor,
      checklist: { passed: 1, total: 2, warning: 0, blocked: 1 },
    })
    expect(items[0]).toMatchObject({ value: '91.2', tone: 'green' })
    expect(items[1]).toMatchObject({ value: '1/2', tone: 'red', badge: 'flowKpiBlocked' })
    expect(items[5]).toMatchObject({ value: '500.0 µm²', target: 'db-trends' })
  })
})
