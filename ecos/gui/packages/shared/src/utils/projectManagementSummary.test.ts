import { describe, expect, it } from 'vitest'
import {
  legacyProjectManagementWorkspaceStepAnalysisSpecs,
  projectManagementFrontendWorkspaceStepAnalysisSpecs,
  projectManagementFrontendWorkspaceSummaryPaths,
  projectManagementStaTimingIssuesPath,
  projectManagementWorkspaceStepAnalysisSpecs,
} from './projectManagementSummary'

describe('project management analysis paths', () => {
  it('keeps frontend reports separate from backend timing issues', () => {
    expect(projectManagementFrontendWorkspaceStepAnalysisSpecs).toHaveLength(5)
    expect(projectManagementFrontendWorkspaceSummaryPaths).toHaveLength(21)
    expect(new Set(projectManagementFrontendWorkspaceSummaryPaths).size).toBe(21)
    expect(projectManagementFrontendWorkspaceSummaryPaths).toContain('home/flow.json')
    expect(projectManagementFrontendWorkspaceSummaryPaths).not.toContain(
      projectManagementStaTimingIssuesPath,
    )
  })

  it('defines the canonical backend analysis steps and paths', () => {
    expect(projectManagementWorkspaceStepAnalysisSpecs).toHaveLength(12)
    expect(projectManagementWorkspaceStepAnalysisSpecs.map((spec) => spec.step)).toEqual([
      'Synth',
      'Floor',
      'Place',
      'CTS',
      'Route',
      'Filler',
      'LVS',
      'DRC',
      'RCX',
      'STA',
      'Power Analysis',
      'Harden',
    ])
    expect(
      projectManagementWorkspaceStepAnalysisSpecs.find((spec) => spec.step === 'LVS'),
    ).toMatchObject({
      eccStepIds: ['lvs'],
      metricsPath: '09_lvs_ecc/analysis/qor_metrics.json',
      summaryPath: '09_lvs_ecc/analysis/qor_summary.json',
    })
    expect(
      projectManagementWorkspaceStepAnalysisSpecs.find((spec) => spec.step === 'Floor'),
    ).toMatchObject({
      eccStepIds: ['postFloorplan', 'preFloorplan', 'macroPlacement'],
      metricsPath: '04_post_floorplan_ecc/analysis/qor_metrics.json',
    })
    expect(
      projectManagementWorkspaceStepAnalysisSpecs.find((spec) => spec.step === 'Place'),
    ).toMatchObject({
      eccStepIds: ['place'],
      metricsPath: '05_placement_placeopt/analysis/qor_metrics.json',
    })
    expect(
      legacyProjectManagementWorkspaceStepAnalysisSpecs.find(
        (spec) => spec.step === 'Timing Opt',
      ),
    ).toMatchObject({
      metricsPath: '11_timing_optimization_sizer/analysis/qor_metrics.json',
    })
    expect(
      legacyProjectManagementWorkspaceStepAnalysisSpecs.find(
        (spec) => spec.step === 'Route',
      )?.metricsPath,
    ).toBe('12_routing_ecc/analysis/qor_metrics.json')
  })
})
