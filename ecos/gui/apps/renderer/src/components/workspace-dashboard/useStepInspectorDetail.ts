import { computed, shallowRef, watch } from 'vue'
import type {
  BackendWorkspaceStepDetailRequest,
  WorkspaceStepDetail,
} from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'

type DetailRead =
  | { status: 'loading' }
  | { status: 'ready'; data: WorkspaceStepDetail }
  | { status: 'unavailable'; message: string }

export function useStepInspectorDetail(
  source: () => { stepId: string; workspacePath: string; workspaceRevision?: number },
  enabled: () => boolean,
) {
  const session = useBackendWorkspaceSession()
  const revision = computed(() => {
    const section = session.projection.data?.revision
    return (
      source().workspaceRevision ??
      (section?.status === 'ready' || section?.status === 'partial'
        ? section.data.workspaceRevision
        : undefined)
    )
  })
  const identity = computed(() =>
    JSON.stringify([
      source().workspacePath,
      session.workspaceContextId,
      revision.value,
      source().stepId,
    ]),
  )
  const scope = computed(() => JSON.stringify([identity.value, session.generation]))
  const request = computed<BackendWorkspaceStepDetailRequest | null>(() => {
    const { workspaceContextId } = session
    return workspaceContextId && revision.value !== undefined
      ? { workspaceContextId, workspaceRevision: revision.value, stepId: source().stepId }
      : null
  })
  const result = shallowRef<{ scope: string; read: DetailRead }>()
  const read = computed(() =>
    result.value?.scope === scope.value ? result.value.read : null,
  )

  watch(
    [scope, enabled],
    async ([requestScope, active], _, onCleanup) => {
      if (!active || read.value) return
      const args = request.value
      if (!args) {
        result.value = {
          scope: requestScope,
          read: {
            status: 'unavailable',
            message: 'No committed step details are available.',
          },
        }
        return
      }
      let cancelled = false
      // A pending read can still be reused when moving between data tabs.
      onCleanup(() => {
        cancelled = true
        if (
          result.value?.scope === requestScope &&
          result.value.read.status === 'loading'
        ) {
          result.value = undefined
        }
      })
      const save = (value: DetailRead) => {
        if (!cancelled && scope.value === requestScope) {
          result.value = { scope: requestScope, read: value }
        }
      }
      save({ status: 'loading' })
      try {
        const response = await getDesktopApi().backendWorkspace.getStepDetail(args)
        const detail = response.detail
        if (
          response.workspaceContextId === args.workspaceContextId &&
          response.workspaceRevision === args.workspaceRevision &&
          (detail.status === 'ready' || detail.status === 'partial')
        ) {
          save({ status: 'ready', data: detail.data })
        } else {
          save({
            status: 'unavailable',
            message: detail.issues[0]?.detail ?? 'Step details are unavailable.',
          })
        }
      } catch (error) {
        save({
          status: 'unavailable',
          message: error instanceof Error ? error.message : String(error),
        })
      }
    },
    { immediate: true },
  )

  return { identity, scope, request, revision, read }
}
