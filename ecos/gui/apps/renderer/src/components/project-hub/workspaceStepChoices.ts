import {
  eccCliFlowStepId,
  eccDisabledRerunTargetReason,
  flowStepRegistry,
  type ProjectWorkspaceFlowState,
} from '@ecos-studio/shared'
import { getStepMetadata } from '@/api/type'
import type { ProjectWorkspace } from '@/utils/projectManagement'

export interface StepChoice {
  id: string
  label: string
  completed: boolean
  /** ECC refuses to execute this target (`ECC_DISABLED_RERUN_TARGETS`); pickers grey it out. */
  disabled?: boolean
  disabledReason?: string
}

function stepChoice(id: string, name: string, completed: boolean): StepChoice {
  const disabledReason =
    eccDisabledRerunTargetReason(id) ?? eccDisabledRerunTargetReason(name)
  return {
    id,
    label: getStepMetadata(name)?.label ?? name,
    completed,
    ...(disabledReason ? { disabled: true, disabledReason } : {}),
  }
}

export function workspaceStepChoices(
  workspace: ProjectWorkspace,
  flow?: ProjectWorkspaceFlowState,
): StepChoice[] {
  const entries = Object.entries(flow?.steps ?? {})
  if (entries.length)
    return entries.map(([name, state]) =>
      stepChoice(
        eccCliFlowStepId(name),
        name,
        ['success', 'warning', 'reused', 'skipped'].includes(state),
      ),
    )
  const first = flowStepRegistry.findIndex((s) => s.id === workspace.startStep)
  const last = flowStepRegistry.findIndex((s) => s.id === workspace.endStep)
  return flowStepRegistry
    .slice(Math.max(first, 0), last < 0 ? undefined : last + 1)
    .flatMap((s) =>
      s.eccNames.map((name) => stepChoice(eccCliFlowStepId(name), name, false)),
    )
}
