import type { Ref } from 'vue'
import { joinLocalPath, type ProjectManifest } from '@ecos-studio/shared'
import { useWorkspace } from '@/composables/useWorkspace'
import type { useStepForkAction } from '@/composables/useStepForkAction'
import type { DashboardFlowStep } from '@/components/workspace-dashboard/flowDashboardData'
import { requestWorkspaceWizard } from '@/utils/workspaceNavigation'
import {
  nextWorkspaceId,
  buildProjectManagementProject,
} from '@/utils/backendProjectManagement'
import { listProjectManagementEntries } from '@/utils/projectManagementRead'
import type { WorkspaceParameters } from '@/types'
import { activePlanStep } from '@ecos/ai-core/autopilot'
import { isHistoricalStep, sameFlowStepName } from '@/api/type'
import type { ForkSuggestion } from './analysis/quality/tuning/tuningModel'
import type { PpaRecipe } from './ppaRecipes'
export function useWorkbenchFork(options: {
  nodes: Readonly<Ref<DashboardFlowStep[]>>
  forkTargets: Readonly<Ref<Map<string, string>>>
  manifest: Readonly<Ref<ProjectManifest | null>>
  readPreflight: () => Promise<void>
  busy: Readonly<Ref<boolean>>
  openProjectHub: () => void
  report: (error: unknown) => void
  forkFromStep: ReturnType<typeof useStepForkAction>['forkFromStep']
}) {
  const { currentProject } = useWorkspace()
  const {
    nodes,
    forkTargets,
    manifest,
    readPreflight,
    busy,
    openProjectHub,
    report,
    forkFromStep,
  } = options
  const locked = () => busy.value || nodes.value.some(({ id }) => isHistoricalStep(id))
  function forkableNode(node: DashboardFlowStep): boolean {
    return node.status === 'succeeded' && forkTargets.value.has(node.id)
  }
  async function forkWorkspace(parameters?: Partial<WorkspaceParameters>) {
    if (locked()) return
    const node = [...nodes.value].reverse().find(forkableNode)
    const next = node && forkTargets.value.get(node.id)
    if (node && next) {
      await forkFromStep(node, next, parameters)
      return
    }
    await forkFromProject(parameters)
  }
  async function forkFromProject(parameters?: Partial<WorkspaceParameters>) {
    const workspace = currentProject.value?.path
    try {
      if (!manifest.value) await readPreflight()
      const project = manifest.value
      if (!project || !workspace || workspace !== currentProject.value?.path) {
        openProjectHub()
        return
      }
      const occupied = await listProjectManagementEntries(project.root_path)
      if (workspace !== currentProject.value?.path) return
      const id = nextWorkspaceId(
        buildProjectManagementProject(currentProject.value, project),
        occupied,
      )
      requestWorkspaceWizard({
        initialConfig: {
          directory: joinLocalPath(project.root_path, id),
          lockWorkspaceDirectory: true,
          managedWorkspaceRoot: project.root_path,
          parameters: { ...parameters, design: project.design_name },
          project_context: {
            mode: 'select',
            project_id: project.project_id,
            project_name: project.name,
            project_root: project.root_path,
            project_json_path: joinLocalPath(project.root_path, 'project.json'),
          },
        },
      })
    } catch (error) {
      report(error)
    }
  }
  const keys = {
    'floorplan.core_util': 'utilization',
    'place.target_density': 'target_density',
    'place.stop_overflow': 'target_overflow',
    'cts.max_fanout': 'max_fanout',
    'cts.skew_bound': 'cts.skew_bound',
    'place.cell_padding_sites': 'cell_padding_sites',
  } as const
  function forkRecipe(option: PpaRecipe) {
    if (locked()) return
    if (
      !option.changes.length ||
      option.changes.some(({ key }) => !Object.hasOwn(keys, key))
    )
      return
    const values = Object.fromEntries(
      option.changes.flatMap(({ key, proposed }) =>
        key in keys ? [[keys[key as keyof typeof keys], proposed]] : [],
      ),
    )
    const branch = branchBefore(option.earliestAffectedStep ?? '')
    if (branch) void forkFromStep(branch.source, branch.next, values)
    else void forkFromProject(values)
  }

  function branchBefore(fromStep: string) {
    const start = nodes.value.findIndex(({ id }) =>
      sameFlowStepName(id, activePlanStep(fromStep)),
    )
    const sourceNode =
      start > 0
        ? nodes.value
            .slice(0, start)
            .reverse()
            .find((node) => {
              const next = forkTargets.value.get(node.id)
              return (
                forkableNode(node) &&
                next != null &&
                nodes.value.slice(0, start + 1).some(({ id }) => id === next)
              )
            })
        : undefined
    const next = sourceNode && forkTargets.value.get(sourceNode.id)
    if (sourceNode && next) return { source: sourceNode, next }
  }

  function candidate({ key, value, fromStep }: ForkSuggestion) {
    if (
      locked() ||
      !Object.hasOwn(keys, key) ||
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < 0
    )
      return
    const branch = branchBefore(fromStep)
    if (branch)
      return { ...branch, parameters: { [keys[key as keyof typeof keys]]: value } }
  }
  function canForkSuggestion(suggestion: ForkSuggestion) {
    return !!candidate(suggestion)
  }
  function forkSuggestion(suggestion: ForkSuggestion) {
    const trial = candidate(suggestion)
    if (trial) void forkFromStep(trial.source, trial.next, trial.parameters)
  }

  return { forkWorkspace, forkRecipe, canForkSuggestion, forkSuggestion }
}
