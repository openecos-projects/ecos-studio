import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  QUALITY_ANALYSIS_LIMITS as limits,
  QualityAnalysisError,
  parseQualityAnalysisCli,
  parseQualityAnalysisReport,
  parseQualityAnalysisRequest,
  parseQualityAnalysisResult,
  parseQualityWorkspaceId,
  qualityAnalysisArgs,
  validateQualitySelection,
  type QualityAnalysisRequest,
} from './qualityAnalysis.ts'
import { qualityReportFixture } from './qualityAnalysis/fixture.testData.ts'

describe('quality analysis request controls', () => {
  it('keeps project and workspace selection outside the client-supplied argv', () => {
    const constraint = {
      metric: 'sta_hold_wns',
      operator: '>=',
      value: -0.001,
      unit: 'ns',
    } as const
    const request: QualityAnalysisRequest = {
      compare: 'ws.main-1',
      overrides: ['route.length@late=0', 'clock.mode=DELAY 0'],
      objectives: ['die_area', 'sta_setup_wns'],
      constraints: [constraint],
      historyLimit: limits.historyLimit,
      expectedRevision: 0,
    }
    expect(parseQualityAnalysisRequest(request)).toEqual(request)
    expect(qualityAnalysisArgs(request)).toEqual([
      '--compare',
      'ws.main-1',
      '--set',
      'route.length@late=0',
      '--set',
      'clock.mode=DELAY 0',
      '--objective',
      'die_area',
      '--objective',
      'sta_setup_wns',
      '--constraint',
      JSON.stringify(constraint),
      '--expected-revision',
      '0',
      '--history-limit',
      String(limits.historyLimit),
    ])
    expect(qualityAnalysisArgs({})).toEqual([])
    const interval = [constraint, { ...constraint, operator: '<=' as const, value: 1 }]
    expect(parseQualityAnalysisRequest({ constraints: interval }).constraints).toEqual(
      interval,
    )
  })

  it('applies the same workspace ID grammar to active and sibling identities', () => {
    for (const invalid of [
      '',
      '.',
      '../sibling',
      'ws..other',
      'ws/other',
      'ws\\other',
      '-flag',
      'foo:bar',
      'x'.repeat(limits.workspaceIdLength + 1),
      1,
      null,
    ]) {
      expect(() => parseQualityWorkspaceId(invalid)).toThrow(QualityAnalysisError)
      expect(() => parseQualityAnalysisRequest({ compare: invalid })).toThrow(
        QualityAnalysisError,
      )
    }
  })

  it('rejects paths, control characters, duplicate keys and byte-limit violations', () => {
    for (const overrides of [
      ['--run=true'],
      ['a'],
      ['=a'],
      ['a= '],
      ['p=\ud800'],
      ['p=\u202espoof'],
      ['x'.repeat(limits.parameterKeyLength + 1) + '=0'],
      ['a../b=1'],
      ['a..b=1'],
      ['a=1\n--run'],
      ['p=/tmp/secret'],
      ['p=C:\\secret'],
      ['p=../bad'],
      ['p="../bad"'],
      ['p=/'],
      ['p=~/.secret'],
      ['p=\u0000'],
      ['x=1', 'x=2'],
      ['p=' + '测'.repeat(100)],
      Array.from({ length: limits.overrides + 1 }, (_, index) => 'k' + index + '=0'),
    ]) {
      expect(() => qualityAnalysisArgs({ overrides })).toThrow(QualityAnalysisError)
    }
    const override = 'x=' + 'a'.repeat(limits.overrideBytes - 2)
    expect(qualityAnalysisArgs({ overrides: [override] })).toEqual(['--set', override])
  })

  it('bounds the complete request and accepts only finite metric constraints', () => {
    const good = { metric: 'area', operator: '<=', value: 3, unit: 'um^2' }
    for (const invalid of [
      null,
      [],
      true,
      new Date(),
      { project: 'project' },
      { workspaceId: 'other' },
      { refreshIndex: true },
      { expectedRevision: Number.MAX_SAFE_INTEGER + 1 },
      { expectedRevision: -1 },
      { historyLimit: 0 },
      { historyLimit: '1' },
      { historyLimit: limits.historyLimit + 1 },
      { historyLimit: 1.5 },
      { objectives: ['timing', 'timing'] },
      { objectives: ['a.b'] },
      { objectives: ['x'.repeat(limits.metricLength + 1)] },
      { objectives: ['a', 'b', 'c', 'd'] },
      { overrides: Array.from({ length: 2 }) },
      { constraints: [good, { ...good, value: 4 }] },
      { constraints: Array(limits.constraints + 1).fill(good) },
      ...[
        { value: NaN },
        { value: Infinity },
        { value: '3' },
        { unit: '\t' },
        { operator: '!=' },
        { metric: '-a' },
        { unit: 'x'.repeat(limits.unitLength + 1) },
        { path: '/tmp' },
      ].map((bad) => ({ constraints: [{ ...good, ...bad }] })),
    ]) {
      expect(() => parseQualityAnalysisRequest(invalid)).toThrow(QualityAnalysisError)
    }
  })

  it('keeps validation diagnostics free of submitted values and unknown keys', () => {
    expect.assertions(2)
    try {
      parseQualityAnalysisRequest({ overrides: ['p=/private/path'] })
    } catch (error) {
      expect(error).toMatchObject({ name: 'QualityAnalysisError', field: 'overrides' })
      expect(String(error)).not.toContain('/private/path')
    }
  })
})

describe('quality analysis projections', () => {
  it('preserves optional supply and ground ratios in EMIR evidence', () => {
    const report = qualityReportFixture()
    report.evidence.power.emir.vddWorstDropRatio = 0
    report.evidence.power.emir.vssWorstBounceRatio = 0.04
    expect(parseQualityAnalysisReport(report).evidence.power.emir).toEqual(
      report.evidence.power.emir,
    )
  })

  it('preserves measured zeros, unknowns and unrounded negative slack', () => {
    const report = qualityReportFixture()
    report.timing.status = 'partial'
    report.timing.setup = {
      wnsNs: -0.007927509456422,
      wnsCorner: 'MAX_125/Cworst',
      tnsNs: -0,
      tnsCorner: 'MAX_125/Cworst',
      nvp: 1,
    }
    report.metrics.sta_setup_wns = report.timing.setup.wnsNs!
    report.evidence.physical.lvs = {
      total: 5757,
      inspected: 100,
      detail: 'preview',
      dbuPerMicron: 1000,
      placement: { mapped: 100, overflow: 25, cells: 20, overflowCells: 3 },
      truncated: true,
      groups: [{ rule: 'short', layer: 'MET2', count: 100, relatedCount: null }],
      regions: [],
      samples: [
        {
          rule: 'short',
          layer: 'MET2',
          bbox: [-1, 0, 42, 76],
          nets: ['chip/core[2]', 'clk'],
          relatedCount: 0,
          placementOverflow: 0.75,
        },
      ],
    }
    const result = parseQualityAnalysisCli([{ report: 'quality', quality: report }])
    expect(result).toEqual({ ok: true, report })
    expect(parseQualityAnalysisResult(result)).toEqual(result)
  })

  it('preserves single observations, optional source fields and preview costs', () => {
    const report = qualityReportFixture()
    report.parameters.records.push({
      key: 'example',
      step: null,
      type: 'list[str]',
      unit: 'pF/um',
      outputOnly: false,
      source: 'workspace',
      status: 'overridden',
      firstAffected: 'route',
      current: ['a', 'b'],
      resolved: null,
      range: [0, null],
    })
    report.history.steps.push({
      step: 'route',
      tool: 'eda',
      currentSeconds: 12,
      currentPeakRssMiB: null,
      elapsedSeconds: { count: 1, min: 12, median: 12, max: 12, p90: 12 },
      peakRssMiB: null,
      failed: 1,
      excluded: 0,
      reference: 'same_settings',
      sourceIds: [report.workspaceId],
      conditions: [],
    })
    report.parameters.preview.cost = {
      elapsedSeconds: 12,
      peakRssMiB: null,
      coveredSteps: ['route'],
      missingSteps: ['sta'],
      estimates: [
        {
          step: 'route',
          matched: true,
          elapsedSeconds: 12,
          peakRssMiB: null,
          sourceIds: [report.workspaceId],
        },
        {
          step: 'sta',
          matched: false,
          elapsedSeconds: null,
          peakRssMiB: null,
          sourceIds: [],
        },
      ],
    }
    const parsed = parseQualityAnalysisReport(report)
    expect(parsed).toEqual(report)
    expect(parsed.parameters.records[0]).not.toHaveProperty('creation')
    delete report.history.index
    expect(parseQualityAnalysisReport(report).history).not.toHaveProperty('index')
  })

  it('projects future fields away and does not retain references into CLI input', () => {
    const report = qualityReportFixture()
    const raw = {
      ...report,
      stdout: '/private/path',
      scope: { ...report.scope, project: '/private/path' },
      timing: { ...report.timing, privateLog: 'untrusted' },
    }
    const parsed = parseQualityAnalysisReport(raw)
    expect(parsed).toEqual(report)
    raw.scope.requestedSteps.push('harden')
    expect(parsed.scope.requestedSteps).toEqual([])
  })

  it('rejects invalid versions, status enums, matrices, counts and paths', () => {
    const report = qualityReportFixture()
    const { timing, evidence, history, comparison } = report
    const sample = {
      rule: 'short',
      layer: null,
      bbox: [1, 2, 3],
      nets: [],
      relatedCount: null,
    }
    const drc = { ...evidence.physical.drc, samples: [sample] }
    for (const bad of [
      { schemaVersion: 2 },
      { analysisVersion: ' ' },
      {
        comparison: {
          ...comparison,
          points: [{ ...comparison.points[0], margins: [1] }],
        },
      },
      {
        timing: {
          ...timing,
          constraints: { ...timing.constraints, sdcSha256: 'invalid' },
        },
      },
      { workspaceRevision: 1.5 },
      { workspaceId: 'x\\secret' },
      { states: { ...report.states, delivery: 'approved' } },
      { findings: [{ severity: 'warning' }] },
      { issues: [{ code: 'missing', step: 'sta', source: '/tmp/secret' }] },
      { metrics: { constructor: 1 } },
      { metrics: { negative: -Infinity } },
      { timing: { ...timing, pathPreview: { ...timing.pathPreview, returned: 1 } } },
      { timing: { ...timing, setup: { ...timing.setup, nvp: -1 } } },
      { evidence: { ...evidence, physical: { ...evidence.physical, drc } } },
      { comparison: { ...comparison, dataDigest: '123' } },
      { history: { ...history, index: { ...history.index, bytes: -5 } } },
      {
        history: {
          ...history,
          workspaces: [{ ...history.workspaces[0], peakRssMiB: -1 }],
        },
      },
      { parameters: { ...report.parameters, records: Array.from({ length: 2000 }) } },
    ]) {
      expect(() => parseQualityAnalysisReport({ ...report, ...bad })).toThrow(
        QualityAnalysisError,
      )
    }
  })

  it('rejects an otherwise well-formed response larger than the transport budget', () => {
    const report = qualityReportFixture()
    report.scope.requestedSteps = Array(2048).fill('a'.repeat(2048))
    expect(() => parseQualityAnalysisReport(report)).toThrow(QualityAnalysisError)
  })

  it('accepts only one typed CLI entry and maps known errors without private messages', () => {
    for (const error of ['stale', 'invalid', 'unavailable']) {
      const output = [
        { error: 'QUALITY_' + error.toUpperCase(), message: '/private/path' },
      ]
      expect(parseQualityAnalysisCli(output)).toEqual({ ok: false, error })
    }
    const entry = { report: 'quality', quality: qualityReportFixture() }
    for (const invalid of [
      null,
      [],
      entry,
      [entry, entry],
      [{ ...entry, error: 'QUALITY_STALE' }],
      [{ report: 'qor', quality: entry.quality }],
      [{ error: 'unrecognized' }],
    ]) {
      expect(() => parseQualityAnalysisCli(invalid)).toThrow(QualityAnalysisError)
    }
    expect(() => parseQualityAnalysisResult({ ok: true, report: {} })).toThrow(
      QualityAnalysisError,
    )
    expect(() => parseQualityAnalysisResult({ ok: false, error: 'rawError' })).toThrow(
      QualityAnalysisError,
    )
    expect(parseQualityAnalysisResult({ ok: false, error: 'unsupported' })).toEqual({
      ok: false,
      error: 'unsupported',
    })
  })
})

describe('quality comparison references', () => {
  it('requires an authorized current workspace and a distinct selected baseline', () => {
    const report = qualityReportFixture('ws_current', 3)
    const active = new Set(['ws_current', 'ws_old', 'ws_earlier'])
    const read = (query: QualityAnalysisRequest) =>
      validateQualitySelection(report, report.workspaceId, query, active)
    expect(read({ expectedRevision: 3 })).toBeNull()
    expect(read({ expectedRevision: 2 })).toBe('stale')
    expect(read({ compare: report.workspaceId })).toBe('invalid')
    expect(read({ compare: 'ws_old' })).toBe('invalid')
    report.comparison.baselineId = 'ws_old'
    report.comparison.match = 'observational'
    report.history.workspaces.push({
      ...report.history.workspaces[0],
      workspaceId: 'ws_old',
      match: 'observational',
      sourceWorkspaceId: 'ws_earlier',
    })
    report.history.total = 3
    report.history.sampled = 2
    const query = { compare: 'ws_old' }
    expect(read(query)).toBeNull()
    report.history.sampled++
    expect(read(query)).toBe('invalid')
    report.history.sampled--
    report.history.workspaces[0].workspaceRevision++
    expect(read(query)).toBe('stale')
    report.history.workspaces[0].workspaceRevision--
    active.delete('ws_earlier')
    expect(read(query)).toBe('invalid')
    active.add('ws_earlier')
    report.history.workspaces.push({ ...report.history.workspaces[1] })
    expect(read(query)).toBe('invalid')
  })

  it('binds indirect step, point and recommendation references to the sampled window', () => {
    const report = qualityReportFixture('ws_current')
    const active = new Set([report.workspaceId, 'unsampled'])
    const read = () => validateQualitySelection(report, report.workspaceId, {}, active)
    report.history.steps.push({
      step: 'route',
      tool: 'eda',
      currentSeconds: null,
      currentPeakRssMiB: null,
      elapsedSeconds: null,
      peakRssMiB: null,
      failed: 0,
      excluded: 0,
      reference: 'none',
      sourceIds: ['unsampled'],
      conditions: [],
    })
    expect(read()).toBe('invalid')
    report.history.steps.pop()
    const estimate = {
      step: 'route',
      matched: true,
      elapsedSeconds: 1,
      peakRssMiB: 30,
      sourceIds: ['unsampled'],
    }
    report.parameters.preview.cost.estimates = [estimate]
    expect(read()).toBe('invalid')
    estimate.sourceIds = [report.workspaceId]
    expect(read()).toBeNull()
    estimate.sourceIds = ['../foreign']
    expect(() => parseQualityAnalysisReport(report)).toThrow(QualityAnalysisError)
    delete report.parameters.preview.cost.estimates
    report.comparison.points[0].workspaceId = 'unsampled'
    expect(read()).toBe('invalid')
    report.comparison.points[0].workspaceId = report.workspaceId
    report.comparison.experiments.push({
      workspaceId: 'unsampled',
      key: 'knob',
      from: 2,
      to: 3,
      type: 'replay',
      improved: ['area'],
      regressed: [],
      repeats: 1,
      conflicts: 0,
      checks: [],
    })
    expect(read()).toBe('invalid')
  })

  it('preserves matching scope for a comparative timing preview', () => {
    const report = qualityReportFixture()
    report.timing.comparison = {
      status: 'partial',
      currentSamples: 2,
      baselineSamples: 4,
      matched: 1,
      ambiguous: 1,
      unmatched: 0,
      truncated: false,
      paths: [
        {
          currentId: 'p1',
          baselineId: 'p2',
          corner: 'MAX/C',
          analysisType: 'setup',
          relation: 'same_endpoints',
          baselineSlackNs: -0.1,
          currentSlackNs: 0.1,
          deltaNs: 0.2,
          requiredDeltaNs: 0,
          arrivalDeltaNs: 0.2,
          cellDeltaNs: null,
          netDeltaNs: null,
          clockDeltaNs: null,
          cpprDeltaNs: null,
        },
      ],
    }
    expect(parseQualityAnalysisReport(report).timing.comparison).toEqual(
      report.timing.comparison,
    )
  })
})

// Point ECC_QUALITY_REPORT_DIR at fresh successful 'ecc report quality --json'
// outputs to check the producer field-for-field without committing chip data.
describe('serialized ECC quality reports', () => {
  const directory = process.env.ECC_QUALITY_REPORT_DIR
  const names = directory
    ? readdirSync(directory, { withFileTypes: true })
        .filter((file) => file.isFile() && file.name.endsWith('.json'))
        .map((file) => file.name)
        .sort()
    : ['minimal']
  if (names.length === 0) throw new Error('No JSON reports in ECC_QUALITY_REPORT_DIR')

  it.each(names)('round trips every declared field in %s', (name) => {
    const path = directory && join(directory, name)
    if (path && statSync(path).size > limits.reportBytes)
      throw new Error('ECC quality report exceeded the transport budget')
    const serialized = path
      ? readFileSync(path, 'utf8')
      : JSON.stringify([{ report: 'quality', quality: qualityReportFixture() }])
    const payload = JSON.parse(serialized)
    const result = parseQualityAnalysisCli(payload)
    expect(result).toStrictEqual({ ok: true, report: payload[0].quality })
  })
})
