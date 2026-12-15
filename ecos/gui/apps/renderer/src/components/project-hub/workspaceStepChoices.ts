import {
  eccCliFlowStepId,
  flowStepRegistry,
  type ProjectWorkspaceFlowState,
} from '@ecos-studio/shared'
import { getStepMetadata } from '@/api/type'
import type { ProjectWorkspace } from '@/utils/projectManagement'

export interface StepChoice {
  id: string
  label: string
  completed: boolean
}

export function workspaceStepChoices(
  workspace: ProjectWorkspace,
  flow?: ProjectWorkspaceFlowState,
): StepChoice[] {
  const entries = Object.entries(flow?.steps ?? {})
  if (entries.length)
    return entries.map(([name, state]) => ({
      id: eccCliFlowStepId(name),
      label: getStepMetadata(name)?.label ?? name,
      completed: ['success', 'warning', 'reused', 'skipped'].includes(state),
    }))
  const first = flowStepRegistry.findIndex((s) => s.id === workspace.startStep)
  const last = flowStepRegistry.findIndex((s) => s.id === workspace.endStep)
  return flowStepRegistry
    .slice(Math.max(first, 0), last < 0 ? undefined : last + 1)
    .flatMap((s) =>
      s.eccNames.map((name) => ({
        id: eccCliFlowStepId(name),
        label: getStepMetadata(name)?.label ?? name,
        completed: false,
      })),
    )
}
