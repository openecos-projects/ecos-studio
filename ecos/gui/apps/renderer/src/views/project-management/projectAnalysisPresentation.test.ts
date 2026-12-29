import { describe, expect, it } from 'vitest'
import {
  buildDashboardMetricRows,
  metricHasComparableData,
  metricPointForWorkspace,
  metricSortAriaValue,
  metricValueClass,
  nextMetricSortState,
} from './projectAnalysisPresentation'
import type {
  ProjectFlowMetricSummary,
  ProjectMetricPoint,
  ProjectMetricRow,
} from '@/utils/projectManagement'

function point(
  workspaceId: string,
  value: number | null,
  label = value === null ? 'N/A' : String(value),
): ProjectMetricPoint {
  return {
    workspaceId,
    workspaceName: workspaceId,
    value,
    label,
    state: value === null ? 'pending' : 'good',
  }
}

function metric(
  id: ProjectMetricRow['id'],
  label: string,
  points: ProjectMetricPoint[],
): ProjectMetricRow {
  return {
    id,
    label,
    hint: `${label} hint`,
    kind: 'bar',
    points,
  }
}

const flowMetricSummary: Pick<
  ProjectFlowMetricSummary,
  'runtimePoints' | 'memoryPoints'
> = {
  runtimePoints: [point('ws_a', 32, '32 s'), point('ws_b', 48, '48 s')],
  memoryPoints: [point('ws_a', 128, '128 MB'), point('ws_b', 256, '256 MB')],
}

describe('project analysis presentation', () => {
  it('builds dashboard metrics in the intended chip order, then runtime and memory', () => {
    const rows = buildDashboardMetricRows(
      [
        metric('drc', 'DRC', [point('ws_a', 0)]),
        metric('lvs', 'LVS', [point('ws_a', 0)]),
        metric('wns', 'WNS', [point('ws_a', 0.12)]),
        metric('tns', 'TNS', [point('ws_a', 0)]),
        metric('hold_wns', 'Hold WNS', [point('ws_a', 0.08)]),
        metric('hold_tns', 'Hold TNS', [point('ws_a', 0)]),
        metric('frequency', 'Frequency [MHz]', [point('ws_a', 125)]),
        metric('die_area', 'Die Area', [point('ws_a', 820)]),
        metric('core_util', 'Core Util', [point('ws_a', 0.7)]),
        metric('area', 'Area', [point('ws_a', 600)]),
      ],
      flowMetricSummary,
    )

    expect(rows.map((row) => row.id)).toEqual([
      'die_area',
      'core_util',
      'frequency',
      'wns',
      'tns',
      'hold_wns',
      'hold_tns',
      'drc',
      'lvs',
      'runtime',
      'memory',
    ])
    expect(rows[rows.length - 2]?.points).toEqual(flowMetricSummary.runtimePoints)
    expect(rows[rows.length - 1]?.points).toEqual(flowMetricSummary.memoryPoints)
  })

  it('falls back to a pending point when a workspace has no value for a metric', () => {
    const frequency = metric('frequency', 'Frequency [MHz]', [point('ws_a', 125)])

    expect(metricPointForWorkspace(frequency, 'ws_a')).toEqual(point('ws_a', 125))
    expect(metricPointForWorkspace(frequency, 'ws_b')).toEqual(point('ws_b', null))
    expect(metricPointForWorkspace({ points: [] }, 'ws_missing')).toEqual(
      point('ws_missing', null),
    )
  })

  it('maps metric state and sort interactions to display values', () => {
    expect(metricValueClass('good')).toBe('metric-good')
    expect(metricValueClass('warn')).toBe('metric-warn')
    expect(metricValueClass('bad')).toBe('metric-bad')
    expect(metricValueClass('pending')).toBe('metric-pending')
    expect(nextMetricSortState(null, 'runtime').direction).toBe('asc')
    expect(nextMetricSortState(null, 'drc').direction).toBe('asc')
    expect(nextMetricSortState(null, 'frequency')).toEqual({
      key: 'frequency',
      direction: 'desc',
    })
    expect(nextMetricSortState(null, 'memory')).toEqual({
      key: 'memory',
      direction: 'asc',
    })
    expect(
      nextMetricSortState({ key: 'frequency', direction: 'desc' }, 'frequency'),
    ).toEqual({ key: 'frequency', direction: 'asc' })
    expect(
      metricSortAriaValue({ key: 'frequency', direction: 'desc' }, 'frequency'),
    ).toBe('descending')
    expect(metricSortAriaValue({ key: 'frequency', direction: 'desc' }, 'wns')).toBe(
      'none',
    )
    const runtimePoints = [point('ws_a', 32, '32 s'), point('ws_b', 48, '48 s')]
    expect(metricHasComparableData({ points: [point('ws_a', null)] })).toBe(false)
    expect(metricHasComparableData({ points: runtimePoints })).toBe(true)
  })
})
