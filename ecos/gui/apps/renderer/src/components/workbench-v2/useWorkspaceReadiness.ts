import { computed, onScopeDispose, ref, watch } from 'vue'
import type { WorkspaceCheckResult } from '@ecos-studio/shared'
import { getOptionalDesktopApi } from '@/platform/desktop'

export function useWorkspaceReadiness(
  context: () => { projectPath?: string | null; workspacePath?: string },
  revision: () => string,
) {
  const result = ref<WorkspaceCheckResult>()
  const busy = ref<'fast' | 'deep'>()
  let generation = 0
  let timer: ReturnType<typeof setTimeout>
  function clear() {
    ++generation
    clearTimeout(timer)
    busy.value = undefined
  }
  async function check(mode: 'fast' | 'deep') {
    clear()
    const { projectPath, workspacePath } = context()
    if (!projectPath || !workspacePath) return
    const current = generation
    busy.value = mode
    try {
      const next = await getOptionalDesktopApi()?.diagnostics?.checkWorkspaceReadiness({
        projectPath,
        workspacePath,
        mode,
      })
      if (generation === current) result.value = next
    } catch {
      if (generation === current) result.value = undefined
    } finally {
      if (generation === current) busy.value = undefined
    }
  }
  watch(
    [() => context().projectPath, () => context().workspacePath, revision],
    () => {
      clear()
      result.value = undefined
      timer = setTimeout(() => void check('fast'), 250)
    },
    { immediate: true, flush: 'sync' },
  )
  onScopeDispose(clear)
  const steps = computed(() => {
    const report = result.value
    if (!report || report.status === 'ready') return []
    return [
      ...new Set(
        [
          report.earliestBlockedStep,
          ...report.checks
            .filter((c) => c.status === 'blocker' || c.status === 'warning')
            .map((c) => c.step),
        ].filter((s): s is string => !!s),
      ),
    ]
  })
  return { result, busy, check, steps }
}
