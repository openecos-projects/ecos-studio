import { buildStepIssues, countStepIssues } from '@/components/projectStepAnalysis'
import { stepAnalysisAvailability } from '@/utils/projectAnalysisAvailability'
import { projectResultStatusLabel } from '@/utils/projectResultPresentation'
import { FLOW_STEPS, type FlowStep } from '@/utils/projectManagement'
import type { QorGateStatus, QorScalarStatus } from '@ecos-studio/shared'
import type {
  ProjectManagementProject,
  ProjectMetricRow,
  ProjectStepCell,
  ProjectWorkspace,
  ProjectWorkspaceSummary,
} from '@/utils/projectManagement'
import {
  metricPointForWorkspace,
  type MetricTableSortDirection,
  type MetricTableSortState,
  type ProjectDashboardMetricCell,
} from './projectAnalysisPresentation'

type DashboardTone = 'good' | 'warn' | 'bad' | 'neutral'
type DashboardAnalysisState = 'clean' | 'findings' | 'incomplete' | 'unavailable'

export interface DashboardWorkspaceRow {
  workspaceId: string
  workspaceName: string
  statusLabel: string
  statusTone: DashboardTone
  isBaseline: boolean
  isRecommended: boolean
  stepsDone: number
  stepsTotal: number
  stepsLabel: string
  stepsPercent: number
  score: string
  scoreTone: DashboardTone
  /** Findings the analysis artifacts themselves list as blocking. */
  blockingCount: number
  findingCount: number
  analysisState: DashboardAnalysisState
  analysisLabel: string
  analysisTone: DashboardTone
  signoffLabel: string
  signoffTone: DashboardTone
  cells: ProjectDashboardMetricCell[]
  /** Values for the non-metric columns, keyed by sort key. */
  sortValues: Record<string, number | null>
}

const WORKSPACE_STATUS_TONES: Record<ProjectWorkspace['status'], DashboardTone> = {
  success: 'good',
  warning: 'warn',
  failed: 'bad',
  cancelled: 'neutral',
  running: 'warn',
  in_progress: 'warn',
  not_started: 'neutral',
  archived: 'neutral',
}

const WORKSPACE_STATUS_LABELS: Record<ProjectWorkspace['status'], string> = {
  success: 'Success',
  warning: 'Completed with warnings',
  failed: 'Failed',
  cancelled: 'Cancelled',
  running: 'Running',
  in_progress: 'In progress',
  not_started: 'Not started',
  archived: 'Archived',
}

const SIGNOFF_LABELS: Record<QorGateStatus, string> = {
  pass: 'Ready',
  blocked: 'Blocked',
  incomplete: 'Incomplete',
  unavailable: 'No data',
}

const SIGNOFF_TONES: Record<QorGateStatus, DashboardTone> = {
  pass: 'good',
  blocked: 'bad',
  incomplete: 'warn',
  unavailable: 'neutral',
}

/** Steps that finished usefully, so reused artifacts count as done. */
const COMPLETED_STEP_STATUSES = new Set<ProjectStepCell['status']>(['success', 'reused'])

export function buildDashboardWorkspaceRows(
  project: Pick<
    ProjectManagementProject,
    'workspaces' | 'workspaceSummaries' | 'stepCompareSummaries' | 'qorTrendSummary'
  >,
  metrics: readonly ProjectMetricRow[],
  recommendedWorkspaceId: string,
): DashboardWorkspaceRow[] {
  const steps = project.stepCompareSummaries.map((stage) => stage.step)
  const summaryById = new Map(
    project.workspaceSummaries.map((summary) => [summary.workspaceId, summary]),
  )
  const trendById = new Map(
    project.qorTrendSummary.workspaces.map((entry) => [entry.workspaceId, entry]),
  )

  return project.workspaces.map((workspace) => {
    const summary = summaryById.get(workspace.id)
    const counts = countWorkspaceIssues(summary, steps)
    const trend = trendById.get(workspace.id)
    const signoff = trend?.signoffReadiness.status ?? 'unavailable'
    const applicableSteps = workspace.steps.filter((cell) => cell.status !== 'skipped')
    const stepsDone = applicableSteps.filter((cell) =>
      COMPLETED_STEP_STATUSES.has(cell.status),
    ).length
    const stepsTotal = applicableSteps.length
    const analysisState = workspaceAnalysisState(summary, workspace.steps, counts)

    return {
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      statusLabel: projectResultStatusLabel(
        workspace,
        WORKSPACE_STATUS_LABELS[workspace.status],
      ),
      statusTone: WORKSPACE_STATUS_TONES[workspace.status],
      isBaseline: workspace.id === project.qorTrendSummary.baselineWorkspaceId,
      isRecommended: workspace.id === recommendedWorkspaceId,
      stepsDone,
      stepsTotal,
      stepsLabel: `${stepsDone}/${stepsTotal}`,
      stepsPercent: stepsTotal === 0 ? 0 : Math.round((stepsDone / stepsTotal) * 100),
      score: formatScore(trend?.overallScore ?? null),
      scoreTone: scoreTone(trend?.scalarStatus ?? 'NOT_RATED'),
      blockingCount: counts.blocking,
      findingCount: counts.total,
      analysisState,
      analysisLabel: DASHBOARD_ANALYSIS_LABELS[analysisState],
      analysisTone: DASHBOARD_ANALYSIS_TONES[analysisState],
      signoffLabel: SIGNOFF_LABELS[signoff],
      signoffTone: SIGNOFF_TONES[signoff],
      cells: metrics.map((metric) => ({
        metric,
        point: metricPointForWorkspace(metric, workspace.id),
      })),
      sortValues: {
        progress: stepsTotal === 0 ? null : stepsDone / stepsTotal,
        score: trend?.overallScore ?? null,
        // Findings the artifacts call blocking dominate, the rest break ties.
        issues: counts.blocking * 1000 + counts.total,
        signoff: -SIGNOFF_RANK[signoff],
      },
    }
  })
}

const SIGNOFF_RANK: Record<QorGateStatus, number> = {
  pass: 0,
  incomplete: 1,
  blocked: 2,
  unavailable: 3,
}

const DASHBOARD_ANALYSIS_LABELS: Record<DashboardAnalysisState, string> = {
  clean: 'clean',
  findings: 'findings',
  incomplete: 'incomplete',
  unavailable: 'not assessed',
}

const DASHBOARD_ANALYSIS_TONES: Record<DashboardAnalysisState, DashboardTone> = {
  clean: 'good',
  findings: 'warn',
  incomplete: 'warn',
  unavailable: 'neutral',
}

function workspaceAnalysisState(
  summary: ProjectWorkspaceSummary | undefined,
  steps: readonly ProjectStepCell[],
  counts: { total: number },
): DashboardAnalysisState {
  if (counts.total > 0) return 'findings'

  const completedSteps = steps.filter((step) => COMPLETED_STEP_STATUSES.has(step.status))
  if (completedSteps.length === 0) return 'unavailable'

  const availability = completedSteps.map((step) =>
    stepAnalysisAvailability(
      FLOW_STEPS.includes(step.step as FlowStep)
        ? summary?.analysis.steps[step.step as FlowStep]
        : undefined,
    ),
  )
  if (availability.every((status) => status === 'available')) return 'clean'
  if (availability.some((status) => status !== 'unavailable')) return 'incomplete'
  return 'unavailable'
}

export function sortDashboardWorkspaceRows(
  rows: readonly DashboardWorkspaceRow[],
  sort: MetricTableSortState | null,
): DashboardWorkspaceRow[] {
  if (!sort) return [...rows]

  return [...rows].sort((left, right) => {
    if (sort.key === 'workspace') {
      const cmp = left.workspaceId.localeCompare(right.workspaceId)
      return sort.direction === 'asc' ? cmp : -cmp
    }

    if (sort.key in left.sortValues) {
      return compareNullable(
        left.sortValues[sort.key] ?? null,
        right.sortValues[sort.key] ?? null,
        sort.direction,
      )
    }

    return compareNullable(
      left.cells.find((cell) => cell.metric.id === sort.key)?.point.value ?? null,
      right.cells.find((cell) => cell.metric.id === sort.key)?.point.value ?? null,
      sort.direction,
    )
  })
}

function countWorkspaceIssues(
  summary: ProjectWorkspaceSummary | undefined,
  steps: readonly string[],
): { blocking: number; total: number } {
  return steps.reduce(
    (totals, step) => {
      const counts = countStepIssues(buildStepIssues(summary, step))
      return {
        blocking: totals.blocking + counts.blocking,
        total: totals.total + counts.total,
      }
    },
    { blocking: 0, total: 0 },
  )
}

function compareNullable(
  left: number | null,
  right: number | null,
  direction: MetricTableSortDirection,
): number {
  if (left === null && right === null) return 0
  if (left === null) return 1
  if (right === null) return -1
  const cmp = left - right
  return direction === 'asc' ? cmp : -cmp
}

function scoreTone(scalarStatus: QorScalarStatus): DashboardTone {
  if (scalarStatus === 'GREEN') return 'good'
  if (scalarStatus === 'YELLOW' || scalarStatus === 'ORANGE') return 'warn'
  if (scalarStatus === 'RED' || scalarStatus === 'FAIL') return 'bad'
  return 'neutral'
}

function formatScore(score: number | null): string {
  return score === null ? 'NR' : score.toFixed(1)
}

export function dashboardToneClass(tone: DashboardTone): string {
  return `tone-${tone}`
}
