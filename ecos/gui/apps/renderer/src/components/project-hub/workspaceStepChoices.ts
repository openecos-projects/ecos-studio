import { isHistoricalStep } from '@/api/type'
import { stepTitleFor } from '@/i18n/steps'
import {
  eccCliFlowStepId,
  activeFlowStepRegistry,
  type ProjectWorkspaceFlowState,
} from '@ecos-studio/shared'
import type { ProjectWorkspace } from '@/utils/projectManagement'

export interface StepChoice {
  id: string
  label: string
  completed: boolean
}

export function hasHistoricalSteps(
  workspace: ProjectWorkspace,
  flow?: ProjectWorkspaceFlowState,
): boolean {
  return (
    Boolean(flow?.readOnlyHistorical) ||
    [workspace.startStep, workspace.endStep, ...Object.keys(flow?.steps ?? {})].some(
      isHistoricalStep,
    ) ||
    Boolean(workspace.steps?.some(({ step }) => isHistoricalStep(step)))
  )
}

export function workspaceStepChoices(
  workspace: ProjectWorkspace,
  flow?: ProjectWorkspaceFlowState,
): StepChoice[] {
  if (hasHistoricalSteps(workspace, flow)) return []
  const entries = Object.entries(flow?.steps ?? {})
  if (entries.length)
    return entries.map(([name, state]) => ({
      id: eccCliFlowStepId(name),
      label: stepTitleFor(name),
      completed: ['success', 'warning', 'reused', 'skipped'].includes(state),
    }))
  const first = activeFlowStepRegistry.findIndex((s) => s.id === workspace.startStep)
  const last = activeFlowStepRegistry.findIndex((s) => s.id === workspace.endStep)
  return activeFlowStepRegistry
    .slice(Math.max(first, 0), last < 0 ? undefined : last + 1)
    .flatMap((s) =>
      s.eccNames.map((name) => ({
        id: eccCliFlowStepId(name),
        label: stepTitleFor(name),
        completed: false,
      })),
    )
}
