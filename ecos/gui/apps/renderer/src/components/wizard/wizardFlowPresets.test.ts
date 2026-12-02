import { describe, expect, it } from 'vitest'
import {
  clockFrequencyMhz,
  clockPeriodNs,
  flowStepsBetween,
  initialFlowScope,
  presetFlowRange,
  workspaceUtilizationHint,
} from './wizardFlowPresets'

describe('wizard flow presets', () => {
  const steps = ['Synthesis', 'lec', 'preFloorplan', 'route', 'sta', 'Harden']

  it('uses the discovered order for full and quick prototype ranges', () => {
    expect(presetFlowRange('full', steps, 'sta', () => false, true)).toEqual({
      start: 'Synthesis',
      end: 'Harden',
    })
    expect(
      presetFlowRange('quick', steps, 'sta', (name) => name === 'Synthesis', true),
    ).toEqual({
      start: 'lec',
      end: 'route',
    })
    expect(presetFlowRange('quick', steps, 'sta', () => false, false)).toBeNull()
    expect(
      presetFlowRange('quick', ['Synthesis', 'sta'], 'Synthesis', () => false, true),
    ).toBeNull()
    expect(presetFlowRange('full', steps, 'preFloorplan', () => false, false)).toEqual({
      start: 'preFloorplan',
      end: 'Harden',
    })
  })

  it('restores custom ranges and rejects reversed or unknown boundaries', () => {
    expect(initialFlowScope('Synthesis', 'Harden', false)).toBe('full')
    expect(initialFlowScope('route', 'Harden', false)).toBe('custom')
    expect(initialFlowScope('Synthesis', 'Harden', true)).toBe('custom')
    expect(flowStepsBetween(steps, 'preFloorplan', 'sta')).toEqual([
      'preFloorplan',
      'route',
      'sta',
    ])
    expect(flowStepsBetween(steps, 'sta', 'preFloorplan')).toEqual([])
    expect(flowStepsBetween(steps, 'unknown', 'sta')).toEqual([])
  })

  it('converts clock units and flags outlying die settings', () => {
    expect(clockPeriodNs(400)).toBe(2.5)
    expect(clockFrequencyMhz(2.5)).toBe(400)
    expect(clockPeriodNs(0)).toBe('')
    expect(clockFrequencyMhz('')).toBe(0)
    expect(workspaceUtilizationHint('width_height', 0.5, 100, 0)).toBeTruthy()
    expect(workspaceUtilizationHint('utilization_margin', 0.75, 0, 0)).toContain('70%')
    expect(workspaceUtilizationHint('utilization_margin', 0.05, 0, 0)).toContain('10%')
    expect(workspaceUtilizationHint('utilization_margin', 0.5, 0, 0)).toBe('')
  })
})
