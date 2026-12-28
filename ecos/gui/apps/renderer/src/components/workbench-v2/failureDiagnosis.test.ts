import type { FlowStepSummary } from '@ecos-studio/shared'
import { rootFailure, flowDiagnosticBadges } from './flowDiagnostics'
import { describe, expect, it } from 'vitest'
import { diagnoseFailure, formatDiagnosisReport } from './failureDiagnosis'

describe('failure diagnosis', () => {
  it.each([
    [{ step: 'macroPlacement', flowGate: true }, 'flow_gate', 'open_macros'],
    [{ logs: 'ERROR: worker killed (out of memory)' }, 'oom', 'open_params'],
    [{ logs: 'Process exited with code 137' }, 'killed', 'resume'],
    [{ logs: 'SIGKILL' }, 'killed', 'resume'],
    [{ code: 'step.killed', logs: 'out of memory' }, 'killed', 'resume'],
    [{ code: 'timeout' }, 'timeout', 'resume'],
    [{ message: 'tool subprocess exited with code 2' }, 'tool_error', 'open_logs'],
    [{ message: 'stopped unexpectedly' }, 'unknown', 'open_logs'],
  ])('classifies %j', (input, category, actionHint) => {
    expect(diagnoseFailure(input)).toMatchObject({ category, actionHint })
  })
  it('extracts actionable source coordinates and preserves the last relevant log lines', () => {
    const input = {
      step: 'Synthesis',
      logs: 'configure project\nERROR src/gcd.sv:42: syntax error\nclosing worker',
    }
    const diagnosis = diagnoseFailure(input)
    expect(diagnosis).toMatchObject({
      category: 'design_data',
      location: { file: 'src/gcd.sv', line: 42 },
      excerpt: ['ERROR src/gcd.sv:42: syntax error'],
      actionHint: 'open_config',
    })
    expect(diagnoseFailure(input).fingerprint).toBe(diagnosis.fingerprint)
    expect(diagnoseFailure({ ...input, step: 'sta' }).fingerprint).not.toBe(
      diagnosis.fingerprint,
    )
    expect(formatDiagnosisReport(diagnosis)).toContain(
      `#${diagnosis.fingerprint} · design_data`,
    )
    expect(formatDiagnosisReport(diagnosis)).toContain('src/gcd.sv:42')
  })
})

it('prioritizes ECC facts and preserves remediation and causal context', () => {
  const actions = [
    {
      id: 'setup',
      tier: 'guided' as const,
      label_key: 'open_config',
      label_fallback: 'Edit design',
    },
  ]
  const diagnosis = diagnoseFailure({
    persistedFailure: {
      code: 'synthesis.invalid',
      kind: 'input_error',
      summary: 'Invalid input',
      message: 'bad',
      facts: { file: 'root.sv', line: 3 },
      evidence: [{ text: 'other.sv:7' }],
      actions,
      substage: 'read',
      blocked_steps: ['place'],
      cause_step: 'synthesis',
    },
    logs: 'out of memory',
  })
  expect(diagnosis).toMatchObject({
    confidence: 'confirmed',
    inferredFromLog: false,
    actions,
    location: { file: 'root.sv', line: 3 },
    category: 'design_data',
    causeStep: 'synthesis',
    blockedSteps: ['place'],
  })
  expect(diagnoseFailure({ message: 'exit code 137' })).toMatchObject({
    confidence: 'unknown',
    inferredFromLog: true,
  })
  expect(diagnoseFailure({ code: 'future.code', logs: 'bad_alloc' })).toMatchObject({
    category: 'unknown',
    inferredFromLog: false,
  })
})

it('follows the ledger cause and propagates blockers only along dependencies', () => {
  const gate = {
    kind: 'gate_blocked',
    cause_step: 'macro_placement',
    code: 'macro.manual_placement_required',
    summary: 'Place macros',
    message: 'Place macros',
  }
  const steps: FlowStepSummary[] = [
    {
      stepId: 'macro_placement',
      name: 'macro_placement',
      order: 0,
      state: 'not-started',
    },
    {
      stepId: 'placement',
      name: 'placement',
      order: 1,
      state: 'not-started',
      failure: gate,
    },
    { stepId: 'route', name: 'route', order: 2, state: 'not-started' },
    { stepId: 'independent', name: 'independent', order: 3, state: 'not-started' },
  ]
  expect(rootFailure(steps)?.failure).toBe(gate)
  const badges = flowDiagnosticBadges(steps, [{ from: 'placement', to: 'route' }], false)
  const preflight = flowDiagnosticBadges(
    steps,
    [{ from: 'placement', to: 'route' }],
    false,
    ['route', 'independent'],
  )
  expect(preflight.get('route')?.state).toBe('blocked')
  expect(preflight.get('independent')?.state).toBe('preflight')
  expect([...badges]).toEqual([
    ['macro_placement', { state: 'waiting', cause: 'macro_placement' }],
    ['placement', { state: 'blocked', cause: 'macro_placement' }],
    ['route', { state: 'blocked', cause: 'macro_placement' }],
  ])
  steps[0] = {
    ...steps[0],
    state: 'failed',
    failure: { kind: 'tool_error', message: 'Root', summary: 'Root' },
  }
  expect(rootFailure(steps, 'placement')).toMatchObject({
    stepId: 'macro_placement',
    failure: { blocked_steps: ['placement'] },
  })
})

it.each([
  ['resource.oom_killed', 'tool_crash', 'oom', 'open_params', 'confirmed'],
  ['resource.out_of_memory', 'tool_error', 'oom', 'open_params', 'confirmed'],
  ['step.killed', 'tool_crash', 'killed', 'resume', 'likely'],
  ['timing.unknown_port', 'input_error', 'design_data', 'open_config', 'confirmed'],
  ['step.input_missing', 'input_error', 'design_data', 'open_config', 'confirmed'],
  ['tool.not_found', 'missing_tool', 'tool_error', 'open_logs', 'confirmed'],
  [
    'checklist.prerequisite_blocked',
    'gate_blocked',
    'flow_gate',
    'open_logs',
    'confirmed',
  ],
])('uses ECC classification for %s', (code, kind, category, actionHint, confidence) => {
  const persistedFailure = { code, kind, summary: 'Failed', message: 'Failed' }
  expect(diagnoseFailure({ persistedFailure, logs: 'std::bad_alloc' })).toMatchObject({
    category,
    actionHint,
    confidence,
    inferredFromLog: false,
  })
  expect(
    diagnoseFailure({ persistedFailure: { ...persistedFailure, confidence: 'unknown' } })
      .confidence,
  ).toBe('unknown')
})

it('recognizes PlaceOpt capacity evidence and translates old rerun selectors', () => {
  expect(
    diagnoseFailure({ step: 'cts', logs: 'PlaceOpt utilization 104.5%' }).overflowPct,
  ).toBe(104.5)
  expect(
    diagnoseFailure({
      step: 'routing',
      persistedFailure: {
        kind: 'tool_error',
        message: 'Failed',
        summary: 'Failed',
        recovery_start_step: 'timing_optimization',
      },
    }).recoveryStartStep,
  ).toBe('routing')
})

it('classifies utilization overflow as physical_capacity with localized copy and facts', () => {
  const persistedFailure = {
    code: 'placement.area_or_density_infeasible',
    kind: 'input_error',
    confidence: 'confirmed' as const,
    summary:
      'timing_optimization(sizer) worker reported failure: RuntimeError: utilization 111.82% is larger than the 99.00% limit.',
    message: 'RuntimeError: utilization 111.82% is larger than the 99.00% limit.',
    recovery_start_step: 'pre_floorplan',
    facts: { utilization_pct: 111.82, limit_pct: 99.0 },
    actions: [
      {
        id: 'fork_candidate',
        tier: 'guided' as const,
        label_key: 'diagnostic.action.fork_candidate',
        label_fallback: 'Fork',
        params: { from_step: 'pre_floorplan', params: { 'floorplan.core_util': 0.6 } },
        rerun_from_step: 'pre_floorplan',
        prefer_fork: true,
      },
    ],
  }
  const en = diagnoseFailure({ step: 'timing_optimization', persistedFailure })
  expect(en.category).toBe('physical_capacity')
  expect(en.summary).toContain('111.82%')
  expect(en.rawSummary).toContain('RuntimeError')
  expect(en.suggestions[0]).toContain('fixed outline')
  expect(en.factsChips?.map((c) => c.value)).toContain('111.82%')

  const zh = diagnoseFailure(
    { step: 'timing_optimization', persistedFailure },
    (_enText, zhText) => zhText,
  )
  expect(zh.category).toBe('physical_capacity')
  expect(zh.summary).toContain('标准单元面积超出核心容量上限')
  expect(zh.suggestions[0]).toContain('固定外形')
})

it('ignores trailing Replay unavailable lines and surfaces shell exec not found errors', () => {
  const result = diagnoseFailure({
    step: 'preplace',
    logs: [
      '[ECC] Info logNumber',
      '/stage/bin/Sizer: 3: exec: /missing/Sizer: not found',
      'Replay unavailable for preplace: EDA step failed without a replayable diagnostic',
    ].join('\n'),
  })
  expect(result.summary).toContain('exec: /missing/Sizer: not found')
  expect(result.summary).not.toContain('Replay unavailable')
  expect(result.excerpt.some((line) => line.includes('Replay unavailable'))).toBe(false)
})
