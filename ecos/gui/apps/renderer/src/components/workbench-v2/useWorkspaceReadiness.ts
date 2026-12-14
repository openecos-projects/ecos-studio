import { computed, onScopeDispose, ref, watch } from 'vue'
import { eccFlowStepKey, type WorkspaceCheckResult } from '@ecos-studio/shared'
import type { FailureDiagnosis } from './failureDiagnosis'
import { getOptionalDesktopApi } from '@/platform/desktop'

export function readinessIssues(
  result?: WorkspaceCheckResult,
  diagnosis?: FailureDiagnosis,
) {
  if (result?.availability !== 'checked' || result.status === 'ready') return []
  return result.checks
    .filter(
      (check) =>
        ['blocker', 'warning', 'notice'].includes(check.status) &&
        !(
          diagnosis?.code === check.id &&
          eccFlowStepKey(diagnosis.causeStep ?? diagnosis.step ?? '') ===
            eccFlowStepKey(check.step ?? '')
        ),
    )
    .sort(
      (left, right) =>
        Number(right.status === 'blocker') - Number(left.status === 'blocker'),
    )
}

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
