import { describe, expect, it } from 'vitest'
import { buildWorkspaceJourney, engineeringStage } from './workspaceJourney'

describe('workspace journey', () => {
  it('maps ECC lanes across canonical and persisted identifiers', () => {
    expect(
      [
        'Synthesis',
        'pre_floorplan',
        'macroPlacement',
        'CTS',
        'postRouteLec',
        'power_analysis',
        'Harden',
      ].map(engineeringStage),
    ).toEqual([
      'synthesis',
      'synthesis',
      'physical',
      'physical',
      'verification',
      'verification',
      'delivery',
    ])
  })
  it('marks the manual macro gate after successful pre-floorplan', () => {
    const steps = [
      { id: 'preFloorplan', state: 'succeeded' },
      { id: 'macro_placement', state: 'blocked' },
    ]
    expect(buildWorkspaceJourney(steps, { configured: true })).toMatchObject({
      state: 'awaiting_manual_macros',
      awaitingMacros: true,
      completed: 1,
      total: 2,
    })
    expect(
      buildWorkspaceJourney(steps, { configured: true, manualMacros: false }).state,
    ).toBe('ready_to_run')
    expect(buildWorkspaceJourney(steps, { running: true }).state).toBe('running')

    const failedMacro = [
      { id: 'pre_floorplan', state: 'succeeded' },
      { id: 'macro_placement', state: 'failed' },
    ]
    expect(
      buildWorkspaceJourney(failedMacro, {
        configured: true,
        manualMacros: true,
        manualMacroBlocked: true,
      }),
    ).toMatchObject({
      state: 'awaiting_manual_macros',
      awaitingMacros: true,
    })
    expect(
      buildWorkspaceJourney(failedMacro, {
        configured: true,
        manualMacros: false,
        manualMacroBlocked: false,
      }),
    ).toMatchObject({
      state: 'failed',
      awaitingMacros: false,
    })
  })
  it('distinguishes running, failed, finished, and unconfigured flows', () => {
    expect(buildWorkspaceJourney([]).stages[0]).toEqual({
      id: 'configReady',
      state: 'active',
    })
    expect(buildWorkspaceJourney([{ id: 'sta', state: 'running' }]).state).toBe('running')
    expect(buildWorkspaceJourney([{ id: 'sta', state: 'failed' }]).state).toBe('failed')
    expect(
      buildWorkspaceJourney([
        { id: 'drc', state: 'warning' },
        { id: 'Harden', state: 'skipped' },
      ]).state,
    ).toBe('finished')
    expect(buildWorkspaceJourney([{ id: 'place', state: 'cancelled' }]).state).toBe(
      'ready_to_run',
    )
  })
})
