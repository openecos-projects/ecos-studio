import { describe, expect, it } from 'vitest'
import { projectFixture, workspaceFixture } from './projectDashboard.fixture'
import {
  stepSnapshotFixture,
  workspaceSummaryFixture,
} from '@/components/projectStepAnalysis.fixture'
import {
  buildDashboardWorkspaceRows,
  dashboardToneClass,
  sortDashboardWorkspaceRows,
} from './projectDashboard'

describe('buildDashboardWorkspaceRows', () => {
  it('builds one row per workspace carrying progress, score, and signoff', () => {
    const project = projectFixture()
    const rows = buildDashboardWorkspaceRows(project, project.metricsRows, 'ws_b')

    expect(rows.map((row) => row.workspaceId)).toEqual(['ws_a', 'ws_b', 'ws_c'])
    expect(rows[0]).toMatchObject({
      stepsLabel: '2/4',
      stepsPercent: 50,
      score: '58.4',
      isBaseline: true,
      isRecommended: false,
      signoffLabel: 'Ready',
    })
    expect(rows[1]).toMatchObject({
      score: '74.2',
      isBaseline: false,
      isRecommended: true,
      statusLabel: 'Running',
      statusTone: 'warn',
    })
    expect(dashboardToneClass(rows[1].statusTone)).toBe('tone-warn')
    expect(rows[2]).toMatchObject({ score: 'NR', signoffLabel: 'Incomplete' })
    expect(rows.every((row) => row.analysisState === 'unavailable')).toBe(true)
  })

  it('rounds the displayed score without changing its sort value', () => {
    const project = projectFixture()
    project.qorTrendSummary.workspaces[0].overallScore = 74.25

    const [row] = buildDashboardWorkspaceRows(project, project.metricsRows, 'ws_a')

    expect(row.score).toBe('74.3')
    expect(row.sortValues.score).toBe(74.25)
  })

  it('uses clean only when every completed step has a complete analysis report', () => {
    const project = projectFixture({
      workspaces: [
        workspaceFixture('ws_a', {
          steps: [
            {
              step: 'Route',
              status: 'success',
              label: 'Route',
              canCreateWorkspace: false,
            },
          ],
        }),
      ],
      workspaceSummaries: [
        workspaceSummaryFixture('ws_a', {
          Route: stepSnapshotFixture({ step: 'Route' }),
        }),
      ],
      stepCompareSummaries: [
        {
          step: 'Route',
        },
      ],
    })

    const [row] = buildDashboardWorkspaceRows(project, project.metricsRows, 'ws_a')

    expect(row).toMatchObject({
      analysisState: 'clean',
      analysisLabel: 'clean',
      analysisTone: 'good',
    })
  })

  it('gives every row a cell for each metric column, padding absent values', () => {
    const project = projectFixture()
    const rows = buildDashboardWorkspaceRows(project, project.metricsRows, 'ws_b')

    expect(rows[0].cells.map((cell) => cell.metric.id)).toEqual([
      'die_area',
      'core_util',
      'frequency',
      'wns',
      'drc',
      'lvs',
    ])
    expect(rows[0].cells[2].point.label).toBe('100 MHz')
    // ws_c has no metric points at all, so every cell falls back to pending.
    expect(rows[2].cells.every((cell) => cell.point.state === 'pending')).toBe(true)
  })

  it('excludes skipped optional steps like LEC from progress so completed 17-step PlaceOpt runs show 100%', () => {
    const placeoptSteps = [
      'Synth',
      'LEC',
      'Floor',
      'Place',
      'CTS',
      'Route',
      'Filler',
      'LVS',
      'DRC',
      'Antenna Check',
      'Post-route LEC',
      'RCX',
      'STA',
      'Power Analysis',
      'EMIR',
      'Harden',
    ] as const
    const project = projectFixture({
      workspaces: [
        workspaceFixture('ws_placeopt', {
          steps: placeoptSteps.map((step) => ({
            step,
            status: step === 'LEC' ? 'skipped' : 'success',
            label: step,
            canCreateWorkspace: false,
          })),
        }),
      ],
    })

    const [row] = buildDashboardWorkspaceRows(project, project.metricsRows, 'ws_placeopt')

    expect(row).toMatchObject({
      stepsDone: 15,
      stepsTotal: 15,
      stepsLabel: '15/15',
      stepsPercent: 100,
    })
    expect(row.sortValues.progress).toBe(1)
  })
})

describe('sortDashboardWorkspaceRows', () => {
  const project = projectFixture()
  const rows = buildDashboardWorkspaceRows(project, project.metricsRows, 'ws_b')

  it('returns the original order when no sort is active', () => {
    expect(sortDashboardWorkspaceRows(rows, null).map((row) => row.workspaceId)).toEqual([
      'ws_a',
      'ws_b',
      'ws_c',
    ])
  })

  it('sorts by workspace id in both directions', () => {
    expect(
      sortDashboardWorkspaceRows(rows, { key: 'workspace', direction: 'desc' }).map(
        (row) => row.workspaceId,
      ),
    ).toEqual(['ws_c', 'ws_b', 'ws_a'])
  })

  it('sorts by the non-metric columns and pushes missing values last', () => {
    expect(
      sortDashboardWorkspaceRows(rows, { key: 'score', direction: 'desc' }).map(
        (row) => row.workspaceId,
      ),
    ).toEqual(['ws_b', 'ws_a', 'ws_c'])
  })

  it('sorts by a metric column using its numeric value', () => {
    expect(
      sortDashboardWorkspaceRows(rows, { key: 'frequency', direction: 'desc' }).map(
        (row) => row.workspaceId,
      ),
    ).toEqual(['ws_b', 'ws_a', 'ws_c'])
  })
})
