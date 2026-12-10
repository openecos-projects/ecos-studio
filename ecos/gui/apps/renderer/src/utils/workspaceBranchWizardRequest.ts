import { joinLocalPath } from '@ecos-studio/shared'
import { sameFlowStepName, StepEnum } from '@/api/type'
import type {
  ProjectManagementProject,
  WorkspaceBranchDraft,
} from './backendProjectManagement'
import type { WorkspaceWizardInitialConfig } from './workspaceNavigation'

export function isNetlistOnlyFlowEntry(step: string): boolean {
  return (
    sameFlowStepName(step, StepEnum.PRE_FLOORPLAN) ||
    sameFlowStepName(step, StepEnum.FLOORPLAN)
  )
}

export function missingWorkspaceBranchArtifacts(
  step: string,
  defPath: string | null,
  verilogPath: string | null,
): Array<'DEF' | 'Verilog'> {
  const missing: Array<'DEF' | 'Verilog'> = []
  if (!isNetlistOnlyFlowEntry(step) && !defPath?.trim()) missing.push('DEF')
  if (!verilogPath?.trim()) missing.push('Verilog')
  return missing
}

export function buildWorkspaceBranchWizardRequest(
  project: Pick<ProjectManagementProject, 'projectId' | 'name' | 'path' | 'designName'>,
  draft: WorkspaceBranchDraft,
  description?: string,
): WorkspaceWizardInitialConfig {
  return {
    directory: draft.targetWorkspacePath,
    lockWorkspaceDirectory: true,
    managedWorkspaceRoot: project.path,
    origin_def: draft.originDef,
    origin_verilog: draft.originVerilog,
    sdc: draft.originSdc,
    project_context: {
      mode: 'select',
      project_name: project.name,
      project_root: project.path,
      project_json_path: joinLocalPath(project.path, 'project.json'),
      project_id: project.projectId,
    },
    source_context: {
      projectName: project.name,
      projectRoot: project.path,
      workspaceId: draft.sourceWorkspaceId,
      workspacePath: draft.sourceWorkspacePath,
      step: draft.step,
      outputPath: draft.sourceOutputPath,
      outputType: draft.sourceOutputType,
      startStep: draft.targetStartStep,
    },
    parameters: {
      design: project.designName,
      ...(description === undefined ? {} : { description }),
      source_output_path: draft.sourceOutputPath,
      source_output_type: draft.sourceOutputType,
      start_step: draft.targetStartStep,
      end_step: draft.targetEndStep,
    },
  }
}
