import {
  isLayoutFlowStep,
  type ChecklistFinding,
  type FlowStepSummary,
} from '@ecos-studio/shared'
import { getStepMetadata, sameFlowStepName } from '@/api/type'
import type { HomeLayoutThumbnail } from '@/composables/useHomeSnapshots'
import { checklistStatusSummary } from '@/components/home/dashboardData'
import { macroPlacementSourceThumbnail } from './layoutThumbnail'
import {
  flowNodeStatus,
  formatRuntime,
  type FlowStatusNode,
} from '@/components/workbench/flowStatus'

export type StepCheckState = 'passed' | 'blocked' | 'warning' | 'unavailable'

export interface DashboardFlowStep extends FlowStatusNode {
  stage?: number
  category?: FlowStepSummary['category']
  inputProducers?: FlowStepSummary['inputProducers']
  designSource?: string | null
  failureMessage?: string
  inputStep?: string
  tool?: string
  runtimeSeconds?: number | null
  path: string
  isLayoutStep?: boolean
  checklist: ChecklistFinding[]
  checkState: StepCheckState
  thumbnail: HomeLayoutThumbnail | null
  macroPlacementSource: HomeLayoutThumbnail | null
}

export function stepCheckState(findings: ChecklistFinding[]): StepCheckState {
  const summary = checklistStatusSummary(findings)
  if (summary.blocked || findings.some((finding) => finding.blocked)) return 'blocked'
  if (
    findings.some(
      (finding) => !['pass', 'warning'].includes(finding.state.trim().toLowerCase()),
    )
  )
    return 'unavailable'
  if (!summary.total || summary.unavailable) return 'unavailable'
  if (summary.warning) return 'warning'
  return 'passed'
}

export function dashboardFlowSteps(
  steps: readonly FlowStepSummary[],
  findings: ChecklistFinding[],
  thumbnails: readonly HomeLayoutThumbnail[],
): DashboardFlowStep[] {
  return [...steps]
    .sort((left, right) => left.order - right.order)
    .map((step) => {
      const checklist = findings.filter((finding) =>
        sameFlowStepName(finding.step, step.stepId),
      )
      const metadata = getStepMetadata(step.stepId)
      return {
        id: step.stepId,
        ...(step.stage !== undefined ? { stage: step.stage } : {}),
        ...(step.category ? { category: step.category } : {}),
        ...(step.inputProducers ? { inputProducers: step.inputProducers } : {}),
        ...(step.designSource !== undefined ? { designSource: step.designSource } : {}),
        ...(step.failureMessage ? { failureMessage: step.failureMessage } : {}),
        ...(step.inputStep ? { inputStep: step.inputStep } : {}),
        ...(step.toolId ? { tool: step.toolId } : {}),
        path: metadata?.path ?? step.stepId,
        isLayoutStep: isLayoutFlowStep(step.stepId),
        label: metadata?.label ?? step.name,
        status: flowNodeStatus(step.state),
        runtime: formatRuntime(step.runtimeSeconds),
        runtimeSeconds: step.runtimeSeconds,
        peakMemoryMb: step.peakMemoryMb ?? null,
        checklist,
        checkState:
          step.checklistStatus === 'blocked'
            ? 'blocked'
            : step.checklistStatus === 'attention'
              ? 'warning'
              : step.checklistStatus === 'passed'
                ? 'passed'
                : step.checklistStatus === 'unknown'
                  ? 'unavailable'
                  : stepCheckState(checklist),
        thumbnail:
          thumbnails.find((thumbnail) => sameFlowStepName(thumbnail.step, step.stepId)) ??
          null,
        macroPlacementSource: macroPlacementSourceThumbnail(step.stepId, thumbnails),
      }
    })
}
