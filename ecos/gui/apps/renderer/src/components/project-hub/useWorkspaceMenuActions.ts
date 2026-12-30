import { computed, ref, watch } from 'vue'
import { normalizeLocalPath, type ProjectWorkspaceFlowState } from '@ecos-studio/shared'
import { useConfirmDialog } from '@/composables/useConfirmDialog'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import type {
  ProjectManagementProject,
  ProjectWorkspace,
} from '@/utils/projectManagement'
import { useProjectHubI18n } from './projectHubI18n'
import { createProjectHubFork } from './projectHubWorkspaces'
import { hasHistoricalSteps, workspaceStepChoices } from './workspaceStepChoices'
import * as cli from './workspaceCliActions'

export type WorkspaceMenuAction =
  | 'runFlow'
  | 'restartFlow'
  | 'resumeFlow'
  | 'runRange'
  | 'stopFlow'
  | 'forkWorkspace'
  | 'refreshConfig'
  | 'resetFlow'
  | 'exportSignoff'
  | 'archiveWorkspace'

type Action = WorkspaceMenuAction

export function useWorkspaceMenuActions(context: {
  project: () => ProjectManagementProject
  flow: (id: string) => ProjectWorkspaceFlowState | undefined
  disabled: () => boolean
  pinned: (id: string) => boolean
  close: () => void
  refresh: () => Promise<void>
  success: (message: string) => void
  error: (error: unknown) => void
}) {
  const t = useProjectHubI18n()
  const store = useBackgroundOperationStore()
  const { requestConfirmation } = useConfirmDialog()
  const pending = ref(new Set<string>())
  const dialog = ref<{ id: string; kind: 'runRange' | 'forkWorkspace' }>()
  watch(
    () => context.project().path,
    () => {
      dialog.value = undefined
    },
  )
  const workspace = computed(() =>
    context.project().workspaces.find((w) => w.id === dialog.value?.id),
  )
  const steps = computed(() =>
    workspace.value
      ? workspaceStepChoices(workspace.value, context.flow(workspace.value.id))
      : [],
  )
  function operation(w: ProjectWorkspace) {
    return store.operations.find(
      (op) =>
        ['queued', 'running'].includes(op.state) &&
        normalizeLocalPath(op.workspaceDirectory) === normalizeLocalPath(w.workspacePath),
    )
  }
  function running(w: ProjectWorkspace) {
    return Boolean(operation(w) || context.flow(w.id)?.running)
  }
  function deleteLocked(w: ProjectWorkspace) {
    return (
      pending.value.has(w.workspacePath) ||
      running(w) ||
      hasHistoricalSteps(w, context.flow(w.id))
    )
  }
  function disabled(w: ProjectWorkspace, action: Action) {
    if (action === 'stopFlow')
      return (
        !operation(w) ||
        Boolean(operation(w)?.cancelRequested) ||
        pending.value.has(w.workspacePath)
      )
    return (
      (action !== 'exportSignoff' && hasHistoricalSteps(w, context.flow(w.id))) ||
      context.disabled() ||
      pending.value.has(w.workspacePath) ||
      (w.status === 'archived' && action !== 'exportSignoff') ||
      (action !== 'forkWorkspace' && running(w)) ||
      (action === 'archiveWorkspace' && context.pinned(w.id))
    )
  }
  function execution(w: ProjectWorkspace): Action[] {
    const states = Object.values(context.flow(w.id)?.steps ?? {})
    const finished = states.length
      ? states.every((s) => ['success', 'warning', 'skipped', 'reused'].includes(s))
      : w.status === 'success' ||
        w.status === 'warning' ||
        w.flowStatusHint.state === 'success'
    const started = states.length
      ? states.some((s) => s !== 'unstart')
      : ['success', 'failed', 'warning', 'in_progress'].includes(w.status) ||
        w.flowStatusHint.state === 'failed'
    const actions: Action[] = [finished ? 'restartFlow' : 'runFlow']
    if (started && !running(w) && w.status !== 'archived') actions.push('resumeFlow')
    actions.push('runRange')
    if (operation(w)) actions.push('stopFlow')
    return actions
  }
  async function dispatch(
    w: ProjectWorkspace,
    action: Action,
    options?: cli.RunOptions | cli.ForkOptions,
  ) {
    context.close()
    if (disabled(w, action)) return
    const project = context.project()
    if ((action === 'runRange' || action === 'forkWorkspace') && !options) {
      dialog.value = { id: w.id, kind: action }
      return
    }
    dialog.value = undefined
    if (action === 'resetFlow' || action === 'archiveWorkspace') {
      const accepted = await requestConfirmation({
        title: t(action),
        message: t(action === 'resetFlow' ? 'resetConfirm' : 'archiveConfirm', {
          id: w.id,
        }),
        confirmLabel: t(action),
        cancelLabel: t('cancel'),
        tone: 'warn',
      })
      const latest = context
        .project()
        .workspaces.find((item) => item.workspacePath === w.workspacePath)
      if (
        !accepted ||
        project.path !== context.project().path ||
        !latest ||
        disabled(latest, action)
      )
        return
    }
    pending.value.add(w.workspacePath)
    try {
      switch (action) {
        case 'runFlow':
        case 'restartFlow':
        case 'resumeFlow':
          await cli.runProjectHubWorkspaceFlow(
            w.workspacePath,
            action === 'restartFlow'
              ? { rerun: true }
              : action === 'resumeFlow'
                ? { resume: true }
                : {},
          )
          break
        case 'runRange':
          if (!options || 'target' in options) return
          if ('step' in options)
            await cli.runProjectHubWorkspaceStep(w.workspacePath, options)
          else await cli.runProjectHubWorkspaceFlow(w.workspacePath, options)
          break
        case 'stopFlow': {
          const op = operation(w)
          if (!op) return
          await store.cancelOperation(op)
          break
        }
        case 'forkWorkspace':
          if (!options || !('target' in options)) return
          await createProjectHubFork(
            project,
            w,
            options.fromStep,
            { id: options.target, sets: [] },
            options.toStep,
          )
          break
        case 'refreshConfig':
          await cli.refreshProjectHubWorkspaceConfig(w.workspacePath)
          break
        case 'resetFlow':
          await cli.resetProjectHubWorkspaceFlow(w.workspacePath)
          break
        case 'archiveWorkspace':
          await cli.archiveProjectHubWorkspace(project.path, w.id)
          break
        case 'exportSignoff':
          if (!(await cli.exportProjectHubWorkspaceSignoff(w.workspacePath, w.id))) return
      }
      await context.refresh()
      context.success(t('actionDone', { action: t(action), id: w.id }))
    } catch (error) {
      context.error(error)
    } finally {
      pending.value.delete(w.workspacePath)
    }
  }
  return { execution, dispatch, disabled, deleteLocked, steps, workspace, dialog }
}
