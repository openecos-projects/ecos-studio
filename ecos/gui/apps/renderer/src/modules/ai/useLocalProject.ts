import { ref } from 'vue'
import { useRouter } from 'vue-router'
import {
  joinLocalPath,
  normalizeLocalPath,
  type LocalRtlCreateProjectResult,
} from '@ecos-studio/shared'
import { useWorkspace } from '@/composables/useWorkspace'
import { aiWorkspaceApi } from '@/api/aiWorkspace'
import { rememberProjectHistoryEntry } from '@/utils/projectHistory'
import { workspaceRouteQueryFromProjectContext } from '@/utils/projectManifestRegistration'

export type LocalProjectLaunchMode = 'workspace' | 'autopilot' | 'run'

export interface UseLocalProjectOptions {
  /** Sanctioned desktop flow runner invoked after opening when launch mode is `'run'`. */
  runAllFlow?: (options?: { rerun?: boolean }) => Promise<unknown>
}

export function resolveLocalProjectLaunchMode(
  modeOrAutopilot: boolean | LocalProjectLaunchMode = false,
): LocalProjectLaunchMode {
  if (modeOrAutopilot === true) return 'autopilot'
  if (modeOrAutopilot === false) return 'workspace'
  return modeOrAutopilot
}

export function useLocalProject(close: () => void, options?: UseLocalProjectOptions) {
  const { openProject, showToast } = useWorkspace()
  const router = useRouter()
  const busy = ref(false)
  const error = ref('')
  const target = ref('')
  const name = ref('')
  const created = ref<LocalRtlCreateProjectResult>()
  function suggestName(top: string) {
    name.value = (/^\p{L}/u.test(top) ? top : 'chip_' + top)
      .replaceAll('$', '_')
      .slice(0, 80)
  }
  async function perform(task: () => Promise<void>) {
    if (busy.value) return
    busy.value = true
    error.value = ''
    try {
      await task()
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      busy.value = false
    }
  }
  async function pickTarget(suggestedParent?: string) {
    const selection = await aiWorkspaceApi.pickLocalRtl({
      kind: 'target',
      ...(suggestedParent ? { suggestedParent } : {}),
    })
    if (selection.canceled || !selection.paths[0]) return false
    target.value = selection.paths[0]
    return true
  }
  async function open(
    result: LocalRtlCreateProjectResult,
    modeOrAutopilot: boolean | LocalProjectLaunchMode = false,
  ) {
    const launchMode = resolveLocalProjectLaunchMode(modeOrAutopilot)
    created.value = result
    const path = joinLocalPath(result.projectPath, result.workspaceId)
    const projectContext = { projectRoot: result.projectPath, projectName: name.value }
    const lastOpened = new Date()
    const opened = await openProject(
      {
        id: path,
        path,
        name:
          name.value && name.value !== result.workspaceId
            ? `${name.value} · ${result.workspaceId}`
            : name.value || result.workspaceId,
        lastOpened,
      },
      { projectContext },
    )
    if (!opened) throw Error('工程已创建，请重试打开工作区 · ' + path)
    // openProject records the workspace. Project Hub discovers its manifest by root.
    try {
      await rememberProjectHistoryEntry({
        id: result.projectPath,
        path: result.projectPath,
        name:
          projectContext.projectName.trim() ||
          normalizeLocalPath(result.projectPath).split('/').at(-1) ||
          result.workspaceId,
        lastOpened,
      })
    } catch {
      showToast({
        severity: 'warn',
        summary: '工作区已打开，但未能保存工程历史',
        detail: result.projectPath,
      })
    }
    await router.push({
      path: launchMode === 'autopilot' ? '/workspace/autopilot' : '/workspace/home',
      query:
        launchMode === 'autopilot'
          ? {
              ...workspaceRouteQueryFromProjectContext(path, projectContext),
              launch: '1',
            }
          : workspaceRouteQueryFromProjectContext(path, projectContext),
    })
    close()
    if (launchMode === 'run' && options?.runAllFlow) {
      await options.runAllFlow({ rerun: false })
    }
  }
  return { busy, error, target, name, created, suggestName, perform, pickTarget, open }
}
