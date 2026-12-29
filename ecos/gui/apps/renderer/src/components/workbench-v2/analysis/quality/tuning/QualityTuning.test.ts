// @vitest-environment happy-dom
import { enableAutoUnmount, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import { parseQualityAnalysisReport } from '@ecos-studio/shared'
import { qualityReportFixture } from '../../../../../../../../packages/shared/src/contracts/qualityAnalysis/fixture.testData'
import ResourceHistory from './ResourceHistory.vue'
import PpaTradeoffs from './PpaTradeoffs.vue'
import MeasuredChanges from './MeasuredChanges.vue'
import QualityTuning from './QualityTuning.vue'
import {
  buildQuery,
  limits,
  nonBlankNumber,
  splitOverride,
  type Query,
} from './tuningModel'

enableAutoUnmount(afterEach)

const setup = 'sta_setup_wns'
const hold = 'sta_hold_wns'
const key = 'timing_opt.hold_margin'
const candidate = 'draft_b'
const previous = 'baseline_a'

function reportFixture() {
  const report = qualityReportFixture(candidate, 9)
  const states = {
    ...report.states,
    execution: 'completed' as const,
    gate: 'warning' as const,
    delivery: 'pending' as const,
  }
  report.history = {
    sampled: 2,
    total: 5,
    truncated: true,
    skipped: 1,
    index: { status: 'stale', bytes: 520, matched: 1, stored: 2 },
    workspaces: [
      {
        workspaceId: candidate,
        workspaceRevision: 9,
        states,
        sourceWorkspaceId: previous,
        match: 'current',
        elapsedSeconds: 5,
        peakRssMiB: 10,
      },
      {
        workspaceId: previous,
        workspaceRevision: 3,
        states,
        sourceWorkspaceId: null,
        match: 'observational',
        elapsedSeconds: 2,
        peakRssMiB: 6,
      },
    ],
    steps: [
      {
        step: 'first',
        tool: 'a',
        currentSeconds: 0,
        currentPeakRssMiB: null,
        elapsedSeconds: { count: 1, min: 0, max: 0, p90: 0, median: 0 },
        peakRssMiB: null,
        failed: 1,
        excluded: 2,
        reference: 'project',
        sourceIds: [candidate],
        conditions: ['tools_missing'],
      },
      {
        step: 'second',
        tool: 'b',
        currentSeconds: 5,
        currentPeakRssMiB: 10,
        elapsedSeconds: { count: 2, min: 2, max: 5, p90: 5, median: 3.5 },
        peakRssMiB: { count: 2, min: 6, max: 10, p90: 10, median: 8 },
        failed: 0,
        excluded: 0,
        reference: 'observational',
        sourceIds: [previous, candidate],
        conditions: ['inputs_changed'],
      },
    ],
  }
  report.comparison.catalog = [
    { metric: setup, direction: 'maximize', unit: 'ns' },
    { metric: hold, direction: 'maximize', unit: 'ns' },
    { metric: 'device_area', direction: 'minimize', unit: 'um^2' },
    { metric: 'unranked', direction: 'observe', unit: 'count' },
  ]
  report.comparison.points = [
    {
      workspaceId: candidate,
      match: 'current',
      reasons: ['no_objectives'],
      metrics: { [setup]: 0.124, [hold]: 0.088 },
      margins: [],
      status: 'screen',
      pareto: false,
      parameterChanges: 0,
    },
    {
      workspaceId: previous,
      match: 'observational',
      reasons: ['tools_missing'],
      metrics: { [setup]: 0.162, [hold]: 0.044 },
      margins: [],
      status: 'observation',
      pareto: false,
      parameterChanges: 1,
    },
  ]
  report.parameters.records = [
    {
      key: 'floorplan.core_util',
      step: null,
      type: 'float',
      unit: '',
      outputOnly: false,
      firstAffected: 'floorplan',
      source: 'workspace',
      status: 'overridden',
      default: 0.7,
      creation: 0.7,
      current: 0.4,
      resolved: 0.4,
      recordedAt: ['floorplan'],
    },
    {
      key,
      step: null,
      type: 'float',
      unit: 'ns',
      outputOnly: false,
      firstAffected: 'second',
      source: 'workspace',
      status: 'resolved',
      default: 0,
      project: null,
      current: 0.1,
      resolved: 0.1,
      config: 0.1,
      recordedAt: ['second'],
    },
    {
      key: 'design.format',
      step: null,
      type: 'string',
      unit: '',
      outputOnly: true,
      firstAffected: null,
      source: 'unknown',
      status: 'not_run',
      choices: ['one', 'two'],
    },
  ]
  return parseQualityAnalysisReport(report)
}
function panel(request: Query = {}, report = reportFixture(), focusKey?: string) {
  return mount(QualityTuning, {
    props: { report, request, focusKey, locale: 'en', pending: false },
  })
}
function button(w: VueWrapper, text: string) {
  const target = w.findAll('button').find((b) => b.text().includes(text))
  if (!target) throw new Error('Missing button ' + text)
  return target
}

it('reports per-measurement counts, a single zero, missing RSS and index staleness', async () => {
  const w = mount(ResourceHistory, {
    props: { locale: 'en', report: reportFixture(), request: {}, pending: false },
  })
  expect(w.text()).toContain('Out of date')
  expect(w.text()).toContain('520 B')
  const table = w.get('table[aria-label="Resource estimates"]')
  expect(table.text()).toContain('Single sample')
  expect(table.text()).toContain('0 s')
  expect(table.text()).toContain('No estimate')
  expect(table.text()).toContain('3.5 s')
  expect(table.text()).toContain('P90 10 MiB')
  expect(w.text()).toContain('Missing Tool builds and execution budget')
  await w.get('select[aria-label="Order"]').setValue('peakRssMiB')
  expect(table.get('tbody tr').text()).toContain('second')
  await button(w, 'second').trigger('click')
  expect(w.text()).toContain('Inputs differ')
  await w.get('input[type=search]').setValue('unseen')
  expect(w.text()).toContain('No matching step')
  await w.setProps({ locale: 'zh' })
  expect(w.text()).toContain('已过期')
  expect(w.emitted('preview')).toBeUndefined()
})

it('validates the sampling limit and emits only the edited field', async () => {
  const w = mount(ResourceHistory, {
    props: {
      locale: 'en',
      report: reportFixture(),
      request: { historyLimit: 2, compare: previous, objectives: [hold] },
      pending: false,
    },
  })
  const field = w.get('input[inputmode=numeric]')
  for (const invalid of ['0', '1.5', String(limits.historyLimit + 1)]) {
    await field.setValue(invalid)
    await w.get('form').trigger('submit')
    expect(w.emitted('preview')).toBeUndefined()
  }
  await field.setValue('3')
  await w.get('form').trigger('submit')
  expect(w.emitted('preview')).toEqual([[{ historyLimit: 3 }]])
  await w.setProps({ pending: true })
  await w.get('form').trigger('submit')
  expect(w.emitted('preview')).toHaveLength(1)
})

it('compares only on request and takes objective direction, units and constraints from the active catalog', async () => {
  const w = panel({ historyLimit: 3 })
  await w.get('[data-baseline]').setValue(previous)
  expect(w.get('input[list]').element).toHaveProperty('value', previous)
  const objectives = w.get('.qt-goals form select')
  expect(objectives.text()).not.toContain('unranked')
  await objectives.setValue(setup)
  await button(w, 'Add constraint').trigger('click')
  const field = w.get('select[aria-label="Constraint metric 1"]')
  await field.setValue('device_area')
  expect(w.get('select[aria-label="Operator 1"]').element).toHaveProperty('value', '<=')
  const threshold = w.get('input[aria-label="Threshold 1"]')
  await threshold.setValue('1')
  await field.setValue(hold)
  expect(threshold.element).toHaveProperty('value', '')
  await w.get('.qt-goals form').trigger('submit')
  expect(w.emitted('preview')).toBeUndefined()
  await threshold.setValue('0.08')
  await w.get('.qt-goals form').trigger('submit')
  await button(w, 'Add constraint').trigger('click')
  await w.get('select[aria-label="Constraint metric 2"]').setValue(hold)
  await w.get('input[aria-label="Threshold 2"]').setValue('0')
  await w.get('.qt-goals form').trigger('submit')
  expect(w.text()).toContain('one lower and one upper bound')
  expect(w.emitted('preview')).toEqual([
    [
      {
        historyLimit: 3,
        compare: previous,
        objectives: [setup],
        constraints: [{ metric: hold, operator: '>=', value: 0.08, unit: 'ns' }],
      },
    ],
  ])
})

it('rejects an invalid baseline locally and lets users choose a workspace outside the sampled window', async () => {
  const w = panel()
  const id = w.get('input[list]')
  await id.setValue(candidate)
  await w.get('.qt-goals form').trigger('submit')
  expect(w.text()).toContain('another workspace')
  await id.setValue('../bad')
  await w.get('.qt-goals form').trigger('submit')
  expect(w.get('[role=alert]').text()).toContain('baseline workspace ID')
  expect(w.emitted('preview')).toBeUndefined()
  await id.setValue('unseen_workspace')
  await w.get('.qt-goals form').trigger('submit')
  expect(w.emitted('preview')).toEqual([[{ compare: 'unseen_workspace' }]])
})

it('keeps margins, frontier groups, missing measurements and changed corners separate', async () => {
  const report = reportFixture()
  const result = report.comparison
  result.baselineId = previous
  result.match = 'observational'
  result.objectives = [setup]
  result.constraints = [{ metric: hold, operator: '>=', value: 0.08, unit: 'ns' }]
  result.points[0].pareto = true
  result.points[0].margins = [0.008]
  result.points[1].status = 'excluded'
  result.points[1].margins = [-0.036]
  result.points[1].reasons = ['constraint_failed']
  result.deltas = [
    {
      metric: hold,
      baseline: 0.044,
      current: 0.088,
      delta: 0.044,
      unit: 'ns',
      trend: 'improved',
      baselineCorner: 'A',
      currentCorner: 'B',
    },
    {
      metric: setup,
      baseline: 0.162,
      current: 0.124,
      delta: -0.038,
      unit: 'ns',
      trend: 'regressed',
      baselineCorner: null,
      currentCorner: null,
    },
  ]
  result.parameterChanges = [{ key, baseline: 0.05, current: 0.1 }]
  result.parameterChangeCount = 1
  const changes = mount(MeasuredChanges, { props: { report, locale: 'en' } })
  expect(changes.text()).toContain('worst corner changed')
  expect(changes.text()).toContain('+0.044')
  expect(changes.text()).toContain('-0.038')
  const w = mount(PpaTradeoffs, { props: { report, locale: 'en', pending: false } })
  expect(w.text()).toContain('-0.036 ns')
  expect(w.text()).not.toContain('delivery candidate')
  expect(w.text()).toContain('Intermediate trial 1')
  expect(w.text()).toContain('Pareto ' + candidate)
  await w.get('button[aria-label^="baseline_a ·"]').trigger('click')
  expect(w.text()).toContain('Constraint violated')
  expect(w.text()).toContain('Dashed lines')
  expect(w.get('.qt-guide-y').attributes('style')).toContain('bottom:')
  expect(w.text()).not.toContain('Use as baseline')
  expect(w.emitted('preview')).toBeUndefined()
})

it('opens a diagnosis key and distinguishes creation, current, resolved, missing and unset values', async () => {
  const w = panel({}, reportFixture(), 'floorplan.core_util')
  expect(w.text()).toContain('At creation0.7')
  expect(w.text()).toContain('Current workspace0.4')
  expect(w.text()).toContain('Step resolution0.4')
  expect(w.text()).toContain('Generated config—')
  await w.setProps({ focusKey: key })
  expect(w.text()).toContain('Default0')
  expect(w.text()).toContain('ProjectUnset')
  expect(w.find('input[aria-label="Proposed value 1"]').exists()).toBe(false)
  await w.setProps({ locale: 'zh' })
  expect(w.text()).toContain('步骤解析值')
  expect(w.emitted('preview')).toBeUndefined()
})

it('limits legacy trials to historical measurements and unarbitrated hints', async () => {
  const report = reportFixture()
  report.comparison.objectives = [setup]
  report.comparison.experiments = [
    {
      workspaceId: previous,
      key,
      from: 0.1,
      to: 0.05,
      type: 'replay',
      improved: [setup],
      regressed: [hold],
      repeats: 1,
      conflicts: 0,
      checks: ['verify_inputs'],
    },
  ]
  const w = panel({ objectives: [setup] }, report)
  expect(w.text()).toContain('Observation only')
  expect(w.text()).toContain('0.044 ns')
  expect(w.text()).toContain('Historical evidence only')
  expect(w.find('.qt-chart').exists()).toBe(false)
  expect(w.text()).not.toContain('Add to preview draft')
  expect(w.text()).not.toContain('Preview this change')
  expect(w.emitted('preview')).toBeUndefined()
})

it('validates drafts without executing or retaining rejected impact estimates', async () => {
  const w = panel({}, reportFixture(), key)
  await button(w, 'Add to draft').trigger('click')
  const field = w.get('input[aria-label="Proposed value 1"]')
  await field.setValue('[redacted]')
  await w.get('form').trigger('submit')
  expect(w.emitted('preview')).toBeUndefined()
  await field.setValue('invalid')
  await w.get('form').trigger('submit')
  expect(w.emitted('preview')).toEqual([[{ overrides: [key + '=invalid'] }]])
  const report = reportFixture()
  report.parameters.preview.valid = false
  report.parameters.preview.errors = [{ key, code: 'invalid_parameter' }]
  await w.setProps({ report, request: { overrides: [key + '=invalid'] } })
  expect(w.text()).toContain('Invalid type or range')
  expect(w.text()).not.toContain('Estimated recomputation cost')
  await field.setValue('0')
  expect(w.text()).not.toContain('Invalid type or range')
  await button(w, 'Add parameter').trigger('click')
  await w.get('input[aria-label="Parameter key 2"]').setValue(key)
  await w.get('input[aria-label="Proposed value 2"]').setValue('0.2')
  await w.get('form').trigger('submit')
  expect(w.text()).toContain('Each parameter can appear once')
  expect(w.emitted('preview')).toHaveLength(1)
})

it('shows partial cost and downstream invalidation only for the validated draft', async () => {
  const report = reportFixture()
  report.parameters.preview = {
    valid: true,
    changes: [{ key, before: 0.1, after: 0.05, changed: true, firstAffected: 'second' }],
    errors: [],
    firstAffected: 'second',
    affected: ['second', 'third'],
    invalidated: ['second'],
    retained: ['first'],
    cost: {
      elapsedSeconds: 3.5,
      peakRssMiB: 10,
      coveredSteps: ['second'],
      missingSteps: ['third'],
    },
  }
  const request = { overrides: [key + '=0.05'] }
  const w = panel(request, report, key)
  expect(w.text()).toContain('3.5 s')
  expect(w.text()).toContain('10 MiB')
  expect(w.text()).toContain('Incomplete estimate')
  expect(w.text()).toContain('Completed steps to recheck')
  await button(w, 'Edit in Parameters').trigger('click')
  expect(w.emitted('open-params-step')).toEqual([['second']])
  expect(w.emitted('preview')).toBeUndefined()
  await w.get('input[aria-label="Proposed value 1"]').setValue('0.06')
  expect(w.text()).not.toContain('Estimated recomputation cost')
  await button(w, 'Discard edits').trigger('click')
  expect(w.text()).toContain('Estimated recomputation cost')
  await w.get('button[aria-label="Remove parameter 1"]').trigger('click')
  await w.get('form').trigger('submit')
  expect(w.emitted('preview')).toEqual([[{}]])
})

it('keeps future identifiers and precise zeroes, rejects non-decimal values and delegates request limits to the shared parser', () => {
  expect(nonBlankNumber('0')).toBe(0)
  expect(nonBlankNumber('-.25e-3')).toBe(-0.00025)
  for (const s of ['', ' ', '0x12', '2 ns', 'Infinity', '1e999', '1e-999'])
    expect(nonBlankNumber(s)).toBeNull()
  expect(splitOverride('step:custom=x=y')).toEqual({ key: 'step:custom', value: 'x=y' })
  expect(
    buildQuery(
      { compare: previous, expectedRevision: 1 },
      { compare: undefined, overrides: [] },
    ),
  ).toEqual({})
  expect(() =>
    buildQuery({}, { overrides: ['thing=' + 'a'.repeat(limits.overrideBytes)] }),
  ).toThrow(/overrides/)
})

it('orders comparison fields by requested goals, retains a custom label, and clears stale focus without prefilling a value', async () => {
  const report = reportFixture()
  const custom = 'new_metric'
  report.comparison.catalog.push({ metric: custom, unit: 'mV', direction: 'minimize' })
  report.comparison.points.forEach((p) => (p.metrics[custom] = 0))
  report.comparison.objectives = [custom]
  report.comparison.constraints = [
    { metric: hold, operator: '>=', unit: 'ns', value: 0.01 },
  ]
  const w = panel(
    { objectives: [custom], constraints: report.comparison.constraints },
    report,
    key,
  )
  await w.get('input[type=search]').setValue('floorplan')
  const tradeoffs = mount(PpaTradeoffs, {
    props: { report, locale: 'en', pending: false },
  })
  expect(
    tradeoffs.get('button[aria-label^="baseline_a ·"]').attributes('title'),
  ).toContain('new_metric 0 mV · Hold slack')
  await w.setProps({ focusKey: undefined })
  await w.setProps({ focusKey: key })
  expect(w.get('input[type=search]').element).toHaveProperty('value', key)
  expect(w.text()).toContain('Preview draft · 0')
  expect(w.emitted('preview')).toBeUndefined()
})

it('renders an empty, partial report with no saved index or editable parameters', async () => {
  const report = qualityReportFixture('fresh')
  delete report.history.index
  const w = panel({}, report)
  expect(w.find('.qt-presets').exists()).toBe(false)
  expect(w.text()).toContain('No matching parameters')
  expect(w.text()).not.toContain('Validated preview')
  expect(w.emitted('preview')).toBeUndefined()
})

it('applies only catalogued goals in one click, keeping custom constraints and toggling off', async () => {
  const report = reportFixture()
  const constraints = [{ metric: hold, operator: '>=' as const, unit: 'ns', value: 0 }]
  const w = panel({ constraints, compare: previous }, report)
  expect(w.findAll('.qt-presets button').map((b) => b.text())).toEqual([
    'Close timing',
    'Reduce area',
    'Balance timing & area',
  ])
  await button(w, 'Balance timing & area').trigger('click')
  const request = { constraints, compare: previous, objectives: [setup, 'device_area'] }
  expect(w.emitted('preview')).toEqual([[request]])
  await w.setProps({ request })
  await w.get('.qt-presets [aria-pressed=true]').trigger('click')
  expect(w.emitted('preview')?.at(-1)).toEqual([{ constraints, compare: previous }])
})
