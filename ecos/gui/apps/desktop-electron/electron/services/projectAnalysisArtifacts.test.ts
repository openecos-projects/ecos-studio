import { describe, expect, it } from 'vitest'
import type { EccEngineeringAnalysisArtifactRef } from '@ecos-studio/shared'
import {
  projectAnalysisArtifactStatuses,
  projectStepSummaryArtifactRefs,
} from './projectAnalysisArtifacts'

function artifact(
  stepId: string,
  kind: string,
  reference: string,
  availability: 'available' | 'missing' = 'available',
  required?: boolean,
): EccEngineeringAnalysisArtifactRef {
  return {
    artifactId: `${stepId}-${kind}`,
    availability,
    kind,
    name: reference.split('/').at(-1) ?? reference,
    reference,
    ...(required === undefined ? {} : { required }),
    stepId,
  }
}

describe('projectAnalysisArtifacts', () => {
  it('resolves grouped Floor artifacts per kind instead of requiring one producer', () => {
    const artifacts = [
      artifact(
        'postFloorplan',
        'qor_metrics',
        'postFloorplan_ecc/analysis/qor_metrics.json',
      ),
      artifact(
        'preFloorplan',
        'qor_summary',
        'preFloorplan_ecc/analysis/qor_summary.json',
      ),
    ]

    expect(projectAnalysisArtifactStatuses(artifacts)?.Floor).toEqual({
      artifactStatus: 'available',
      hotspotArtifactStatus: 'missing',
      hotspotRequired: false,
      summaryArtifactStatus: 'available',
    })
    expect(projectStepSummaryArtifactRefs(artifacts)).toContainEqual({
      reference: 'preFloorplan_ecc/analysis/qor_summary.json',
      step: 'Floor',
    })
  })

  it.each([
    ['placement', '05_placement_placeopt', 'Place'],
    ['cts', '06_cts_placeopt', 'CTS'],
    ['routing', '07_routing_placeopt', 'Route'],
    ['diff_opt', '07_diff_opt_dreamplace', 'Place'],
    ['diff_sizing', '08_diff_sizing_dreamplace', 'Place'],
    ['legalization', '10_legalization_dreamplace', 'Legal'],
    ['timing_optimization', '11_timing_optimization_sizer', 'Timing Opt'],
  ])('retains the recorded summary path for %s', (id, directory, step) => {
    const reference = directory + '/analysis/qor_summary.json'
    const artifacts = [artifact(id, 'qor_summary', reference)]
    expect(projectStepSummaryArtifactRefs(artifacts)).toEqual([{ reference, step }])
    expect(projectAnalysisArtifactStatuses(artifacts)).toMatchObject({
      [step]: { summaryArtifactStatus: 'available' },
    })
  })

  it('keeps an unavailable preferred artifact from masking a later available producer', () => {
    const artifacts = [
      artifact(
        'place',
        'qor_summary',
        '06_placement_dreamplace/analysis/qor_summary.json',
        'missing',
      ),
      artifact('preplace', 'qor_summary', 'preplace_sizer/analysis/qor_summary.json'),
    ]

    expect(projectAnalysisArtifactStatuses(artifacts)?.Place?.summaryArtifactStatus).toBe(
      'available',
    )
  })

  it('uses the ECC artifact requirement instead of the local step policy', () => {
    const artifacts = [
      artifact('Synthesis', 'qor_metrics', 'Synthesis_yosys/analysis/qor_metrics.json'),
      artifact('Synthesis', 'qor_summary', 'Synthesis_yosys/analysis/qor_summary.json'),
      artifact(
        'Synthesis',
        'qor_hotspots',
        'Synthesis_yosys/analysis/qor_hotspots.json',
        'missing',
        true,
      ),
    ]

    expect(projectAnalysisArtifactStatuses(artifacts)?.Synth?.hotspotRequired).toBe(true)
  })
})
