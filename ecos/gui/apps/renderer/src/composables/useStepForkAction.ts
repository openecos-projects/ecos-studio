import {
  isAbsoluteLocalPath,
  joinLocalPath,
  normalizeLocalPath,
  parseProjectManifestFlowStep,
} from '@ecos-studio/shared'
import { readWorkspaceStepOutputsApi } from '@/api/workspace'
import { getWorkspaceResourceIndexApi } from '@/api/workspaceResources'
import {
  FLOW_START_DISABLED_STEPS,
  isHistoricalStep,
  StepEnum,
  sameFlowStepName,
} from '@/api/type'
import type { DashboardFlowStep } from '@/components/workspace-dashboard/flowDashboardData'
import { useI18n } from '@/i18n'
import {
  createWorkspaceBranchDraft,
  nextWorkspaceId,
} from '@/utils/backendProjectManagement'
import {
  discoverProjectForWorkspace,
  listProjectManagementEntries,
} from '@/utils/projectManagementRead'
import {
  buildWorkspaceBranchWizardRequest,
  missingWorkspaceBranchArtifacts,
} from '@/utils/workspaceBranchWizardRequest'
import { requestWorkspaceWizard } from '@/utils/workspaceNavigation'
import type { WorkspaceParameters } from '@/types'
import { useWorkspace } from './useWorkspace'

const forkStages = [
  StepEnum.SYNTHESIS,
  StepEnum.FLOORPLAN,
  StepEnum.PRE_FLOORPLAN,
  StepEnum.MACRO_PLACEMENT,
  StepEnum.POST_FLOORPLAN,
  StepEnum.PLACEMENT,
  StepEnum.CTS,
  StepEnum.ROUTING,
  StepEnum.FILLER,
]

function isValidForkEntryStep(stepId: string): boolean {
  const trimmed = stepId.trim()
  if (!trimmed || trimmed.includes('@') || isHistoricalStep(trimmed)) return false
  if (parseProjectManifestFlowStep(trimmed) === null) return false
  return ![...FLOW_START_DISABLED_STEPS].some((id) => sameFlowStepName(id, trimmed))
}

export function isForkableFlowStep(step: DashboardFlowStep): boolean {
  if (!step.id.trim() || step.id.includes('@') || isHistoricalStep(step.id)) return false
  return forkStages.some((name) => sameFlowStepName(name, step.path))
}

export function nextForkTargets(
  steps: readonly DashboardFlowStep[],
): Map<string, string> {
  const targets = new Map<string, string>()
  if (steps.some(({ id }) => isHistoricalStep(id))) return targets
  let next: string | undefined
  for (let index = steps.length - 1; index >= 0; index--) {
    const step = steps[index]
    if (next && isForkableFlowStep(step)) targets.set(step.id, next)
    if (isValidForkEntryStep(step.id)) next = step.id
  }
  return targets
}

export function useStepForkAction() {
  const { currentProject, workspaceSession, showToast } = useWorkspace()
  const { t } = useI18n()
  let pending = false

  async function forkFromStep(
    step: DashboardFlowStep,
    nextStep: string,
    parameters?: Partial<WorkspaceParameters>,
  ): Promise<void> {
    if (
      pending ||
      !isValidForkEntryStep(nextStep) ||
      step.status !== 'succeeded' ||
      !isForkableFlowStep(step)
    )
      return
    const directory = currentProject.value?.path
    const session = workspaceSession.value.sessionId
    const current = () =>
      workspaceSession.value.sessionId === session &&
      currentProject.value?.path === directory
    const warn = (detail: string) =>
      showToast({
        severity: 'warn',
        summary: t('flowForkUnavailable'),
        detail,
        life: 6000,
      })
    if (!directory) {
      warn(t('flowForkProjectMissing'))
      return
    }
    pending = true
    try {
      const [index, manifest] = await Promise.all([
        getWorkspaceResourceIndexApi(),
        discoverProjectForWorkspace(directory),
      ])
      if (!current()) return
      const workspace = manifest?.workspaces.find(
        (item) =>
          normalizeLocalPath(item.workspace_path) === normalizeLocalPath(directory),
      )
      if (
        !manifest ||
        !workspace ||
        normalizeLocalPath(index.root) !== normalizeLocalPath(directory)
      ) {
        warn(t('flowForkProjectMissing'))
        return
      }

      const outputs = index.flow.steps
      if (outputs.some(({ name }) => isHistoricalStep(name))) return
      const output = (
        outputs.find((item) => item.name === step.id) ??
        outputs.find((item) => sameFlowStepName(item.name, step.id))
      )?.resources.output
      const defPath = output?.def?.exists ? output.def.path : null
      const verilogPath = output?.verilog?.exists ? output.verilog.path : null
      const missing = missingWorkspaceBranchArtifacts(nextStep, defPath, verilogPath)
      if (missing.length) {
        const artifacts = missing.length === 2 ? t('flowForkDefAndVerilog') : missing[0]
        warn(t('flowForkOutputMissing', { artifacts }))
        return
      }
      const project = {
        projectId: manifest.project_id,
        name: manifest.name,
        designName: manifest.design_name,
        path: manifest.root_path,
        workspaces: manifest.workspaces.map((item) => ({
          id: item.workspace_id,
          workspacePath: item.workspace_path,
        })),
      }
      const [occupied, committedSdc] = await Promise.all([
        listProjectManagementEntries(project.path),
        output?.sdc?.exists && output.sdc.path.trim()
          ? output.sdc
          : readWorkspaceStepOutputsApi(directory)
              .then((result) => result.sdc)
              .catch(() => null),
      ])
      if (!current()) return
      const fromWorkspace = committedSdc?.exists && Boolean(committedSdc.path.trim())
      const sdc = fromWorkspace ? committedSdc.path : manifest.base_design.sdc
      const draft = createWorkspaceBranchDraft(
        project,
        workspace.workspace_id,
        {
          step: step.id,
          nextStep,
          defPath,
          verilogPath,
          sdcPath: sdc
            ? isAbsoluteLocalPath(sdc)
              ? sdc
              : joinLocalPath(
                  fromWorkspace ? workspace.workspace_path : project.path,
                  sdc,
                )
            : null,
        },
        nextWorkspaceId(project, occupied),
      )
      const initialConfig = buildWorkspaceBranchWizardRequest(project, draft)
      if (parameters && initialConfig.parameters)
        Object.assign(initialConfig.parameters, parameters)
      requestWorkspaceWizard({ initialConfig })
    } catch (error) {
      if (current()) warn(error instanceof Error ? error.message : String(error))
    } finally {
      pending = false
    }
  }

  return { forkFromStep }
}
