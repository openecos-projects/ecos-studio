import type {
  ChecklistFinding,
  EngineeringPhysicalRouting,
  EngineeringPowerIntegrity,
  EngineeringTimingEnrichment,
  EngineeringVerificationSummary,
  WorkspaceEngineeringAnalysisSnapshot,
} from '@ecos-studio/shared'
import type {
  DbTrendModel,
  InstanceCompositionModel,
  StepResourcesModel,
} from '@/components/flow-insights/flowInsightsData'
import type { SpecActualMetrics } from '@/components/project-hub/specContract'
import type { BackendWorkspaceQorComparison } from '@/composables/useBackendWorkspaceQor'
import type { AnalysisTab } from '../workbenchNavigation'
import type { JourneyStep } from '../workspaceJourney'

export type RedesignedAnalysisTab = AnalysisTab
export type AnalysisTone = 'good' | 'warn' | 'bad' | 'neutral'
export interface AnalysisKpi {
  label: string
  value: string
  detail?: string
  tone?: AnalysisTone
  dots?: { label: string; tone: AnalysisTone }[]
}
interface Loadable {
  loading?: boolean
}
export interface OverviewProps extends Loadable {
  snapshot: WorkspaceEngineeringAnalysisSnapshot | null
  comparison: BackendWorkspaceQorComparison | null
  specMetrics: SpecActualMetrics | null
  findings: ChecklistFinding[]
  steps: JourneyStep[]
}
export interface TimingProps extends Loadable {
  timing: EngineeringTimingEnrichment | undefined
}
export interface PhysicalProps extends Loadable {
  physical: EngineeringPhysicalRouting | undefined
}
export interface VerificationProps extends Loadable {
  verification: EngineeringVerificationSummary | undefined
}
type Qor = NonNullable<BackendWorkspaceQorComparison['qorSnapshotExtension']>
export interface PowerProps extends Loadable {
  qor?: Pick<Qor, 'power' | 'priorsSource'> | null
  macroCount?: number | null
  power: EngineeringPowerIntegrity | undefined
}
export interface ConvergenceProps extends Loadable {
  trajectory?: Qor['stageTrajectory']
  dbTrends: DbTrendModel | null
  instanceComposition:
    | InstanceCompositionModel
    | Record<'num' | 'area', InstanceCompositionModel>
    | null
  stepResources: StepResourcesModel | null
}
export interface VerificationEvents {
  'go-flow': []
  'open-layout': [step: string]
}
export interface AnalysisEvents extends VerificationEvents {
  'open-params-step': [step: string]
}
export interface TimingEvents extends AnalysisEvents {
  recipe: []
}
export interface OverviewEvents {
  'navigate-tab': [tab: AnalysisTab]
  'open-params-step': [step: string]
  'open-layout': [step?: string]
  'go-flow': []
}
export interface ConvergenceEvents {
  'go-flow': []
  'export-csv': []
}
