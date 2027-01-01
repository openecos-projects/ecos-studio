import {
  eccCliFlowStepId,
  activeFlowStepRegistry,
  joinLocalPath,
  type ProjectManifest,
} from '@ecos-studio/shared'
import { isHistoricalStep } from '@/api/type'
import { hasHistoricalSteps } from './workspaceStepChoices'
import { workspaceParameterKey } from '@/components/step-config/stepConfigSession'
import { closeWorkspaceApi, createWorkspaceApi } from '@/api/workspace'
import { registerCreatedWorkspace } from '@/composables/recentProjects'
import { getDesktopApi } from '@/platform/desktop'
import type {
  ProjectManagementProject,
  ProjectWorkspace,
} from '@/utils/projectManagement'
import type { SweepStatus, SweepVariant } from './sweepPlanner'

export function workspaceParameters(
  manifest: ProjectManifest | undefined,
  id: string,
): Record<string, unknown> {
  const design = manifest?.base_design
  const workspace = manifest?.workspaces.find(({ workspace_id }) => workspace_id === id)
  const parameters = { ...design?.parameters, ...workspace?.parameter_patch }
  const frequency = frequencySetting(design)
  if (
    !Object.prototype.hasOwnProperty.call(parameters, 'design.frequency_mhz') &&
    frequency !== undefined
  ) {
    parameters['design.frequency_mhz'] = frequency
  }
  return parameters
}

export function frequencySetting(
  design: ProjectManifest['base_design'] | undefined,
): number | undefined {
  const raw = design as
    | (ProjectManifest['base_design'] & { frequency_mhz?: unknown })
    | undefined
  return parseFrequency(
    raw?.frequency_mhz ??
      raw?.parameters?.['design.frequency_mhz'] ??
      raw?.parameters?.frequency_max,
  )
}

export function parseFrequency(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined
  const frequency = Number(value)
  return Number.isFinite(frequency) && frequency > 0 ? frequency : undefined
}

export function sweepWorkspaceStatus(workspace: ProjectWorkspace): SweepStatus {
  const state = workspace.flowStatusHint.state
  if (state === 'success' || state === 'warning') return 'succeeded'
  if (state === 'failed' || workspace.status === 'archived') return 'failed'
  if (state === 'running' || state === 'cancelled') return state
  return 'queued'
}

export async function createProjectHubFork(
  project: ProjectManagementProject,
  source: ProjectWorkspace,
  fromStep: string,
  variant: SweepVariant,
  toStep?: string,
): Promise<void> {
  if (
    hasHistoricalSteps(source) ||
    isHistoricalStep(fromStep) ||
    isHistoricalStep(toStep)
  )
    throw new Error('Historical flow steps are read-only.')
  const parameters = Object.fromEntries(
    variant.sets.map((set) => {
      const separator = set.indexOf('=')
      const key = set.slice(0, separator)
      return [
        workspaceParameterKey('placement', key),
        JSON.parse(set.slice(separator + 1)) as unknown,
      ]
    }),
  )
  const flowFrom =
    activeFlowStepRegistry.find(({ id }) => id === fromStep)?.eccNames[0] ?? fromStep
  const endNames =
    activeFlowStepRegistry.find(({ id }) => id === source.endStep)?.eccNames ?? []
  const flowThrough = endNames[endNames.length - 1] ?? source.endStep
  const targetDirectory = joinLocalPath(project.path, variant.id)
  const response = await createWorkspaceApi({
    designTool: 'backend',
    projectMode: 'select',
    projectRoot: project.path,
    projectId: project.projectId,
    projectName: project.name,
    targetDirectory,
    deriveFrom: { workspaceId: source.id },
    workspaceBindings: { inputs: {} },
    workspaceSpec: {
      schemaVersion: 1,
      design: {
        name: project.designName,
        topModule: project.topModule ?? project.designName,
      },
      flow: {
        flowId: 'rtl2gds',
        fromStepId: eccCliFlowStepId(flowFrom),
        throughStepId: eccCliFlowStepId(toStep || flowThrough),
      },
      parameters,
      pdk: { mode: 'default', familyId: project.pdk ?? '' },
    },
  })
  try {
    if (response.data.creationId) {
      await registerCreatedWorkspace(
        response.data.directory || targetDirectory,
        'backend',
      )
      await getDesktopApi().productCommands.execute({
        command: 'workspace.completeCreation',
        payload: { creationId: response.data.creationId },
      })
    }
  } finally {
    if (response.data.workspaceHandle)
      await closeWorkspaceApi(response.data.workspaceHandle)
  }
}
