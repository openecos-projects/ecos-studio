import { isLegacyFlowStep } from './flowStepRegistry.ts'
import {
  eccStepAnalysisPaths,
  legacyDirectoryRecords,
  eccStaTimingIssuesPath,
} from '../contracts/eccStepDirectories.ts'

/**
 * Backend (RTL-to-GDS) analysis-artifact locations for one canonical step.
 *
 * `metricsPath`/`summaryPath`/`hotspotsPath` are the canonical full-flow
 * spellings of the primary ECC step's `analysis` trio (derived from the shared
 * step-directory vocabulary). Consumers that already hold `home/flow.json`
 * should resolve through `eccStepAnalysisPaths(step, flowSteps)` instead: the
 * step directory a workspace records always wins.
 */
interface ProjectManagementStepAnalysisSpec {
  readonly step: string
  /** ECC flow step ids that can publish this canonical step's artifacts. */
  readonly eccStepIds: readonly string[]
  readonly metricsPath: string
  readonly summaryPath: string
  readonly hotspotsPath: string
}

function stepAnalysisSpec(
  step: string,
  eccStepIds: readonly string[],
): ProjectManagementStepAnalysisSpec {
  return { step, eccStepIds, ...eccStepAnalysisPaths(eccStepIds[0]) }
}

const allAnalysisSpecs: readonly ProjectManagementStepAnalysisSpec[] = [
  stepAnalysisSpec('Synth', ['Synthesis']),
  stepAnalysisSpec('Floor', ['postFloorplan', 'preFloorplan', 'macroPlacement']),
  stepAnalysisSpec('Place', ['place', 'preplace', 'diff_sizing']),
  stepAnalysisSpec('CTS', ['CTS']),
  stepAnalysisSpec('Legal', ['legalization']),
  stepAnalysisSpec('Timing Opt', ['Timing optimization']),
  stepAnalysisSpec('Route', ['route']),
  stepAnalysisSpec('Filler', ['filler']),
  stepAnalysisSpec('LVS', ['lvs']),
  stepAnalysisSpec('DRC', ['drc']),
  stepAnalysisSpec('RCX', ['RCX']),
  stepAnalysisSpec('STA', ['sta']),
  stepAnalysisSpec('Power Analysis', ['powerAnalysis']),
  stepAnalysisSpec('Harden', ['Harden']),
]

export const legacyProjectManagementWorkspaceStepAnalysisSpecs: readonly ProjectManagementStepAnalysisSpec[] =
  allAnalysisSpecs.map((spec) => ({
    ...spec,
    ...eccStepAnalysisPaths(spec.eccStepIds[0], legacyDirectoryRecords),
  }))

export const projectManagementWorkspaceStepAnalysisSpecs: readonly ProjectManagementStepAnalysisSpec[] =
  allAnalysisSpecs
    .filter(({ step }) => !isLegacyFlowStep(step))
    .map((spec) => (spec.step === 'Place' ? stepAnalysisSpec('Place', ['place']) : spec))

export const projectManagementStaTimingIssuesPath = eccStaTimingIssuesPath()

export const projectManagementFrontendWorkspaceStepAnalysisSpecs = [
  {
    step: 'prepare',
    detailPath: 'prepare_fe/report/frontend_detail.json',
    metricsPath: 'prepare_fe/analysis/qor_metrics.json',
    summaryPath: 'prepare_fe/analysis/qor_summary.json',
    hotspotsPath: 'prepare_fe/analysis/qor_hotspots.json',
  },
  {
    step: 'review',
    detailPath: 'review_fe/report/frontend_detail.json',
    metricsPath: 'review_fe/analysis/qor_metrics.json',
    summaryPath: 'review_fe/analysis/qor_summary.json',
    hotspotsPath: 'review_fe/analysis/qor_hotspots.json',
  },
  {
    step: 'elab',
    detailPath: 'elab_slang/report/frontend_detail.json',
    metricsPath: 'elab_slang/analysis/qor_metrics.json',
    summaryPath: 'elab_slang/analysis/qor_summary.json',
    hotspotsPath: 'elab_slang/analysis/qor_hotspots.json',
  },
  {
    step: 'lint',
    detailPath: 'lint_verilator/report/frontend_detail.json',
    metricsPath: 'lint_verilator/analysis/qor_metrics.json',
    summaryPath: 'lint_verilator/analysis/qor_summary.json',
    hotspotsPath: 'lint_verilator/analysis/qor_hotspots.json',
  },
  {
    step: 'sim',
    detailPath: 'sim_verilator/report/frontend_detail.json',
    metricsPath: 'sim_verilator/analysis/qor_metrics.json',
    summaryPath: 'sim_verilator/analysis/qor_summary.json',
    hotspotsPath: 'sim_verilator/analysis/qor_hotspots.json',
  },
] as const

export const projectManagementFrontendWorkspaceSummaryPaths = [
  'home/flow.json',
  ...projectManagementFrontendWorkspaceStepAnalysisSpecs.flatMap((spec) => [
    spec.detailPath,
    spec.metricsPath,
    spec.summaryPath,
    spec.hotspotsPath,
  ]),
]

type ProjectAnalysisArtifactKind =
  | 'qor_metrics'
  | 'qor_summary'
  | 'qor_hotspots'
  | 'sta_timing_issues'

interface ProjectAnalysisArtifactPolicy {
  requiredKinds: readonly ProjectAnalysisArtifactKind[]
  optionalKinds: readonly ProjectAnalysisArtifactKind[]
}

/** Per-step artifact requirements shared by Electron main and the renderer. */
export function projectAnalysisArtifactPolicy(
  step: string,
): ProjectAnalysisArtifactPolicy {
  if (!projectManagementWorkspaceStepAnalysisSpecs.some((spec) => spec.step === step)) {
    return { requiredKinds: [], optionalKinds: [] }
  }
  return {
    requiredKinds:
      step === 'STA'
        ? ['qor_metrics', 'qor_summary', 'sta_timing_issues']
        : ['qor_metrics', 'qor_summary'],
    optionalKinds: ['qor_hotspots'],
  }
}
