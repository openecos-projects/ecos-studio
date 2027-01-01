import {
  advisoryStepHasAnomaly,
  checklistDisplayState,
  isAdvisoryChecklistStep,
  reconcileAdvisoryChecklistFindings,
  reconcileAdvisoryStepChecklistStatus,
  eccFlowStepKey,
  type ChecklistFinding,
  type FlowStepSummary,
} from '@ecos-studio/shared'
import { stepTitleFor } from '@/i18n/steps'
import { getStepMetadata, sameFlowStepName } from '@/api/type'
import type { HomeLayoutThumbnail } from '@/composables/useHomeSnapshots'
import { macroPlacementSourceThumbnail } from './layoutThumbnail'
import {
  flowNodeStatus,
  formatRuntime,
  type FlowStatusNode,
} from '@/components/workbench/flowStatus'

export type StepCheckState = 'passed' | 'blocked' | 'warning' | 'unavailable'

export interface DashboardFlowStep extends FlowStatusNode {
  notices?: FlowStepSummary['notices']
  failure?: FlowStepSummary['failure']
  path: string
  checklist: ChecklistFinding[]
  checkState: StepCheckState
  thumbnail: HomeLayoutThumbnail | null
  macroPlacementSource: HomeLayoutThumbnail | null
}

export function stepCheckState(findings: ChecklistFinding[]): StepCheckState {
  const states = findings.map(({ state, blocked }) =>
    checklistDisplayState(state, blocked),
  )
  if (states.includes('failed')) return 'blocked'
  if (!states.length || states.includes('unavailable')) return 'unavailable'
  if (states.includes('warning')) return 'warning'
  return 'passed'
}

export function dashboardFlowSteps(
  steps: readonly FlowStepSummary[],
  findings: ChecklistFinding[],
  thumbnails: readonly HomeLayoutThumbnail[],
): DashboardFlowStep[] {
  const reconciledFindings = reconcileAdvisoryChecklistFindings(
    findings,
    new Set(
      steps.filter((step) => step.state === 'succeeded').map((step) => step.stepId),
    ),
  )
  return [...steps]
    .sort((left, right) => left.order - right.order)
    .map((step) => {
      const checklist = reconciledFindings.filter((finding) =>
        sameFlowStepName(finding.step, step.stepId),
      )
      const metadata = getStepMetadata(step.stepId)
      return {
        notices: step.notices?.filter((notice) => notice.level !== 'info'),
        failure: step.failure,
        id: step.stepId,
        path: metadata?.path ?? step.stepId,
        label: stepTitleFor(metadata?.label ?? step.name),
        status: flowNodeStatus(step.state),
        runtime: formatRuntime(step.runtimeSeconds),
        peakMemoryMb: step.peakMemoryMb ?? null,
        checklist,
        checkState: dashboardStepCheckState(step, checklist),
        thumbnail:
          thumbnails.find(
            (thumbnail) => eccFlowStepKey(thumbnail.step) === eccFlowStepKey(step.stepId),
          ) ?? null,
        macroPlacementSource: macroPlacementSourceThumbnail(step.stepId, thumbnails),
      }
    })
}

function dashboardStepCheckState(
  step: FlowStepSummary,
  checklist: ChecklistFinding[],
): StepCheckState {
  if (step.state === 'cancelled') return 'unavailable'
  const status = reconcileAdvisoryStepChecklistStatus(
    step.stepId,
    step.state,
    step.checklistStatus,
    checklist,
  )
  const itemState = stepCheckState(checklist)
  if (status === 'blocked' || itemState === 'blocked') return 'blocked'
  if (isAdvisoryChecklistStep(step.stepId)) {
    if (step.state === 'blocked') {
      return 'blocked'
    }
    if (
      ['failed', 'warning'].includes(step.state) ||
      advisoryStepHasAnomaly(step.stepId, true, checklist)
    ) {
      return 'warning'
    }
  }
  if (status === 'attention' || itemState === 'warning') return 'warning'
  if (status === 'passed') return 'passed'
  return itemState
}
