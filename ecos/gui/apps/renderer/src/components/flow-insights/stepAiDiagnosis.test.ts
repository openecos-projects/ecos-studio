import { describe, it, expect } from 'vitest'
import { DEFAULT_RESOLVED_AGENT_PRIORS } from '@ecos/ai-core'
import type { EccEngineeringMetric } from '@ecos-studio/shared'
import type { StepDashboardData } from '@/composables/stepDashboardSnapshot'
import { buildStepAiDiagnosis, diagnosisState } from './stepAiDiagnosis'

function dashboard(metrics: Pick<EccEngineeringMetric, 'id' | 'value' | 'unit'>[]) {
  return {
    measurements: { status: 'ready', metrics, tables: [] },
    checklist: { items: [] },
    qor: { gates: [] },
  } as unknown as StepDashboardData
}

describe('offline step diagnosis', () => {
  it('offers a bounded repair, fallback and log navigation from a measured failure', () => {
    const data = dashboard([
      { id: 'effective_std_cell_utilization', value: 91, unit: 'percent' },
    ])
    const { triage } = buildStepAiDiagnosis({
      stepId: 'place',
      state: 'failed',
      data,
      params: { 'floorplan.core_util': 0.67 },
    })
    expect(triage?.plainConclusion).toContain('先说结论')
    expect(triage?.knownCase?.caseId).toBe('ics55_density_cliff')
    expect(triage?.recommendedNextStep).toContain('布图规划')
    expect(triage?.fallbackStep).toBeTruthy()
    expect(triage?.repairFields?.[0]).toMatchObject({
      key: 'floorplan.core_util',
      currentValue: 0.67,
      recommendedValue: 0.52,
    })
    expect(triage?.actions).toContainEqual(expect.objectContaining({ id: 'logs' }))
    expect(
      buildStepAiDiagnosis({
        stepId: 'place',
        state: 'failed',
        data: { ...data, staleRevision: 2 },
      }).triage?.knownCase,
    ).toBeNull()
  })
  it.each([
    { id: 'stdCellUtilization', value: 91, unit: '%' },
    { id: 'std_cell_utilization', value: 0.91, unit: 'ratio' },
    { id: 'effective_std_cell_utilization', value: 2.1, unit: 'ratio' },
    { id: 'core_utilization', value: 91, unit: 'percent' },
  ])('recognizes high $id in $unit', (metric) => {
    const { triage } = buildStepAiDiagnosis({
      stepId: 'place',
      state: 'failed',
      data: dashboard([metric]),
    })
    expect(triage?.knownCase?.caseId).toBe('ics55_density_cliff')
  })
  it.each([
    { id: 'effective_std_cell_utilization', value: 1, unit: 'percent' },
    { id: 'core_utilization', value: 1, unit: 'percent' },
    { id: 'core_physical_occupancy', value: 0.97, unit: 'ratio' },
    { id: 'die_physical_occupancy', value: 97, unit: 'percent' },
  ])('does not infer high cell density from $id of $value $unit', (metric) => {
    const { triage } = buildStepAiDiagnosis({
      stepId: 'place',
      state: 'failed',
      data: dashboard([metric]),
    })
    expect(triage?.knownCase).toBeNull()
  })
  it('uses calibrated hold advice across corners and normalizes the Studio STA step', () => {
    const defaults = DEFAULT_RESOLVED_AGENT_PRIORS
    const { diagnostic } = buildStepAiDiagnosis({
      stepId: 'STA',
      state: 'warning',
      priors: {
        ...defaults,
        active: true,
        playbookHints: { ...defaults.playbookHints, holdBloatAdvice: '校准建议' },
      },
      data: dashboard([
        { id: 'sta_hold_wns', value: -25, unit: 'ps' },
        { id: 'sta_hold_wns', value: 1, unit: 'ps' },
      ]),
    })
    expect(diagnostic?.knownCase).toMatchObject({ calibrated: true, advice: '校准建议' })
    expect(diagnostic?.repairFields?.[0].key).toBe('timing_opt.hold_margin')
    expect(diagnostic?.summary).not.toContain('没有通过')
  })
  it('recognizes blocked gates even without a dashboard, and attaches native navigation', () => {
    const step = {
      stepId: 'route',
      order: 1,
      name: 'Route',
      state: 'not-started',
      failure: {
        kind: 'gate_blocked',
        message: 'macro overlap',
        summary: 'gate',
        cause_step: 'place',
      },
    } as const
    expect(diagnosisState(step)).toBe('blocked')
    expect(diagnosisState({ ...step, state: 'running' })).toBeNull()
    const { triage } = buildStepAiDiagnosis({
      stepId: 'route',
      step,
      state: 'blocked',
      logExcerpt: 'rtl/foo.v:7 password=private',
    })
    expect(triage?.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'open_file', filePath: 'rtl/foo.v', line: 7 }),
        expect.objectContaining({ kind: 'jump_step', stepId: 'place' }),
        expect.objectContaining({ kind: 'jump_layout' }),
      ]),
    )
    expect(JSON.stringify(triage)).not.toContain('private')
  })
  it('identifies DRC evidence but does not override explicit OOM evidence', () => {
    const data = dashboard([{ id: 'route_drc_count', value: 55 }])
    expect(
      buildStepAiDiagnosis({ stepId: 'route', state: 'failed', data }).triage?.category,
    ).toBe('drc')
    const { triage } = buildStepAiDiagnosis({
      stepId: 'route',
      state: 'failed',
      data,
      logExcerpt: 'hold error: out of memory',
    })
    expect(triage?.category).toBe('oom')
    expect(triage?.knownCase).toBeNull()
  })
})

it('prioritizes the manual placement gate over an inferred macro spacing issue', () => {
  const { triage } = buildStepAiDiagnosis({
    stepId: 'macro_placement',
    state: 'blocked',
    step: {
      stepId: 'macro_placement',
      name: 'Macro placement',
      state: 'blocked',
      order: 2,
      failure: {
        kind: 'gate_blocked',
        code: 'macro.manual_placement_required',
        message: 'Manual macro placement is required',
        summary: 'Missing placement',
      },
    },
  })
  expect(triage?.knownCase).toBeNull()
  expect(triage?.plainConclusion).toContain('手动摆放')
  expect(triage?.actions).toContainEqual(expect.objectContaining({ kind: 'jump_layout' }))
})
