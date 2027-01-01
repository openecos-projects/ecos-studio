import {
  validateEngineeringSnapshot,
  type EccEngineeringMetric,
} from '@ecos-studio/shared'
import { describe, expect, it } from 'vitest'
import { artifactDescriptor, workspaceStepDetail } from './backendWorkspaceDetail'
import { checklistSection, flowSection } from './backendWorkspaceOverviewProjection'

describe('workspaceStepDetail', () => {
  const steps = ['placement', 'cts', 'routing']

  function metric(
    id: string,
    group: string,
    scope: string,
    source: EccEngineeringMetric['source'] = {},
  ): EccEngineeringMetric {
    return {
      id,
      display_name: id,
      value: 1,
      category: group === 'runtime' ? 'runtime' : 'timing',
      direction: 'trend_only',
      scope,
      corner: null,
      analysis_group: group,
      rating: { gate: false, score: false, trend: true },
      project_role: 'trend',
      step_role: 'secondary',
      confidence: 'medium',
      source,
    }
  }

  function detailMetrics(step: string, metrics: EccEngineeringMetric[]) {
    const snapshot = validateEngineeringSnapshot({
      schemaVersion: 6,
      workspaceId: 'gcd',
      workspaceRevision: 1,
      cause: 'flow_step.success',
      parameters: {},
      flow: { steps: steps.map((name) => ({ name, state: 'Success' })) },
      checklist: { items: [] },
      signoffAssessment: { groups: [], risks: [], status: 'ready' },
      hotspotPreview: { hotspotCount: 0, hotspots: [], hotspotsTruncated: false },
      timingPreview: { issueCount: 0, issues: [], issuesTruncated: false },
      artifacts: [],
      metrics,
    })
    if (!snapshot.ok) throw new Error(snapshot.issue.code)
    expect(snapshot.sections.metrics.status).toBe('ready')
    const flow = flowSection(snapshot)
    const checklist = checklistSection(snapshot, flow)
    const detail = workspaceStepDetail(snapshot, step, flow, checklist, null)
    if (detail.status !== 'ready') throw new Error(`Missing detail for ${step}`)
    return detail.data.analysis.metrics
  }

  function placeopt(source: EccEngineeringMetric['source'], preDr = false) {
    const id = preDr ? 'placeopt_pre_dr_hold_tns_ns' : 'placeopt_setup_wns_ns'
    const scope = preDr ? 'placeopt_pre_dr' : 'placeopt_optimization'
    return metric(id, 'placeopt_optimization', scope, {
      selector: `/placeopt/${id}`,
      ...source,
    })
  }

  it.each(steps)('isolates %s step, runtime and PlaceOpt metrics', (step) => {
    const byStep = steps.map((name) => {
      const source = { kind: 'feature', path: `feature/${name}.step.json` }
      return [
        metric('wns', `${name}_metrics`, name),
        metric('runtime_seconds', 'runtime', `${name}_execution`),
        placeopt(source, name === 'routing'),
      ]
    })
    expect(detailMetrics(step, byStep.flat())).toEqual(byStep[steps.indexOf(step)])
  })

  it('normalizes case, whitespace and backslashes in PlaceOpt feature paths', () => {
    const result = placeopt({ kind: 'feature', path: '  FEATURE\\CTS.step.JSON  ' })
    expect(detailMetrics('cts', [result])).toEqual([result])
  })

  it.each(steps)('excludes malformed PlaceOpt sources from %s', (step) => {
    const sources = [
      { kind: 'report', path: 'feature/cts.step.json' },
      { kind: 'feature' },
      { kind: 'feature', path: 42 },
      { kind: 'feature', path: '../cts.step.json' },
      { kind: 'feature', path: 'feature/sub/cts.step.json' },
      { kind: 'feature', path: 'feature/cts.db.json' },
    ]
    const metrics = sources.map((source) => placeopt(source))
    expect(detailMetrics(step, metrics)).toEqual([])
  })
})

describe('artifactDescriptor', () => {
  it('forwards the ECC materialization capability without exposing the marker path', () => {
    const descriptor = artifactDescriptor({
      artifactId: 'layout-drc',
      availability: 'available',
      kind: 'layout_geometry',
      name: 'headless.json',
      reference: 'drc_ecc/output/geometry/headless.json',
      stepId: 'drc',
      materializable: true,
    })
    expect(descriptor.materializable).toBe(true)
    expect(descriptor).not.toHaveProperty('reference')
  })

  it('exposes a timing corner without exposing the workspace-relative path', () => {
    const descriptor = artifactDescriptor({
      artifactId: 'timing-paths-sta',
      availability: 'available',
      kind: 'timing_paths',
      name: 'MAX_125/RCworst/timing_paths.json',
      reference: 'sta_ecc/feature/MAX_125/RCworst/timing_paths.json',
      stepId: 'sta',
    })

    expect(descriptor).toEqual({
      artifactId: 'timing-paths-sta',
      availability: 'available',
      kind: 'timing_paths',
      name: 'MAX_125/RCworst/timing_paths.json',
      stepId: 'sta',
      timingCorner: 'MAX_125/RCworst',
    })
    expect(descriptor).not.toHaveProperty('reference')
  })
})
