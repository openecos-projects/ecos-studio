import { ui } from '@/i18n/messages'
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { getActivePinia } from 'pinia'
import {
  isProjectManifestType,
  joinLocalPath,
  normalizeLocalPath,
  type LocalRtlCreateProjectResult,
} from '@ecos-studio/shared'
import { useWorkspace } from '@/composables/useWorkspace'
import { aiWorkspaceApi } from '@/api/aiWorkspace'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { rememberProjectHistoryEntry } from '@/utils/projectHistory'
import { readProjectManagementManifest } from '@/utils/projectManagementRead'
import { workspaceRouteQueryFromProjectContext } from '@/utils/projectManifestRegistration'

export type LocalProjectLaunchMode = 'workspace' | 'autopilot' | 'run'

export type LocalProjectTarget = LocalRtlCreateProjectResult & {
  workspacePath?: string
}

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
  const created = ref<LocalProjectTarget>()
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
    result: LocalProjectTarget,
    modeOrAutopilot: boolean | LocalProjectLaunchMode = false,
  ) {
    const launchMode = resolveLocalProjectLaunchMode(modeOrAutopilot)
    created.value = result
    const explicitWorkspacePath =
      'workspacePath' in result && typeof result.workspacePath === 'string'
        ? result.workspacePath.trim()
        : ''
    const path =
      explicitWorkspacePath || joinLocalPath(result.projectPath, result.workspaceId)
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
    if (!opened) throw Error(ui('工程已创建，请重试打开工作区 ·') + ' ' + path)
    // openProject records the workspace. Project Hub discovers its manifest by root.
    const manifest = await readProjectManagementManifest(result.projectPath).catch(
      () => null,
    )
    const historyRoot = manifest?.root_path
      ? normalizeLocalPath(manifest.root_path)
      : result.projectPath
    const fallbackName =
      projectContext.projectName.trim() ||
      normalizeLocalPath(result.projectPath).split('/').at(-1) ||
      result.workspaceId
    try {
      await rememberProjectHistoryEntry({
        id: historyRoot,
        path: historyRoot,
        name: manifest?.name?.trim() || fallbackName,
        lastOpened,
        projectType: isProjectManifestType(manifest?.project_type)
          ? manifest.project_type
          : 'backend',
        pdk: manifest?.base_design?.pdk,
        topModule: manifest?.base_design?.top_module,
      })
    } catch {
      showToast({
        severity: 'warn',
        summary: ui('工作区已打开，但未能保存工程历史'),
        detail: result.projectPath,
      })
    }
    try {
      if (getActivePinia()) {
        useBackgroundOperationStore().rememberProject(historyRoot)
      }
    } catch {
      // Ignore when Pinia or the background operation store is unavailable in tests.
    }
    const routeQuery = {
      ...workspaceRouteQueryFromProjectContext(path, projectContext),
      ...(result.workspaceId ? { workspaceId: result.workspaceId } : {}),
    }
    await router.push({
      path: launchMode === 'autopilot' ? '/workspace/autopilot' : '/workspace/home',
      query:
        launchMode === 'autopilot'
          ? {
              ...routeQuery,
              launch: '1',
            }
          : routeQuery,
    })
    close()
    if (launchMode === 'run' && options?.runAllFlow) {
      await options.runAllFlow({ rerun: false })
    }
  }
  return { busy, error, target, name, created, suggestName, perform, pickTarget, open }
}
