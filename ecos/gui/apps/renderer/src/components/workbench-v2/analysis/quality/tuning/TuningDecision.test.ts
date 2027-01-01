// @vitest-environment happy-dom
import { enableAutoUnmount, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import { parseQualityAnalysisReport } from '@ecos-studio/shared'
import { qualityTuningFixture } from '../../../../../../../../packages/shared/src/contracts/qualityAnalysis/fixture.testData'
import QualityTuning from './QualityTuning.vue'
import type { Decision, Query } from './tuningModel'

enableAutoUnmount(afterEach)

function placeoptReport() {
  return qualityTuningFixture('ws_current', 1, 'ws_trial', 'placeopt')
}

it('displays historical timing changes without offering them as new trials', () => {
  const view = panel(qualityTuningFixture())
  expect(view.get('.qt-suggestion').text()).toContain('timing_opt.hold_margin')
  expect(view.findAll('.qt-suggestion button')).toHaveLength(0)
})

function panel(raw = placeoptReport(), options: Query = {}) {
  const report = parseQualityAnalysisReport(raw)
  const request = { objectives: [...report.comparison.objectives], ...options }
  return mount(QualityTuning, {
    props: { report, request, locale: 'en', pending: false },
  })
}
function button(w: VueWrapper, text: string) {
  const target = w.findAll('button').find((b) => b.text() === text)
  if (!target) throw new Error('Missing button ' + text)
  return target
}
function noSelection(action: Decision['action'], reasons: string[]) {
  const report = placeoptReport()
  report.comparison.experiments = []
  report.tuning.selection = null
  report.tuning.action = action
  report.tuning.reasons = reasons
  report.tuning.references = []
  return report
}

it('shows only the ECC-selected project change and explicitly previews exactly one value', async () => {
  const report = placeoptReport()
  const selection = report.tuning.selection!
  const row = report.tuning.references[0]
  report.tuning.references.push(
    {
      ...row,
      source: 'benchmark',
      value: 0.08,
      workspaceId: null,
      disposition: 'deferred',
      reason: 'project_preferred',
      origin: 'v24.3',
      samples: 25,
    },
    {
      ...row,
      source: 'qor',
      value: 0.09,
      workspaceId: null,
      disposition: 'conflict',
      reason: 'qor_stale',
      origin: 'timing',
      samples: null,
    },
    {
      ...row,
      source: 'default',
      value: 0,
      workspaceId: null,
      disposition: 'reference',
      reason: 'default_reference',
      samples: null,
    },
  )
  report.tuning.omitted = 3
  const w = panel(report, { expectedRevision: 1, historyLimit: 7 })
  expect(w.find('.ea-tabs').exists()).toBe(false)
  expect(w.text()).not.toContain('Check one change at a time')
  const decision = w.get('[data-action="verify_project"]')
  expect(decision.text()).toContain('0.01 ns → Observed 0.02 ns')
  expect(decision.text()).toContain('ws_trial')
  expect(decision.text()).toContain('v24.3')
  expect(decision.text()).toContain('Samples · 25')
  expect(decision.text()).toContain('Deferred 1')
  expect(decision.text()).toContain('Conflicts 1')
  expect(decision.text()).toContain('Omitted 3')
  expect(decision.findAll('button')).toHaveLength(2)
  expect(decision.get('[data-source="benchmark"]').text()).toContain(
    'priority to project measurements',
  )
  expect(decision.get('[data-source="qor"]').text()).toContain('out of date')
  expect(decision.get('[data-source="default"]').text()).toContain('0 ns')
  expect(w.emitted('preview')).toBeUndefined()
  await button(w, 'Preview impact & rerun cost').trigger('click')
  expect(w.get('.qt-references').attributes('open')).toBeUndefined()
  expect(w.emitted('preview')).toEqual([
    [
      {
        historyLimit: 7,
        objectives: report.comparison.objectives,
        overrides: [selection.key + '=' + selection.to],
      },
    ],
  ])

  expect(w.get('[aria-label="Proposed value 1"]').element).toHaveProperty(
    'value',
    String(selection.to),
  )
  expect(w.emitted('preview')).toHaveLength(1)
})

it('keeps the manual draft until the user replaces it, and never merges the changes', async () => {
  const report = placeoptReport()
  const w = panel(report, { overrides: ['another=3'] })
  const field = '[aria-label="Proposed value 1"]'
  await w.get(field).setValue('4')
  await button(w, 'Preview impact & rerun cost').trigger('click')
  expect(w.get('[role=alert]').text()).toContain('Draft kept unchanged')
  expect(w.get(field).element).toHaveProperty('value', '4')
  await button(w, 'Keep draft').trigger('click')
  expect(w.find('[role=alert]').exists()).toBe(false)
  expect(w.emitted('preview')).toBeUndefined()
  await button(w, 'Preview impact & rerun cost').trigger('click')
  await button(w, 'Replace draft and preview').trigger('click')
  expect(w.get(field).element).toHaveProperty('value', '0.05')
  expect(w.emitted('preview')).toEqual([
    [
      {
        objectives: report.comparison.objectives,
        overrides: ['cts.skew_bound=0.05'],
      },
    ],
  ])
})

it('stops a pending replacement when the project evidence changes', async () => {
  const w = panel(placeoptReport(), { overrides: ['manual=3'] })
  await button(w, 'Preview impact & rerun cost').trigger('click')
  expect(w.get('[role=alert]').text()).toContain('Draft kept unchanged')
  const report = noSelection('review_evidence', ['measurement_missing'])
  report.tuning.decisionDigest = 'a'.repeat(64)
  await w.setProps({ report: parseQualityAnalysisReport(report) })
  expect(w.find('[role=alert]').exists()).toBe(false)
  expect(w.get('[aria-label="Parameter key 1"]').element).toHaveProperty(
    'value',
    'manual',
  )
  expect(w.emitted('preview')).toBeUndefined()
})

it('blocks previews for a changed workspace, a busy reader, or edited goals', async () => {
  const w = panel()
  for (const state of [
    { stale: true, pending: false },
    { stale: false, pending: true },
  ]) {
    await w.setProps(state)
    const action = button(w, 'Preview impact & rerun cost')
    expect(action.attributes('disabled')).toBeDefined()
    await action.trigger('click')
  }
  await w.setProps({ pending: false })
  await w.get('input[list]').setValue('new_baseline')
  expect(button(w, 'Preview impact & rerun cost').attributes('disabled')).toBeDefined()
  expect(w.emitted('preview')).toBeUndefined()
  await w
    .findAll('button')
    .find((b) => b.text() === 'Discard edits' && b.attributes('disabled') === undefined)!
    .trigger('click')
  expect(button(w, 'Preview impact & rerun cost').attributes('disabled')).toBeUndefined()
})

it('explains missing or conflicting evidence without offering unselected reference values', async () => {
  const report = noSelection('resolve_blockers', ['gate_blocked', 'future_reason'])
  report.tuning.references = [
    {
      source: 'project',
      key: 'cts.skew_bound',
      value: 0.09,
      workspaceId: 'ws_trial',
      disposition: 'conflict',
      reason: 'competing_values',
      origin: null,
      samples: 1,
    },
  ]
  const w = panel(report)
  expect(w.text()).toContain('Resolve the recorded blockers')
  expect(w.text()).toContain('future_reason')
  expect(w.text()).toContain('Evidence points to different values')
  expect(w.text()).not.toContain('Preview impact & rerun cost')
  await button(w, 'Check evidence').trigger('click')
  expect(w.get('details[open]').text()).toContain('technical diagnostics')
  await w.setProps({ locale: 'zh' })
  expect(w.text()).toContain('先解决已记录的阻塞项')
  expect(w.text()).toContain('不同证据支持的取值不一致')
  expect(w.emitted('preview')).toBeUndefined()
})

it('labels a benchmark prior as unmeasured for this project and shows the exact release', async () => {
  const report = noSelection('inspect_benchmark', ['benchmark_matched'])
  const key = 'cts.skew_bound'
  report.tuning.selection = {
    source: 'benchmark',
    key,
    from: 0.1,
    to: 0,
    workspaceId: null,
  }
  report.tuning.references.push({
    source: 'benchmark',
    key,
    value: 0,
    workspaceId: null,
    disposition: 'reference',
    reason: 'benchmark_matched',
    origin: 'release-2.1',
    samples: 13,
  })
  const w = panel(report)
  const decision = w.get('[data-action=inspect_benchmark]')
  expect(decision.text()).toContain('Benchmark release · release-2.1 · Samples 13')
  expect(decision.text()).toContain('needs measurement')
  expect(decision.text()).not.toContain('ws_trial')
  await w.setProps({ locale: 'zh' })
  await button(w, '预览影响与重跑代价').trigger('click')
  expect(w.emitted('preview')).toEqual([
    [
      {
        overrides: [key + '=0'],
        objectives: report.comparison.objectives,
      },
    ],
  ])
})

it('distinguishes ECC registration, pinned source support and actual consumption, keeping manual preview validation in ECC', async () => {
  const report = noSelection('inspect_reference', ['unsupported_native_parameter'])
  const sourceVersion = 'a'.repeat(40)
  const record = report.parameters.records[0]
  record.support = {
    schemaVersion: 1,
    catalogued: true,
    native: 'unsupported',
    basis: 'source',
    sourceVersion,
    consumption: 'unknown',
    improved: null,
    recommendable: false,
  }
  report.parameters.records.push({
    ...record,
    key: 'project.control',
    support: {
      ...record.support,
      native: 'supported',
      recommendable: true,
      consumption: 'observed',
      improved: false,
    },
  })
  const w = panel(report)
  expect(w.text()).not.toContain('Preview impact & rerun cost')
  const state = w.get('[aria-label="Native support"]')
  await state.setValue('unsupported')
  expect(w.text()).toContain('Listed')
  expect(w.text()).toContain(sourceVersion)
  expect(w.text()).toContain('Unsupported in source')
  expect(w.text()).toContain('Use unverified')
  expect(w.text()).toContain('Ineligible')
  expect(button(w, '+ Add to draft').attributes('disabled')).toBeDefined()
  expect(w.find('datalist option[value="' + record.key + '"]').exists()).toBe(false)
  await button(w, '+ Add parameter').trigger('click')
  await w.get('[aria-label="Parameter key 1"]').setValue(record.key)
  await w.get('[aria-label="Proposed value 1"]').setValue('1')
  expect(button(w, 'Preview impact').attributes('disabled')).toBeUndefined()
  await w.get('form').trigger('submit')
  const request = {
    objectives: report.comparison.objectives,
    overrides: [record.key + '=1'],
  }
  expect(w.emitted('preview')).toEqual([[request]])
  report.parameters.preview.valid = false
  report.parameters.preview.errors = [
    { key: record.key, code: 'unsupported_native_parameter' },
  ]
  await w.setProps({ report: parseQualityAnalysisReport(report), request })
  expect(w.get('[role=alert]').text()).toContain('does not support this parameter')
  await state.setValue('supported')
  expect(w.get('.qt-checks').text()).toContain('Use observed')
  expect(w.get('.qt-checks').text()).toContain('No gain')
  expect(w.get('.qt-checks').text()).not.toContain('Measured')
  await w.setProps({ locale: 'zh' })
  expect(w.get('.qt-checks').text()).toContain('未改善')
})

it('never implies a causal gain from measured PPA differences alone', () => {
  const report = placeoptReport()
  report.parameters.records[0].support = {
    schemaVersion: 1,
    catalogued: true,
    native: 'unknown',
    basis: 'unknown',
    sourceVersion: null,
    consumption: 'unknown',
    improved: null,
    recommendable: true,
  }
  const w = panel(report)
  expect(w.get('.qt-trial').text()).toContain('Improved')
  const support = w.get('.qt-checks').text()
  expect(support).toContain('Native support unknown')
  expect(support).toContain('Use unverified')
  expect(support).toContain('Unverified')
})

it('keeps a rejected project setting and its measured constraint margin inspectable', () => {
  const report = noSelection('review_constraints', ['constraint_failed'])
  const metric = report.comparison.objectives[0]
  const threshold = { metric, value: 0.03, operator: '>=' as const, unit: 'ns' }
  report.comparison.constraints = [threshold]
  report.comparison.points[0].margins = [-0.02]
  report.comparison.points[1].margins = [-0.01]
  report.tuning.references.push({
    source: 'project',
    key: 'cts.skew_bound',
    value: 0.05,
    workspaceId: 'ws_trial',
    origin: null,
    samples: 1,
    disposition: 'deferred',
    reason: 'constraint_failed',
  })
  const w = panel(report, { constraints: [threshold] })
  const reference = w.get('[data-source="project"]')
  expect(reference.text()).toContain('A required bound was not met')
  expect(reference.text()).toContain(
    'Setup slack >= 0.03 ns · Measured 0.02 ns · Margin -0.01 ns',
  )
  expect(reference.find('button').exists()).toBe(false)
  expect(w.find('.qt-suggestion').exists()).toBe(false)
})

it('preserves a previous preview as a draft without endorsing it after ECC changes its decision', async () => {
  const original = placeoptReport()
  const w = panel(original)
  await button(w, 'Preview impact & rerun cost').trigger('click')
  const report = noSelection('review_constraints', ['constraint_failed'])
  report.tuning.decisionDigest = '9'.repeat(64)
  await w.setProps({
    report: parseQualityAnalysisReport(report),
    request: {
      objectives: original.comparison.objectives,
      overrides: ['cts.skew_bound=0.05'],
    },
  })
  expect(w.text()).toContain('ECC no longer selects')
  expect(w.get('[aria-label="Proposed value 1"]').element).toHaveProperty('value', '0.05')
  expect(w.text()).toContain('Review the constraints')
  expect(w.text()).not.toContain('Preview impact & rerun cost')
  expect(w.emitted('preview')).toHaveLength(1)
})

it('separates native support from evidence that the parameter was not consumed', async () => {
  const report = noSelection('review_evidence', ['evidence_incomplete'])
  report.parameters.records[0].support = {
    schemaVersion: 1,
    catalogued: true,
    native: 'supported',
    basis: 'source',
    sourceVersion: '3'.repeat(40),
    consumption: 'not_consumed',
    improved: null,
    recommendable: false,
  }
  const w = panel(report)
  expect(w.get('.qt-checks').text()).toContain('Supported in source')
  expect(w.get('.qt-checks').text()).toContain('Not used')
  expect(w.text()).toContain('did not use this parameter')
  expect(button(w, '+ Add to draft').attributes('disabled')).toBeDefined()
  expect(w.emitted('preview')).toBeUndefined()
})

it('explains coupled QoR edits separately from the selected project experiment', () => {
  const report = placeoptReport()
  report.tuning.reasons.push('qor_coupled_parameters')
  const w = panel(report)
  expect(w.get('.qt-primary-reason').text()).toContain('comparable one-parameter trial')
  expect(w.get('.qt-references').text()).toContain('multi-parameter QoR recipe')
  expect(w.text()).not.toContain('qor_coupled_parameters')
})

it('keeps rejection reasons scoped to their sources when another project trial is selected', () => {
  const report = placeoptReport()
  report.tuning.reasons.push('constraint_failed', 'no_improvement', 'qor_stale')
  report.tuning.references.push({
    ...report.tuning.references[0],
    source: 'benchmark',
    workspaceId: null,
    origin: 'bench-1',
    value: 0.075,
    disposition: 'deferred',
    reason: 'constraint_failed',
  })
  const w = panel(report)
  expect(w.get('.qt-primary-reason').text()).toContain('comparable one-parameter trial')
  expect(w.get('.qt-primary-reason').text()).not.toContain('bound')
  expect(w.get('.qt-primary-reason').text()).not.toContain('do not establish')
  expect(w.get('.qt-references [data-source=benchmark]').text()).toContain(
    'A required bound was not met',
  )
  expect(w.get('.qt-references').text()).toContain('out of date')
})

it('links a drifted parameter to its recorded sources without selecting a trial or inserting a value', async () => {
  const report = noSelection('review_evidence', ['parameter_drift'])
  const record = report.parameters.records[0]
  record.status = 'drift'
  record.drift = ['resolved_changed']
  const w = panel(report)
  await button(w, record.key).trigger('click')
  expect(w.get('input[type=search]').element).toHaveProperty('value', record.key)
  expect(w.text()).toContain('Resolved value changed')
  expect(w.text()).toContain('Preview draft · 0')
  expect(w.emitted('preview')).toBeUndefined()
})

it('explains missing benchmark budgets without preselecting a parameter', async () => {
  const w = panel(noSelection('run_control', ['benchmark_budget_unverified']))
  expect(w.text()).toContain('benchmark thread count')
  expect(w.text()).not.toContain('Preview impact & rerun cost')
  await w.setProps({ locale: 'zh' })
  expect(w.text()).toContain('无法核实基准实验的线程数或步骤并发上限')
  expect(w.emitted('preview')).toBeUndefined()
})
