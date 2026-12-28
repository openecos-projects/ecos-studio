import { describe, expect, it } from 'vitest'
import {
  autopilotStatusLabel,
  computeAutopilotStageProgress,
  isFillerStep,
  isHardenStep,
  isPhysicalImplementationStep,
  isPostFillerSignoffStep,
  isPostRouteSignoffStep,
  normalizeAutopilotStepToken,
  resolveAutopilotDisplayStage as stage,
  resolveAutopilotDisplayStatusLabel as label,
} from './index.js'

const filler = { stepId: '08_filler_ecc', state: 'Success' }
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
    expect(stage(first, { activeStep })).toBe('first_pass')
    expect(stage(first, { activeStep, flowSteps: [filler] })).toBe('repair')
    expect(
      stage(first, {
        flowSteps: [filler, { stepId: '17', name: activeStep, state: 'running' }],
      }),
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
      filler,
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
    expect(stage(session, { lastJobStep: 'emir', flowSteps: [filler] })).toBe('repair')
    flowSteps[2].state = 'succeeded'
    expect(stage(session, { flowSteps })).toBe('harden')
  })
  it.each(['failed', 'blocked'])('locates the %s step', (state) => {
    const session = { ...first, status: 'failed' } as const
    expect(stage(session, { flowSteps: [filler, { state, stepId: 'STA' }] })).toBe(
      'repair',
    )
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
      computeAutopilotStageProgress(first, { activeStep: 'STA', flowSteps: [filler] })[3]
        .stateLabel,
    ).toBe('签核检查中')
    expect(
      computeAutopilotStageProgress(first, { activeStep: 'harden' })[3].stateLabel,
    ).toBe('签核通过')
    expect(
      computeAutopilotStageProgress(repairing, { activeStep: 'harden' })[3].stateLabel,
    ).toBeUndefined()
    expect(label(first, undefined, { activeStep: 'STA', flowSteps: [filler] })).toBe(
      '签核检查中',
    )
    expect(label(repairing, 'repair')).toBe(autopilotStatusLabel('repairing'))
  })
})

describe('post-filler boundary', () => {
  const completed = { stepId: '13_filler_ecc', state: 'Success' }
  const blocked = ['lvs', 'drc', 'sta', 'harden'].map((name) => ({
    name,
    state: 'blocked',
  }))

  it.each([
    ['place', 'placement'],
    ['route', 'routing'],
    ['timing_opt', 'timing_optimization'],
    ['legal', 'legalization'],
    ['antenna', 'antenna_check'],
    ['postlec', 'post_route_lec'],
    ['macro', 'macro_placement'],
    ['macroplace', 'macro_placement'],
    ['01_synthesis_yosys', 'synthesis'],
    ['02_lec_yosys_lec', 'lec'],
    ['03_macro_placement_placeopt', 'macro_placement'],
    ['05_placement_placeopt', 'placement'],
    ['06_cts_placeopt', 'cts'],
    ['07_routing_placeopt', 'routing'],
    ['06_placement_dreamplace', 'placement'],
    ['11_timing_optimization_sizer', 'timing_optimization'],
    ['pre_route_sta_opensta', 'pre_route_sta'],
    ['lvs_netgen', 'lvs'],
    ['drc_magic', 'drc'],
    ['17_post_route_lec_kepler_formal', 'post_route_lec'],
    ['23_chip_finish_klayout', 'chip_finish'],
  ])('normalizes %s to %s', (raw, token) => {
    expect(normalizeAutopilotStepToken(raw)).toBe(token)
  })

  it.each([
    'synthesis',
    'lec',
    'lec@routing',
    'pre_floorplan',
    'init_floorplan',
    'floorplan',
    'macro_placement',
    'post_floorplan',
    '05_placement_placeopt',
    '06_cts_placeopt',
    '07_routing_placeopt',
    '08_filler_ecc',
    'preplace',
    'placement',
    'global_placement',
    'detail_placement',
    'diff_opt',
    'diff_sizing',
    'cts',
    'legalization',
    'timing_optimization',
    'routing',
    'global_route',
    'detail_route',
    'pdn',
    'pre_route_sta',
    'filler',
    '13_filler_ecc',
  ])('keeps %s in physical implementation through failure', (stepId) => {
    expect(isPhysicalImplementationStep(stepId)).toBe(true)
    expect(isPostFillerSignoffStep(stepId)).toBe(false)
    for (const state of ['running', 'failed', 'blocked']) {
      const running = state === 'running'
      const progress = computeAutopilotStageProgress(
        {
          currentStage: 'repair',
          status: running ? 'running_first_pass' : 'failed',
          repairRound: 0,
        },
        { flowSteps: [{ stepId, state }, ...blocked], lastJobStep: 'harden' },
      )
      expect(progress[2]).toMatchObject({
        label: '布局布线',
        status: running ? 'active' : 'failed',
      })
      expect(progress[3]).toMatchObject({ label: '智能签核修复', status: 'pending' })
    }
  })

  it.each([
    'pending',
    'not-started',
    'active',
    'Ongoing',
    'running',
    'failed',
    'blocked',
  ])('ignores stale signoff and packaging while any filler is %s', (state) => {
    const flowSteps = [
      completed,
      { name: 'Filler', state },
      { name: 'sta', state: 'running' },
    ]
    for (const status of ['running_first_pass', 'diagnosing'] as const)
      expect(
        stage({ status, currentStage: 'repair' }, { flowSteps, activeStep: 'harden' }),
      ).toBe('first_pass')
  })

  it.each(['first_pass', 'repair'] as const)(
    'attributes a filler failure to first pass from %s',
    (currentStage) => {
      const session = { status: 'failed', currentStage, repairRound: 0 } as const
      const flowSteps = [{ name: 'filler', state: 'Failed' }, ...blocked]
      expect(stage(session, { flowSteps, lastJobStep: 'sta' })).toBe('first_pass')
      expect(stage(session, { lastJobStep: '13_filler_ecc' })).toBe('first_pass')
      expect(stage({ ...session, repairRound: 1 }, { flowSteps })).toBe('repair')
    },
  )

  it.each(['09_lvs_ecc', '14_sta_ecc'])(
    'opens repair only after PlaceOpt filler completes before %s',
    (name) => {
      const physical = [
        '05_placement_placeopt',
        '06_cts_placeopt',
        '07_routing_placeopt',
      ].map((name) => ({ name, state: 'Success' }))
      const check = { name, state: 'running' }
      for (const state of ['pending', 'running', 'skipped', 'failed']) {
        expect(
          stage(first, {
            activeStep: name,
            flowSteps: [...physical, { ...filler, state }, check],
          }),
        ).toBe('first_pass')
      }
      expect(stage(first, { activeStep: name, flowSteps: [...physical, check] })).toBe(
        'first_pass',
      )
      expect(
        stage(first, { activeStep: name, flowSteps: [...physical, filler, check] }),
      ).toBe('repair')
    },
  )

  it('keeps pre-filler diagnosis in the original round', () => {
    const session = { status: 'diagnosing', currentStage: 'repair' } as const
    const flowSteps = [{ name: 'routing', state: 'failed' }, ...blocked]
    expect(stage(session, { flowSteps })).toBe('first_pass')
    expect(stage(session, { lastJobStep: 'routing' })).toBe('first_pass')
    expect(stage({ ...session, repairRound: 1 }, { flowSteps })).toBe('repair')
    expect(stage(session, { flowSteps: [completed], lastJobStep: 'filler' })).toBe(
      'repair',
    )
  })

  it('starts checks in the gap after filler only if downstream work is scheduled', () => {
    expect(isFillerStep(completed.stepId)).toBe(true)
    const options = {
      activeStep: 'filler',
      flowSteps: [completed, { stepId: 'lvs', state: 'not-started' }],
    }
    const progress = computeAutopilotStageProgress(first, options)
    expect(progress[2].status).toBe('done')
    expect(progress[3]).toMatchObject({ status: 'active', stateLabel: '签核检查中' })
    expect(
      stage(first, { flowSteps: [completed, { name: 'harden', state: 'pending' }] }),
    ).toBe('repair')
    expect(
      stage(first, { flowSteps: [completed, { name: 'lvs', state: 'Skipped' }] }),
    ).toBe('first_pass')
  })

  it.each([
    'lvs',
    'drc',
    'antenna_check',
    'post_route_lec',
    '17_post_route_lec_kepler_formal',
    'rcx',
    'sta',
    'power_analysis',
    'emir',
  ])('starts signoff at %s after filler', (name) => {
    expect(isPostFillerSignoffStep(name)).toBe(true)
    expect(isPostRouteSignoffStep(name)).toBe(true)
    const progress = computeAutopilotStageProgress(first, {
      activeStep: 'filler',
      flowSteps: [completed, { name, state: 'running' }],
    })
    expect(progress[2].status).toBe('done')
    expect(progress[3]).toMatchObject({ status: 'active', stateLabel: '签核检查中' })
  })

  it('requires a completed filler and ignores downstream blocks after a signoff failure', () => {
    expect(
      stage(first, {
        flowSteps: [
          { name: 'filler', state: ' Skipped ' },
          { name: 'sta', state: 'running' },
        ],
      }),
    ).toBe('first_pass')
    const progress = computeAutopilotStageProgress(
      { ...first, status: 'failed' },
      {
        flowSteps: [
          completed,
          { name: 'sta', state: 'failed' },
          { name: 'harden', state: 'blocked' },
        ],
        lastJobStep: 'harden',
      },
    )
    expect(progress.slice(2, 5).map((item) => item.status)).toEqual([
      'done',
      'failed',
      'pending',
    ])
  })

  it.each([
    'harden',
    '23_chip_finish_klayout',
    '24_dummy_fill_klayout',
    '25_gds_drc_klayout',
    '26_density_check_klayout',
    '27_gds_antenna_klayout',
    '28_gds_lvs_klayout',
  ])('marks clean signoff complete at %s', (stepId) => {
    const options = { flowSteps: [completed, { stepId, state: 'running' }] }
    const progress = computeAutopilotStageProgress(first, options)
    expect(progress[2].status).toBe('done')
    expect(progress[3]).toMatchObject({ status: 'done', stateLabel: '签核通过' })
    expect(progress[4].status).toBe('active')
    expect(label(first, undefined, options)).toBe('终版出图与打包中')
  })

  it.each(['placement', 'routing', 'filler'])(
    'stays in repair during a rerun of %s',
    (name) => {
      const flowSteps = [
        { name, state: 'running' },
        { name: 'harden', state: 'running' },
      ]
      expect(stage(repairing, { flowSteps, activeStep: 'harden' })).toBe('repair')
      expect(stage({ ...first, status: 'repairing' }, { activeStep: name })).toBe(
        'repair',
      )
    },
  )
})
