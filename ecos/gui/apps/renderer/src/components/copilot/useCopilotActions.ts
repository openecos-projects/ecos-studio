import { ui } from '@/i18n/messages'
import type { AiActionSuggestion } from '@ecos/ai-core'
import { normalizeLocalPath } from '@ecos-studio/shared'
import { inject, ref } from 'vue'
import { routerKey } from 'vue-router'
import { sameFlowStepName } from '@/api/type'
import { buildChipViewerOpenRequest } from '../drawingAreaChipViewer'
import { getOptionalDesktopApi } from '@/platform/desktop'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useCopilotStore } from '@/stores/copilotStore'
import { rememberWorkspaceManagementReturnRoute } from '@/utils/workspaceNavigation'
import { projectSourcePath } from '../workbench-v2/logSourceLinks'
import { workbenchQuery } from '../workbench-v2/workbenchNavigation'

export function useCopilotActions(workspace: () => string | null | undefined) {
  const router = inject(routerKey, null)
  const store = useCopilotStore()
  const session = useBackendWorkspaceSession()
  const actionError = ref('')
  function resolveFlowStep(step: string, source: string): string {
    const flow =
      session.workspacePath &&
      normalizeLocalPath(session.workspacePath) === normalizeLocalPath(source)
        ? session.projection.data?.flow
        : undefined
    const steps = flow && 'data' in flow ? flow.data?.steps : undefined
    return steps?.find((item) => sameFlowStepName(item.stepId, step))?.stepId ?? step
  }
  async function dispatch(action: AiActionSuggestion, source = workspace()) {
    if (!source || source !== workspace()) return
    const layout = action.kind === 'jump_layout'
    if (layout && store.visualBusy) return
    if (layout) store.visualBusy = action.id
    actionError.value = ''
    const step = action.stepId
    try {
      if (action.kind === 'prompt' && action.prompt) {
        store.openWithPrompt(action.prompt, source)
      } else if (action.kind === 'fork_and_run') {
        store.openWithPrompt(
          ui('请预览以下修复，在副本中从') +
            ' ' +
            step +
            ' ' +
            ui('验证，先说明变更和风险，等待确认。') +
            ' ' +
            action.sets?.join('\n'),
          source,
        )
      } else if (action.kind === 'jump_step' && router) {
        const { query } = router.currentRoute.value
        if (action.id === 'logs') {
          await router.push({
            path: '/workspace/home',
            query: workbenchQuery(query, 'logs', { step }),
          })
        } else if (step && /^[\w@-]+$/.test(step)) {
          await router.push({
            path: '/workspace/home',
            query: workbenchQuery(query, 'flow', {
              step: resolveFlowStep(step, source),
            }),
          })
        }
      } else if (action.kind === 'jump_layout' || action.kind === 'open_file') {
        const api = getOptionalDesktopApi()
        const context = (await api?.copilot?.getStatus())?.activeContext
        if (
          !api ||
          !context ||
          source !== workspace() ||
          source !== context.workspacePath
        )
          throw Error(ui('请先打开对应的工作区。'))
        if (action.kind === 'jump_layout') {
          if (action.layoutTarget) {
            if (step) await store.focusLayoutTarget({ ...action.layoutTarget }, { step })
            else await store.focusLayoutTarget({ ...action.layoutTarget })
            return true
          } else if (step) {
            await api.chipViewer.open(buildChipViewerOpenRequest(source, step))
          }
        } else {
          const root = context.projectRoot
          const file =
            root && action.filePath && projectSourcePath(action.filePath, root, source)
          if (!router || !root || !file || !context.workspaceId)
            throw Error(ui('无法在当前项目中打开此文件。'))
          rememberWorkspaceManagementReturnRoute(router.currentRoute.value)
          await router.push({
            path: '/workspace/projects',
            query: {
              projectRoot: root,
              hubTab: 'sources',
              file,
              ...(action.line && Number.isSafeInteger(action.line) && action.line > 0
                ? { line: String(action.line) }
                : {}),
              returnWs: context.workspaceId,
              returnWsPath: source,
            },
          })
        }
      }
    } catch (cause) {
      if (source === workspace())
        actionError.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      if (layout) store.visualBusy = null
    }
  }
  function openLog(stepId?: string | null) {
    return dispatch({
      kind: 'jump_step',
      id: 'logs',
      stepId: stepId || undefined,
      label: ui('查看日志'),
    })
  }
  return { dispatch, openLog, actionError }
}
