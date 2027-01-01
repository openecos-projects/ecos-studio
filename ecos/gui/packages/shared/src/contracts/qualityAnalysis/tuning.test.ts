import { describe, expect, it } from 'vitest'
import {
  parseQualityAnalysisCli,
  parseQualityAnalysisReport,
  qualityAnalysisArgs,
  QualityAnalysisError,
  validateQualitySelection,
  type QualityAnalysisReport,
  type QualityAnalysisRequest,
} from '../qualityAnalysis.ts'
import { qualityTuningFixture } from './fixture.testData.ts'

type Report = ReturnType<typeof qualityTuningFixture>

function accepted(report: QualityAnalysisReport) {
  expect(parseQualityAnalysisCli([{ report: 'quality', quality: report }])).toEqual({
    ok: true,
    report,
  })
}

function invalid(report: unknown) {
  expect(() => parseQualityAnalysisReport(report)).toThrow(QualityAnalysisError)
}

function mutate(change: (report: Report) => void) {
  const report = qualityTuningFixture()
  change(report)
  invalid(report)
}

function benchmark() {
  const report = qualityTuningFixture()
  report.tuning.action = 'inspect_benchmark'
  report.tuning.selection = {
    ...report.tuning.selection!,
    source: 'benchmark',
    workspaceId: null,
  }
  report.tuning.reasons = ['benchmark_matched']
  report.tuning.references = [
    {
      ...report.tuning.references[0],
      source: 'benchmark',
      origin: 'calibration-branch.1+build@a',
      workspaceId: null,
      disposition: 'reference',
      reason: 'benchmark_matched',
      samples: 3,
    },
  ]
  report.comparison.experiments = []
  return report
}

describe('project tuning wire contract', () => {
  it('preserves a PlaceOpt CTS recommendation alongside historical reports', () => {
    const report = qualityTuningFixture('ws_current', 1, 'ws_trial', 'placeopt')
    accepted(report)
    expect(report.tuning.selection?.key).toBe('cts.skew_bound')
    expect(report.parameters.records[0].firstAffected).toBe('cts')
  })

  it('preserves older v1 observations without manufacturing an approved trial', () => {
    const legacy: QualityAnalysisReport = qualityTuningFixture()
    delete legacy.tuning
    legacy.comparison.experiments.push({ ...legacy.comparison.experiments[0] })
    accepted(legacy)
    expect(parseQualityAnalysisReport(legacy)).not.toHaveProperty('tuning')
    expect(() =>
      parseQualityAnalysisCli([{ report: 'tuning', quality: legacy }]),
    ).toThrow(QualityAnalysisError)
  })

  it('keeps the quality envelope, projects unknown fields away and allows safe new reasons', () => {
    const report = qualityTuningFixture()
    report.tuning.reasons.push('new_evidence_format_2')
    accepted(report)
    const selection = { ...report.tuning.selection, command: 'forbidden' }
    const references = report.tuning.references.map((row) => ({
      ...row,
      rawLog: 'forbidden',
    }))
    const tuning = { ...report.tuning, selection, references, path: '/private/secret' }
    expect(parseQualityAnalysisReport({ ...report, tuning })).toEqual(report)
  })

  it('bounds the evidence, scalar values and machine codes', () => {
    expect.hasAssertions()
    const report = qualityTuningFixture()
    const tuning = report.tuning
    for (const change of [
      null,
      {},
      { ...tuning, ruleVersion: 'ecc.tuning/2' },
      { ...tuning, action: 'apply' },
      { ...tuning, decisionDigest: 'A'.repeat(64) },
      { ...tuning, decisionDigest: 'b'.repeat(63) },
      { ...tuning, omitted: -1 },
      { ...tuning, reasons: ['../log'] },
      { ...tuning, reasons: ['run --override'] },
      { ...tuning, reasons: Array(25).fill('ok') },
      { ...tuning, references: Array(49).fill(tuning.references[0]) },
    ])
      invalid({ ...report, tuning: change })
    for (const change of [
      { key: 'missing' },
      { key: 'k..y' },
      { key: '--flag' },
      { value: false, source: 'process' },
      { value: ['/local'] },
      { value: Infinity },
      { value: 'private/path' },
      { value: '$(run)' },
      { value: 'net[0]' },
      { value: 'foo;bar' },
      { value: 'run task' },
      { samples: 0 },
      { samples: -1 },
      { samples: 1.5 },
      { samples: Number.MAX_SAFE_INTEGER + 1 },
      { origin: 'secret' },
      { disposition: 'apply' },
      { reason: 'arbitrary text' },
      { workspaceId: '../current' },
      { workspaceId: null },
    ]) {
      const references = [{ ...tuning.references[0], ...change }]
      invalid({ ...report, tuning: { ...tuning, references } })
    }
  })

  it('only accepts witnessed safe string choices and distinguishes booleans from numbers', () => {
    expect.hasAssertions()
    function change(from: string | boolean, to: string | boolean) {
      const report = qualityTuningFixture()
      const record = report.parameters.records[0]
      delete record.range
      Object.assign(record, {
        current: from,
        resolved: from,
        config: from,
        type: typeof from === 'boolean' ? 'bool' : 'str',
      })
      Object.assign(report.tuning.selection!, { from, to })
      Object.assign(report.comparison.experiments[0], { from, to })
      report.tuning.references[0].value = to
      return report
    }
    const strings = change('AREA 1', 'AREA 2')
    invalid(strings)
    strings.parameters.records[0].choices = ['AREA 1', 'AREA 2']
    accepted(strings)
    const flag = change(false, true)
    accepted(flag)
    flag.comparison.experiments[0].from = 0
    invalid(flag)
    flag.tuning.selection!.from = 0
    invalid(flag)
  })

  it('accepts a replay only when the one approved project observation matches', () => {
    expect.hasAssertions()
    const report = qualityTuningFixture()
    report.comparison.experiments[0].type = 'replay'
    report.tuning.action = 'replay_project'
    report.tuning.reasons = ['project_observation']
    report.history.workspaces[1].match = 'observational'
    Object.assign(report.comparison.points[1], {
      match: 'observational',
      status: 'observation',
    })
    accepted(report)
    report.tuning.action = 'verify_project'
    invalid(report)
    report.comparison.experiments[0].type = 'verify'
    invalid(report)
  })

  it('rejects extra proposals, partial selections and contradictory workspace evidence', () => {
    expect.hasAssertions()
    for (const change of [
      { key: 'another' },
      { from: 1 },
      { to: 2 },
      { type: 'replay' },
      { workspaceId: 'other' },
      { repeats: 0 },
      { conflicts: 1 },
      { checks: ['read raw logs'] },
    ])
      mutate((report) => {
        Object.assign(report.comparison.experiments[0], change)
      })
    mutate((report) => {
      report.comparison.experiments = []
    })
    mutate((report) => {
      report.comparison.experiments.push({ ...report.comparison.experiments[0] })
    })
    mutate((report) => {
      report.tuning.selection = null
    })
    mutate((report) => {
      report.tuning.action = 'run_control'
    })
    mutate((report) => {
      report.comparison.points[1].parameterChanges = 2
    })
    mutate((report) => {
      report.comparison.points[1].metrics = {}
    })
    mutate((report) => {
      report.comparison.points[1].status = 'excluded'
    })
    mutate((report) => {
      report.history.workspaces[1].states.delivery = 'blocked'
    })
    mutate((report) => {
      report.states.gate = 'blocked'
    })
    mutate((report) => {
      report.states.execution = 'failed'
    })
    mutate((report) => {
      report.states.evidence = 'conflict'
    })
    mutate((report) => {
      report.parameters.complete = false
    })
    mutate((report) => {
      report.parameters.records[0].outputOnly = true
    })
    mutate((report) => {
      report.parameters.records[0].config = 0.2
    })
    mutate((report) => {
      report.parameters.records[0].firstAffected = null
    })
    mutate((report) => {
      report.parameters.records.push({
        ...report.parameters.records[0],
        key: 'other',
        status: 'conflict',
      })
    })
    mutate((report) => {
      report.parameters.records[0].status = 'drift'
    })
    mutate((report) => {
      report.parameters.records[0].range = [0.09, null]
    })
    mutate((report) => {
      report.parameters.records.push({ ...report.parameters.records[0] })
    })
  })

  it('allows a selected trial to close an unmet bound but never to bypass it', () => {
    expect.hasAssertions()
    const report = qualityTuningFixture()
    const [active, trial] = report.comparison.points
    report.states.eligibility = 'excluded'
    active.status = 'excluded'
    active.margins = [-0.01]
    trial.margins = [0]
    report.comparison.constraints.push({
      metric: 'sta_setup_wns',
      operator: '>=',
      value: 0.02,
      unit: 'ns',
    })
    accepted(report)
    trial.margins = [-0.0001]
    invalid(report)
    trial.margins = [null]
    invalid(report)
  })

  it('requires a versioned sampled benchmark witness and no approved project trial', () => {
    expect.hasAssertions()
    accepted(benchmark())
    for (const change of [
      { samples: null },
      { value: 0.3 },
      { origin: null },
      { origin: '/private/path' },
      { origin: 'file:///host' },
      { origin: 'release..1' },
      { origin: 'untrusted log' },
      { source: 'default' },
      { disposition: 'deferred' },
      { workspaceId: 'ws_trial' },
    ]) {
      const report = benchmark()
      Object.assign(report.tuning.references[0], change)
      invalid(report)
    }
    const multi = benchmark()
    multi.comparison.objectives.push('sta_hold_wns')
    for (const row of multi.comparison.points) row.metrics.sta_hold_wns = 0.1
    invalid(multi)
    const report = benchmark()
    report.comparison.experiments = qualityTuningFixture().comparison.experiments
    invalid(report)
  })

  it('retains deferred and conflicting evidence without any trial', () => {
    expect.hasAssertions()
    const report = qualityTuningFixture()
    report.comparison.experiments = []
    report.tuning.action = 'review_evidence'
    report.tuning.selection = null
    report.states.evidence = 'conflict'
    const ref = report.tuning.references[0]
    report.tuning.references.push(
      {
        ...ref,
        source: 'qor',
        reason: 'qor_stale',
        origin: 'timing',
        disposition: 'deferred',
        workspaceId: null,
      },
      {
        ...ref,
        source: 'default',
        reason: 'project_preferred',
        disposition: 'conflict',
        workspaceId: null,
      },
    )
    accepted(report)
    report.tuning.references[0].workspaceId = 'not_sampled'
    invalid(report)
  })

  it('binds all previewed keys including unchanged values, independent of order', () => {
    const report = qualityTuningFixture()
    const [record] = report.parameters.records
    const other = 'placement:place.num_threads'
    report.parameters.records.push({ ...record, key: other, current: 6, resolved: 6 })
    const preview = report.parameters.preview
    preview.changes.push(
      {
        key: record.key,
        changed: true,
        after: 0.05,
        firstAffected: record.firstAffected,
      },
      { key: other, changed: false, before: 6, after: 6, firstAffected: 'placement' },
    )
    accepted(report)
    const check = (overrides: string[]) =>
      validateQualitySelection(
        report,
        report.workspaceId,
        { objectives: report.comparison.objectives, overrides },
        new Set(report.history.workspaces.map((row) => row.workspaceId)),
      )
    const same = other + '=6'
    const edit = record.key + '=0.05'
    expect(check([same, edit])).toBeNull()
    expect(check([same])).toBe('invalid')
    expect(check([same, 'unrequested=1'])).toBe('invalid')
    preview.valid = false
    preview.errors.push({ key: other, code: 'invalid_parameter' })
    invalid(report)
    preview.changes = []
    accepted(report)
    expect(check([edit])).toBe('invalid')
    expect(check([same, edit])).toBeNull()
  })

  it('binds to the query, current revision, sampled choices and authorized references', () => {
    const report = qualityTuningFixture()
    const query: QualityAnalysisRequest = {
      objectives: [...report.comparison.objectives],
      expectedRevision: 1,
    }
    const ids = new Set(report.history.workspaces.map((row) => row.workspaceId))
    const read = (request = query) =>
      validateQualitySelection(report, report.workspaceId, request, ids)
    expect(read()).toBeNull()
    expect(read({ ...query, expectedRevision: 2 })).toBe('stale')
    expect(read({ objectives: ['other'] })).toBe('invalid')
    expect(
      read({
        ...query,
        constraints: [{ metric: 'test', operator: '>=', value: 1, unit: '' }],
      }),
    ).toBe('invalid')
    ids.delete(report.tuning.selection!.workspaceId!)
    expect(read()).toBe('invalid')
    ids.add(report.tuning.selection!.workspaceId!)
    report.tuning.references[0].workspaceId = report.workspaceId
    expect(read()).toBe('invalid')
    report.tuning.references[0].workspaceId = 'unregistered'
    expect(read()).toBe('invalid')
  })
})

describe('parameter support evidence', () => {
  const support = {
    schemaVersion: 1,
    catalogued: true,
    native: 'unsupported',
    basis: 'source',
    sourceVersion: 'a'.repeat(40),
    consumption: 'unknown',
    improved: null,
    recommendable: false,
  } as const

  it('keeps a catalogued unsupported parameter visible with its invalidation step', () => {
    const report = qualityTuningFixture()
    const key = 'route.RT.-enable_timing'
    report.comparison.experiments = []
    report.tuning.action = 'inspect_reference'
    report.tuning.selection = null
    report.tuning.references = []
    report.parameters.records = [
      {
        key,
        type: 'str',
        unit: '',
        step: null,
        firstAffected: 'routing',
        outputOnly: false,
        source: 'workspace',
        status: 'resolved',
        current: '0',
        resolved: '0',
        config: '0',
        choices: ['0', '1'],
        support,
      },
    ]
    const override = key + '=1'
    expect(qualityAnalysisArgs({ overrides: [override] })).toEqual(['--set', override])
    report.parameters.preview.valid = false
    report.parameters.preview.errors.push({ key, code: 'unsupported_native_parameter' })
    accepted(report)
    expect(
      parseQualityAnalysisReport(report).parameters.records[0].support?.improved,
    ).toBeNull()
    report.parameters.preview.valid = true
    invalid(report)
    report.parameters.preview.errors = []
    report.parameters.preview.changes.push({
      key,
      before: '0',
      after: '1',
      changed: true,
      firstAffected: 'routing',
    })
    invalid(report)
  })

  it('rejects disabled controls even when offered only as unselected evidence', () => {
    expect.hasAssertions()
    for (const report of [qualityTuningFixture(), benchmark()]) {
      report.parameters.records[0].support = support
      report.comparison.experiments = []
      report.tuning.selection = null
      report.tuning.action = 'inspect_reference'
      report.tuning.references[0].disposition = 'reference'
      invalid(report)
      report.tuning.references = []
      accepted(report)
    }
  })

  it('does not infer measured effects or source support from configuration alone', () => {
    const report = qualityTuningFixture()
    const record = report.parameters.records[0]
    record.support = {
      ...support,
      native: 'unknown',
      basis: 'unknown',
      sourceVersion: null,
      recommendable: true,
    }
    expect(parseQualityAnalysisReport(report).parameters.records[0].support?.native).toBe(
      'unknown',
    )
    record.support = {
      ...support,
      native: 'supported',
      consumption: 'observed',
      improved: false,
      recommendable: true,
    }
    expect(
      parseQualityAnalysisReport(report).parameters.records[0].support?.improved,
    ).toBe(false)
    record.outputOnly = true
    invalid(report)
  })

  it('rejects contradictory support, version, consumption and recommendation claims', () => {
    expect.hasAssertions()
    for (const change of [
      { schemaVersion: 2 },
      { catalogued: false },
      { native: 'unknown' },
      { basis: 'unknown' },
      { sourceVersion: null },
      { sourceVersion: 'B'.repeat(40) },
      { sourceVersion: 'a'.repeat(39) },
      { native: 'supported', consumption: 'not_consumed', recommendable: true },
      { improved: false },
      { improved: true },
      { recommendable: true },
    ]) {
      const report = qualityTuningFixture()
      report.comparison.experiments = []
      report.tuning.action = 'review_evidence'
      report.tuning.selection = null
      report.tuning.references = []
      Object.assign(report.parameters.records[0], { support: { ...support, ...change } })
      invalid(report)
    }
  })

  it('prevents disabled controls from becoming selected trials, independent of source', () => {
    expect.hasAssertions()
    const report = qualityTuningFixture()
    report.parameters.records[0].support = support
    invalid(report)
    const legacy: QualityAnalysisReport = report
    delete legacy.tuning
    invalid(legacy)
    const reference = benchmark()
    reference.parameters.records[0].support = {
      ...support,
      native: 'supported',
      consumption: 'not_consumed',
    }
    invalid(reference)
  })
})
