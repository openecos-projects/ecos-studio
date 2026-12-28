import type { QualityAnalysisReport } from '../qualityAnalysis.ts'

/** Minimal not-run report for transport and component tests. Mutable by design. */
export function qualityReportFixture(
  workspaceId = 'ws_0001',
  workspaceRevision = 1,
): QualityAnalysisReport {
  const side = { wnsNs: null, wnsCorner: null, tnsNs: null, tnsCorner: null, nvp: null }
  const violations = (): QualityAnalysisReport['evidence']['physical']['drc'] => ({
    total: null,
    detail: 'unknown',
    dbuPerMicron: null,
    inspected: 0,
    truncated: false,
    groups: [],
    regions: [],
    samples: [],
  })
  const states: QualityAnalysisReport['states'] = {
    execution: 'not_started',
    gate: 'unknown',
    evidence: 'unknown',
    delivery: 'not_requested',
    eligibility: 'unknown',
  }
  return {
    schemaVersion: 1,
    workspaceId,
    workspaceRevision,
    analysisVersion: 'test-v1',
    states,
    scope: {
      startStep: null,
      endStep: null,
      requestedSteps: [],
      skippedSteps: [],
      completedSteps: [],
      blockedSteps: [],
      failedStep: null,
      failureKind: null,
      fullFlow: false,
      source: 'unknown',
    },
    findings: [],
    metrics: {},
    issues: [],
    timing: {
      status: 'not_run',
      coverage: { expected: null, loaded: 0, missing: [], invalid: [], truncated: false },
      setup: { ...side },
      hold: { ...side },
      drv: {
        transition: null,
        capacitance: null,
        fanout: null,
        worstTdrc: null,
        worstCorner: null,
      },
      constraints: { status: 'missing', targetFrequencyMHz: null, sdcSha256: null },
      corners: [],
      paths: [],
      pathPreview: {
        total: 0,
        returned: 0,
        uniqueEndpoints: 0,
        uniqueViolatingEndpoints: 0,
        truncated: false,
        sourceLimited: false,
        missingCorners: [],
        groups: [],
        groupsTruncated: false,
      },
      reviewActions: [],
    },
    evidence: {
      physical: {
        drc: violations(),
        lvs: violations(),
        connectivity: [],
        antenna: {
          total: null,
          gatePins: null,
          signalNets: null,
          missingPins: null,
          skippedSegments: null,
        },
        lec: { status: null, proven: null },
        routing: { committedIteration: null, iterations: [], truncated: false },
        clocks: [],
      },
      stages: [],
      units: {},
      power: {
        corner: null,
        activity: 'unknown',
        totalUw: null,
        dynamicUw: null,
        leakageUw: null,
        groups: [],
        corners: [],
        emir: {
          synthetic: null,
          exploratory: null,
          emViolations: null,
          irDropRatio: null,
          emCoveragePercent: null,
          supplyCoveragePercent: null,
        },
      },
    },
    parameters: {
      records: [],
      complete: false,
      reasons: [],
      preview: {
        valid: true,
        changes: [],
        errors: [],
        firstAffected: null,
        affected: [],
        invalidated: [],
        retained: [],
        cost: {
          elapsedSeconds: null,
          peakRssMiB: null,
          coveredSteps: [],
          missingSteps: [],
        },
      },
    },
    comparison: {
      ruleVersion: 'test-v1',
      dataDigest: '0'.repeat(64),
      policyDigest: '1'.repeat(64),
      baselineId: null,
      match: 'none',
      reasons: [],
      catalog: [],
      objectives: [],
      constraints: [],
      deltas: [],
      parameterChanges: [],
      parameterChangeCount: 0,
      points: [
        {
          workspaceId,
          match: 'current',
          reasons: [],
          metrics: {},
          margins: [],
          status: 'excluded',
          pareto: false,
          parameterChanges: null,
        },
      ],
      experiments: [],
      nextAction: 'collect_measurements',
    },
    history: {
      index: { status: 'absent', bytes: 0, matched: 0, stored: 0 },
      total: 1,
      sampled: 1,
      truncated: false,
      skipped: 0,
      steps: [],
      workspaces: [
        {
          workspaceId,
          workspaceRevision,
          match: 'current',
          states: { ...states },
          elapsedSeconds: null,
          peakRssMiB: null,
          sourceWorkspaceId: null,
        },
      ],
    },
  }
}

/** Authorized, single-change example. Keep the original fixture as a v1 legacy report. */
export function qualityTuningFixture(
  workspaceId = 'ws_current',
  workspaceRevision = 1,
  trialWorkspaceId = 'ws_trial',
  // The renderer also exercises the historical report and its original key.
  tool: 'sizer' | 'placeopt' = 'sizer',
) {
  const report = qualityReportFixture(workspaceId, workspaceRevision)
  const key = tool === 'placeopt' ? 'cts.skew_bound' : 'timing_opt.hold_margin'
  const objective = 'sta_setup_wns'
  const from = 0.1
  const to = 0.05
  report.states = {
    execution: 'completed',
    gate: 'passed',
    evidence: 'complete',
    delivery: 'not_requested',
    eligibility: 'review',
  }
  report.metrics = { [objective]: 0.01 }
  report.history.total = report.history.sampled = 2
  report.history.workspaces[0].states = { ...report.states }
  report.history.workspaces.push({
    ...report.history.workspaces[0],
    workspaceId: trialWorkspaceId,
    sourceWorkspaceId: workspaceId,
    match: 'verified',
  })
  report.parameters.complete = true
  report.parameters.records.push({
    key,
    step: null,
    type: 'float',
    unit: 'ns',
    firstAffected: tool === 'placeopt' ? 'cts' : 'timing_opt',
    outputOnly: false,
    source: 'workspace',
    status: 'resolved',
    current: from,
    resolved: from,
    config: from,
    range: [0, null],
  })
  report.comparison.objectives = [objective]
  report.comparison.catalog.push({ metric: objective, unit: 'ns', direction: 'maximize' })
  report.comparison.points[0] = {
    ...report.comparison.points[0],
    status: 'screen',
    parameterChanges: 0,
    metrics: { ...report.metrics },
  }
  report.comparison.points.push({
    ...report.comparison.points[0],
    workspaceId: trialWorkspaceId,
    match: 'verified',
    parameterChanges: 1,
    pareto: true,
    metrics: { [objective]: 0.02 },
  })
  report.comparison.experiments.push({
    workspaceId: trialWorkspaceId,
    key,
    from,
    to,
    type: 'verify',
    improved: [objective],
    regressed: [],
    repeats: 1,
    conflicts: 0,
    checks: ['isolate_parameter', 'remeasure_objectives'],
  })
  report.comparison.nextAction = 'verify_one_change'
  const tuning: NonNullable<QualityAnalysisReport['tuning']> = {
    ruleVersion: 'ecc.tuning/1',
    decisionDigest: '2'.repeat(64),
    action: 'verify_project',
    reasons: ['project_verified'],
    selection: { source: 'project', key, from, to, workspaceId: trialWorkspaceId },
    references: [
      {
        source: 'project',
        key,
        value: to,
        workspaceId: trialWorkspaceId,
        disposition: 'supports',
        reason: 'project_verified',
        origin: null,
        samples: 1,
      },
    ],
    omitted: 0,
  }
  return { ...report, tuning }
}
