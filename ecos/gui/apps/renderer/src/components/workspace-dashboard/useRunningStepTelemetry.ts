import { computed, ref, watch, type ComputedRef } from 'vue'
import type { EccRuntimeOperation, WorkspaceStepDetail } from '@ecos-studio/shared'
import { sameFlowStepName } from '@/api/type'
import { formatLiveRuntime } from '@/components/workbench/flowLogTitle'
import { getDesktopApi } from '@/platform/desktop'
import type { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'

export function useRunningStepTelemetry(
  running: ComputedRef<Set<string>>,
  session: ReturnType<typeof useBackendWorkspaceSession>,
  operation: () => EccRuntimeOperation | undefined,
  runtimeSeconds: (id: string) => number | undefined,
) {
  const now = ref(Date.now())
  const starts = new Map<string, number>()
  const detailStages = ref(new Map<string, WorkspaceStepDetail['subflow']['steps']>())
  const runId = () => operation()?.operationId
  const context = () => session.workspaceContextId
  watch(
    [context, runId, running],
    ([workspace, run, ids], [previousWorkspace, previousRun]) => {
      if (workspace !== previousWorkspace || run !== previousRun) starts.clear()
      now.value = Date.now()
      for (const id of starts.keys()) if (!ids.has(id)) starts.delete(id)
      for (const id of ids) {
        if (!starts.has(id)) starts.set(id, now.value - (runtimeSeconds(id) ?? 0) * 1000)
      }
    },
    { immediate: true },
  )
  watch(
    () => running.value.size > 0,
    (active, _, cleanup) => {
      if (!active) return
      const timer = setInterval(() => {
        now.value = Date.now()
      }, 1000)
      cleanup(() => clearInterval(timer))
    },
    { immediate: true },
  )

  const revision = computed(() => {
    const section = session.projection.data?.revision
    if (section?.status === 'ready' || section?.status === 'partial')
      return section.data.workspaceRevision
  })
  // Membership, run identity, and committed revision control detail reads independently of the clock.
  watch(
    [context, revision, runId, () => JSON.stringify([...running.value])],
    async ([workspaceContextId, workspaceRevision], _, cleanup) => {
      detailStages.value.clear()
      if (!workspaceContextId || workspaceRevision === undefined) return
      let current = true
      cleanup(() => {
        current = false
      })
      await Promise.all(
        [...running.value].map(async (stepId) => {
          try {
            const result = await getDesktopApi().backendWorkspace.getStepDetail({
              workspaceContextId,
              workspaceRevision,
              stepId,
            })
            if (
              !current ||
              result.workspaceContextId !== workspaceContextId ||
              result.workspaceRevision !== workspaceRevision
            )
              return
            const detail = result.detail
            if (
              (detail.status === 'ready' || detail.status === 'partial') &&
              detail.data.step.state === 'running' &&
              detail.data.subflow.status === 'available'
            ) {
              detailStages.value.set(stepId, detail.data.subflow.steps)
            }
          } catch {
            // Partial workspaces can publish a running step before its detail is readable.
          }
        }),
      )
    },
    { immediate: true },
  )

  return computed(() => {
    const cards = new Map<
      string,
      { liveElapsed: string; liveStageHint?: string; subflowRatio?: number }
    >()
    const op = operation()
    for (const id of running.value) {
      const stages =
        Object.entries(op?.subflows ?? {}).find(([key]) =>
          sameFlowStepName(key, id),
        )?.[1] ?? detailStages.value.get(id)
      const progress = op?.liveProgress
      const message =
        progress && sameFlowStepName(progress.step, id) ? progress.message : ''
      const elapsed = formatLiveRuntime(now.value - (starts.get(id) ?? now.value))
      cards.set(id, {
        liveElapsed: elapsed.replace(/^00:/, ''),
        liveStageHint:
          message ||
          stages?.find((stage) => /^(ongoing|running)$/i.test(stage.state))?.name,
        subflowRatio: stages?.length
          ? stages.filter((stage) =>
              /^(success|succeeded|complete|completed|skipped|warning)$/i.test(
                stage.state,
              ),
            ).length / stages.length
          : undefined,
      })
    }
    return cards
  })
}
