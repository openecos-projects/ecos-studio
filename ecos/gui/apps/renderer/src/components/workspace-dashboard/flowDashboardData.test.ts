import { describe, expect, it } from 'vitest'
import type { ChecklistFinding } from '@ecos-studio/shared'
import { dashboardFlowSteps, stepCheckState } from './flowDashboardData'

function finding(state: string, blocked = false): ChecklistFinding {
  return {
    id: 'check',
    step: 'place',
    title: 'Placement',
    summary: '',
    category: 'gate',
    state,
    blocked,
  }
}

function completion(step: string): ChecklistFinding {
  return { ...finding('warning'), id: `flow.${step}.completed`, step, category: 'flow' }
}

describe('dashboard flow data', () => {
  it('passes clean advisory checks with or without a projected checklist status', () => {
    const steps = dashboardFlowSteps(
      [
        {
          stepId: 'antennaCheck',
          name: 'Antenna Check',
          order: 0,
          state: 'succeeded',
          checklistStatus: 'attention',
        },
        { stepId: 'emir', name: 'EMIR', order: 1, state: 'succeeded' },
        {
          stepId: 'drc',
          name: 'DRC',
          order: 2,
          state: 'succeeded',
          checklistStatus: 'attention',
        },
      ],
      [
        completion('antenna_check'),
        completion('emir'),
        completion('drc'),
        { ...finding(' success '), id: 'emir.report', step: 'emir' },
        { ...finding('ignored'), id: 'emir.optional', step: 'emir' },
      ],
      [],
    )
    expect(steps.map(({ checkState }) => checkState)).toEqual([
      'passed',
      'passed',
      'warning',
    ])
    expect(steps.map(({ checklist }) => checklist[0]?.state)).toEqual([
      'pass',
      'pass',
      'warning',
    ])
  })

  it.each(['antenna_check', 'emir'])('keeps anomalies visible on %s', (stepId) => {
    const step = {
      stepId,
      name: stepId,
      order: 0,
      state: 'succeeded',
      checklistStatus: 'attention',
    } as const
    const report = {
      ...completion(stepId),
      id: `artifact.${stepId}.report`,
      category: 'report',
      state: 'unavailable',
    }
    expect(dashboardFlowSteps([step], [completion(stepId), report], [])[0]).toMatchObject(
      { checkState: 'warning', checklist: [completion(stepId), report] },
    )
    expect(
      dashboardFlowSteps([step], [{ ...report, state: 'failed', blocked: true }], [])[0]
        ?.checkState,
    ).toBe('blocked')
    expect(
      dashboardFlowSteps([{ ...step, state: 'failed' }], [completion(stepId)], [])[0]
        ?.checkState,
    ).toBe('warning')
    expect(
      dashboardFlowSteps(
        [{ ...step, state: 'cancelled', checklistStatus: undefined }],
        [],
        [],
      )[0],
    ).toMatchObject({ status: 'cancelled', checkState: 'unavailable' })
  })

  it('keeps execution, checklist and missing resource states independent', () => {
    const steps = dashboardFlowSteps(
      [
        { stepId: 'sta', name: 'STA', order: 2, state: 'succeeded' },
        {
          stepId: 'place',
          name: 'Place',
          order: 1,
          state: 'running',
          runtimeSeconds: 65.5,
          peakMemoryMb: 1024,
        },
      ],
      [finding('failed', true)],
      [],
    )
    expect(steps.map((step) => step.id)).toEqual(['place', 'sta'])
    expect(steps[0]).toMatchObject({
      status: 'running',
      checkState: 'blocked',
      runtime: '00:01:05.5',
      peakMemoryMb: 1024,
    })
    expect(steps[1]).toMatchObject({
      status: 'succeeded',
      checkState: 'unavailable',
      runtime: '',
      peakMemoryMb: null,
      thumbnail: null,
      macroPlacementSource: null,
    })
  })

  it('offers preFloorplan geometry as the macro-placement fallback before its own run', () => {
    const steps = dashboardFlowSteps(
      [
        { stepId: 'preFloorplan', name: 'Pre Floorplan', order: 0, state: 'succeeded' },
        {
          stepId: 'macroPlacement',
          name: 'Macro Placement',
          order: 1,
          state: 'not-started',
        },
      ],
      [],
      [
        {
          id: 'preFloorplan-image',
          kind: 'layout',
          label: 'Pre Floorplan',
          step: 'preFloorplan',
          url: 'blob:preFloorplan',
          hasGeometry: true,
          availability: 'available',
          reason: null,
        },
      ],
    )

    expect(steps[0]).toMatchObject({
      id: 'preFloorplan',
      thumbnail: { id: 'preFloorplan-image' },
      macroPlacementSource: null,
    })
    expect(steps[1]).toMatchObject({
      id: 'macroPlacement',
      status: 'queued',
      thumbnail: null,
      macroPlacementSource: { id: 'preFloorplan-image' },
    })
  })

  it.each([
    [[], 'unavailable'],
    [[finding('pass')], 'passed'],
    [[finding('warning')], 'warning'],
    [[finding('failed', false)], 'warning'],
    [[finding('failed', true)], 'blocked'],
    [[finding(' BLOCKED ')], 'blocked'],
    [[finding('success'), finding('ignored')], 'passed'],
    [[finding('error'), finding('unknown')], 'unavailable'],
    [[finding('pass', true)], 'blocked'],
    [[finding('pass'), finding('unknown')], 'unavailable'],
  ])(
    'does not infer checklist success from missing or unknown evidence',
    (findings, expected) => {
      expect(stepCheckState(findings as ChecklistFinding[])).toBe(expected)
    },
  )

  it('matches checklist and layout by canonical step identity, not list position', () => {
    const steps = dashboardFlowSteps(
      [{ stepId: 'place', name: 'place', order: 0, state: 'succeeded' }],
      [finding('pass')],
      [
        {
          id: 'place-image',
          kind: 'layout',
          label: 'Place',
          step: 'place',
          url: 'blob:place',
          hasGeometry: true,
          availability: 'available',
          reason: null,
        },
      ],
    )
    expect(steps[0]).toMatchObject({
      checkState: 'passed',
      thumbnail: { id: 'place-image' },
    })
  })
})
