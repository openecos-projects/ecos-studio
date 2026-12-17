import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { joinLocalPath, type LocalRtlCreateProjectResult } from '@ecos-studio/shared'
import { useWorkspace } from '@/composables/useWorkspace'
import { aiWorkspaceApi } from '@/api/aiWorkspace'
import { workspaceRouteQueryFromProjectContext } from '@/utils/projectManifestRegistration'

export function useLocalProject(close: () => void) {
  const { openProject } = useWorkspace()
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
  async function open(result: LocalRtlCreateProjectResult, autopilot = false) {
    created.value = result
    const path = joinLocalPath(result.projectPath, result.workspaceId)
    const projectContext = { projectRoot: result.projectPath, projectName: name.value }
    const opened = await openProject(
      { id: path, path, name: result.workspaceId, lastOpened: new Date() },
      { projectContext },
    )
    if (!opened) throw Error('工程已创建，请重试打开工作区 · ' + path)
    await router.push({
      path: autopilot ? '/workspace/autopilot' : '/workspace/home',
      query: autopilot
        ? { launch: '1' }
        : workspaceRouteQueryFromProjectContext(path, projectContext),
    })
    close()
  }
  return { busy, error, target, name, created, suggestName, perform, pickTarget, open }
}
