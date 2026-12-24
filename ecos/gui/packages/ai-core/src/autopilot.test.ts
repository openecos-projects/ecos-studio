import { describe, expect, it } from 'vitest'
import {
  autopilotStatusLabel,
  computeAutopilotStageProgress,
  isHardenStep,
  isPostRouteSignoffStep,
  normalizeAutopilotStepToken,
  resolveAutopilotDisplayStage as stage,
  resolveAutopilotDisplayStatusLabel as label,
} from './index.js'

const first = { status: 'running_first_pass', currentStage: 'first_pass' } as const
const repairing = { status: 'repairing', currentStage: 'repair', repairRound: 1 } as const

describe('ECC display stages', () => {
  it.each([
    'lvs',
    'DRC',
    'antennaCheck',
    'postRouteLec',
    'Post-route LEC',
    'RCX',
    '17_sta_ecc',
    'STA',
    'powerAnalysis',
    'emir',
  ])('recognizes signoff at %s', (activeStep) => {
    expect(isPostRouteSignoffStep(activeStep)).toBe(true)
    expect(isHardenStep(activeStep)).toBe(false)
    expect(stage(first, { activeStep })).toBe('repair')
    expect(
      stage(first, { flowSteps: [{ stepId: '17', name: activeStep, state: 'running' }] }),
    ).toBe('repair')
  })
  it.each([
    '21_harden_ecc',
    'Harden',
    'chip_finish',
    'dummy_fill',
    'gds_drc',
    'density_check',
    'gds_antenna',
    'gds_lvs',
  ])('advances first pass and repair at %s', (activeStep) => {
    expect(isPostRouteSignoffStep(activeStep)).toBe(false)
    expect(isHardenStep(activeStep)).toBe(true)
    for (const run of [first, repairing]) {
      expect(stage(run, { activeStep })).toBe('harden')
      expect(label(run, 'harden')).toBe('终版出图与打包中')
    }
  })
  it('keeps unrelated, paused, and earlier steps in their orchestration stages', () => {
    expect(normalizeAutopilotStepToken(' 17_STA_ECC ')).toBe('sta')
    expect(normalizeAutopilotStepToken(null)).toBe('')
    expect(stage(repairing, { activeStep: 'placement' })).toBe('repair')
    expect(stage(first, { activeStep: 'pre_route_sta' })).toBe('first_pass')
    expect(
      stage({ status: 'scouting', currentStage: 'scout' }, { activeStep: 'sta' }),
    ).toBe('scout')
    for (const status of [
      'awaiting_decision',
      'awaiting_credentials',
      'cancelled',
      'stopped_budget',
    ] as const)
      expect(stage({ ...first, status }, { activeStep: 'harden' })).toBe('first_pass')
    expect(stage({ ...first, status: 'succeeded' })).toBe('delivery')
  })
  it('retains the last reached stage through diagnosis, ignoring unrun steps', () => {
    const session = { ...first, status: 'diagnosing' } as const
    const flowSteps = [
      { stepId: 'sta', state: 'succeeded' },
      { name: 'Harden', state: 'pending' },
    ]
    expect(stage(session, { flowSteps })).toBe('repair')
    expect(
      stage(session, { flowSteps, lastJobStep: 'harden', lastJobSucceeded: false }),
    ).toBe('repair')
    expect(stage(session, { lastJobStep: 'harden', lastJobSucceeded: true })).toBe(
      'harden',
    )
    expect(stage(session, { lastJobStep: 'emir' })).toBe('repair')
    flowSteps[1].state = 'succeeded'
    expect(stage(session, { flowSteps })).toBe('harden')
  })
  it.each(['failed', 'blocked'])('locates the %s step', (state) => {
    const session = { ...first, status: 'failed' } as const
    expect(stage(session, { flowSteps: [{ state, stepId: 'STA' }] })).toBe('repair')
    expect(stage(session, { lastJobStep: 'chip_finish' })).toBe('harden')
    expect(
      computeAutopilotStageProgress(session, {
        flowSteps: [{ state, name: 'gds_drc' }],
      })[4].status,
    ).toBe('failed')
  })
  it('distinguishes clean first-pass checks from real repairs', () => {
    expect(computeAutopilotStageProgress(first)[2].status).toBe('active')
    expect(
      computeAutopilotStageProgress(first, { activeStep: 'STA' })[3].stateLabel,
    ).toBe('签核检查中')
    expect(
      computeAutopilotStageProgress(first, { activeStep: 'harden' })[3].stateLabel,
    ).toBe('签核通过')
    expect(
      computeAutopilotStageProgress(repairing, { activeStep: 'harden' })[3].stateLabel,
    ).toBeUndefined()
    expect(label(first, undefined, { activeStep: 'STA' })).toBe('签核检查中')
    expect(label(repairing, 'repair')).toBe(autopilotStatusLabel('repairing'))
  })
})
