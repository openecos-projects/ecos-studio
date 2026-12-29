import { describe, expect, it } from 'vitest'
import { buildStepIssues, countStepIssues } from './projectStepAnalysis'
import {
  evidenceFixture,
  metricRecordFixture,
  stepSnapshotFixture,
  workspaceSummaryFixture,
} from './projectStepAnalysis.fixture'

describe('buildStepIssues', () => {
  it('flattens every finding channel in a fixed reading order', () => {
    const workspace = workspaceSummaryFixture('ws_a', {
      Route: stepSnapshotFixture({
        summaryStatus: 'blocked',
        metrics: [metricRecordFixture({ metricName: 'route_drc_count', unit: 'count' })],
        blockingIssues: [
          {
            step: 'Route',
            metric: 'route_drc_count',
            displayName: 'Routing DRC violations',
            value: 12,
            reason: 'DRC violations remain after detail routing.',
            evidence: evidenceFixture({
              sourceFile: 'analysis/qor_summary.json',
              sourceSelector: 'gates[0]',
              expectedOperator: '<=',
              expectedValue: 0,
              diagnosis: 'Detail routing left 12 shorts on M3.',
            }),
          },
        ],
        hotspots: [
          {
            step: 'Route',
            kind: 'congestion',
            severity: 'warning',
            metric: 'route_overflow',
            displayName: 'Global route overflow',
            value: 3,
            sourceFile: 'analysis/qor_hotspots.json',
            description: 'Overflow concentrated in the top-right region.',
          },
        ],
      }),
    })

    const issues = buildStepIssues(workspace, 'Route')

    expect(countStepIssues(issues)).toEqual({ total: 2, blocking: 1 })
    expect(issues.map((issue) => issue.channel)).toEqual(['blocking', 'hotspot'])
    expect(issues[0]).toMatchObject({
      kind: 'Blocking issue',
      title: 'Routing DRC violations',
      actual: '12 count',
      expected: '0 count',
      condition: 'route_drc_count <= 0 count',
      location: 'analysis/qor_summary.json#gates[0]',
      diagnosis: 'Detail routing left 12 shorts on M3.',
      // qor_summary.json lists it as blocking but reports no severity for it.
      blocking: true,
      severity: null,
    })
    expect(issues[1]).toMatchObject({
      kind: 'Hotspot: congestion',
      title: 'Global route overflow',
      severity: 'warning',
      blocking: false,
    })
  })

  it('merges a hard gate failure into the blocking issue for the same metric', () => {
    const workspace = workspaceSummaryFixture('ws_a', {
      Route: stepSnapshotFixture({
        blockingIssues: [
          {
            step: 'Route',
            metric: 'route_drc_count',
            displayName: 'Routing DRC violations',
            value: 12,
            reason: 'DRC violations remain.',
            evidence: evidenceFixture(),
          },
        ],
        hardGateFailures: [
          {
            step: 'Route',
            id: 'route_drc_clean',
            kind: 'drc',
            metric: 'route_drc_count',
            threshold: 0,
            actual: 12,
            evidence: evidenceFixture({ diagnosis: 'Hard gate route_drc_clean failed.' }),
          },
        ],
      }),
    })

    const issues = buildStepIssues(workspace, 'Route')

    expect(issues).toHaveLength(1)
    expect(issues[0].kind).toBe('Blocking issue / failed hard gate')
    expect(issues[0].expected).toBe('0')
    expect(issues[0].diagnosis).toBe('Hard gate route_drc_clean failed.')
  })

  it('reports missing artifacts only when the flow step actually succeeded', () => {
    const succeeded = workspaceSummaryFixture('ws_a', {
      Route: stepSnapshotFixture({
        hotspotArtifactStatus: 'missing',
        hotspotRequired: true,
        summaryArtifactStatus: 'invalid',
      }),
    })
    const notRun = workspaceSummaryFixture('ws_b', {
      Route: stepSnapshotFixture({
        flowStatus: 'unstart',
        hotspotArtifactStatus: 'missing',
        hotspotRequired: true,
        summaryArtifactStatus: 'invalid',
      }),
    })

    const succeededIssues = buildStepIssues(succeeded, 'Route')
    expect(succeededIssues.map((issue) => issue.source)).toEqual([
      'analysis/qor_summary.json',
      'analysis/qor_hotspots.json',
    ])
    // Neither artifact status carries a severity, so none is invented for them.
    expect(succeededIssues.map((issue) => issue.severity)).toEqual([null, null])
    expect(succeededIssues.map((issue) => issue.blocking)).toEqual([false, false])

    expect(buildStepIssues(notRun, 'Route')).toHaveLength(0)
  })

  it('turns STA timing paths and corner coverage gaps into traceable issues', () => {
    const workspace = workspaceSummaryFixture('ws_a', {
      STA: stepSnapshotFixture({
        step: 'STA',
        timingIssues: [
          {
            issueId: 'setup_0',
            workspaceId: 'ws_a',
            workspaceName: 'ws_a',
            severity: 'critical',
            analysisType: 'setup',
            corner: 'ss_0p72v_125c',
            pathGroup: 'clk',
            checkType: 'max',
            slackNs: -0.42,
            launchClockNetworkDelayNs: 1.2,
            captureClockNetworkDelayNs: 1.35,
            clockNetworkDelayDeltaNs: 0.15,
          },
        ],
        timingCoverage: {
          workspaceId: 'ws_a',
          workspaceName: 'ws_a',
          missingCornerCount: 2,
          missingCorners: ['ff_0p88v_m40c', 'tt_0p8v_25c'],
          availableArtifactCount: 1,
        },
      }),
    })

    const issues = buildStepIssues(workspace, 'STA')

    expect(issues[0]).toMatchObject({
      severity: 'critical',
      title: 'SETUP max',
      actual: '-0.42 ns',
      location: 'analysis/sta_timing_issues.json#issue_id=setup_0',
    })
    expect(issues[0].diagnosis).toContain('clock-delay delta 0.15 ns')
    expect(issues[1]).toMatchObject({
      // The coverage gap is counted, not rated: no artifact assigns it a severity.
      severity: null,
      title: 'STA timing corners missing',
      actual: '2 count',
    })
    expect(issues[1].diagnosis).toContain('ff_0p88v_m40c')
  })

  it('leaves the threshold blank when the artifact reports none', () => {
    const workspace = workspaceSummaryFixture('ws_a', {
      STA: stepSnapshotFixture({
        step: 'STA',
        timingIssues: [
          {
            issueId: 'setup_0',
            workspaceId: 'ws_a',
            workspaceName: 'ws_a',
            severity: 'critical',
            analysisType: 'setup',
            corner: 'ss_0p72v_125c',
            pathGroup: 'clk',
            checkType: 'max',
            slackNs: -0.42,
            launchClockNetworkDelayNs: null,
            captureClockNetworkDelayNs: null,
            clockNetworkDelayDeltaNs: null,
          },
        ],
        timingCoverage: {
          workspaceId: 'ws_a',
          workspaceName: 'ws_a',
          missingCornerCount: 2,
          missingCorners: ['ff_0p88v_m40c'],
          availableArtifactCount: 1,
        },
      }),
    })

    // sta_timing_issues.json carries no threshold field, so slack >= 0 must not be assumed.
    for (const issue of buildStepIssues(workspace, 'STA')) {
      expect(issue.expected).toBeNull()
      expect(issue.condition).toBeNull()
    }
  })

  it('returns nothing when the step has no analysis snapshot', () => {
    expect(buildStepIssues(workspaceSummaryFixture('ws_a', {}), 'Route')).toEqual([])
    expect(buildStepIssues(null, 'Route')).toEqual([])
  })

  it('labels a hotspot without an upstream kind as a plain hotspot', () => {
    const workspace = workspaceSummaryFixture('ws_a', {
      Route: stepSnapshotFixture({
        hotspots: [
          {
            step: 'Route',
            kind: null,
            severity: null,
            metric: 'route_overflow',
            displayName: 'Global route overflow',
            value: 3,
            sourceFile: 'feature/route.map.json',
            description: null,
          },
        ],
      }),
    })

    const [issue] = buildStepIssues(workspace, 'Route')

    expect(issue.kind).toBe('Hotspot')
    expect(issue.severity).toBeNull()
    expect(issue.diagnosis).toBeNull()
  })

  it.each([false, true])(
    'renders checklist-backed failed report items (blocked=%s)',
    (blocked) => {
      const workspace = workspaceSummaryFixture('ws_a', {
        'Antenna Check': stepSnapshotFixture({
          step: 'Antenna Check',
          reportOnly: true,
          analysisRequirement: 'advisory',
          artifactStatus: 'missing',
          summaryArtifactStatus: 'missing',
          hotspotArtifactStatus: 'missing',
          summaryStatus: null,
          reportItems: [
            {
              id: 'antenna_ratio',
              title: 'Antenna ratio',
              state: 'failed',
              blocked,
              summary: 'One net exceeds the antenna ratio gate.',
              source: 'checklist.json',
            },
            {
              id: 'antenna_diode',
              title: 'Antenna diode insertion',
              state: 'pass',
              blocked: false,
              summary: 'Antenna diodes are present where required.',
              source: 'checklist.json',
            },
          ],
        }),
      })

      const issues = buildStepIssues(workspace, 'Antenna Check')

      expect(issues).toEqual([
        expect.objectContaining({
          channel: 'report',
          severity: blocked ? 'critical' : 'warning',
          blocking: blocked,
          kind: 'Step report',
          title: 'Antenna ratio',
          actual: blocked ? 'failed' : 'warning',
          source: 'checklist.json',
          diagnosis: 'One net exceeds the antenna ratio gate.',
        }),
      ])
      expect(countStepIssues(issues)).toEqual({ total: 1, blocking: blocked ? 1 : 0 })
    },
  )

  it('does not invent artifact issues for an unprobed overview step', () => {
    const workspace = workspaceSummaryFixture('ws_a', {
      Route: stepSnapshotFixture({
        artifactStatus: 'missing',
        summaryArtifactStatus: 'missing',
        hotspotArtifactStatus: 'missing',
        analysisSummaryLoaded: false,
        artifactStatusProbed: false,
        summaryStatus: null,
      }),
    })

    expect(buildStepIssues(workspace, 'Route')).toEqual([])
  })

  it('uses probed artifact availability while the step contents stay lazy', () => {
    const workspace = workspaceSummaryFixture('ws_a', {
      Route: stepSnapshotFixture({
        analysisSummaryLoaded: false,
        artifactStatusProbed: true,
      }),
    })

    expect(buildStepIssues(workspace, 'Route')).toEqual([])
  })

  it('reports probed missing artifacts even when the summary is not loaded', () => {
    const workspace = workspaceSummaryFixture('ws_a', {
      Route: stepSnapshotFixture({
        artifactStatus: 'missing',
        summaryArtifactStatus: 'missing',
        hotspotArtifactStatus: 'missing',
        hotspotRequired: true,
        analysisSummaryLoaded: false,
        artifactStatusProbed: true,
        summaryStatus: null,
      }),
    })

    expect(buildStepIssues(workspace, 'Route')).toHaveLength(3)
  })

  it('does not infer missing artifacts for a step with no QoR artifact contract', () => {
    const workspace = workspaceSummaryFixture('ws_a', {
      LEC: stepSnapshotFixture({
        step: 'LEC',
        artifactStatus: 'missing',
        summaryArtifactStatus: 'missing',
        hotspotArtifactStatus: 'missing',
        analysisSummaryLoaded: true,
        artifactStatusProbed: false,
        summaryStatus: null,
      }),
    })

    expect(buildStepIssues(workspace, 'LEC')).toEqual([])
  })
})
