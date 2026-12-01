import { shallowRef, watch } from 'vue'
import type { BackendWorkspaceStepDetailRequest } from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'

export function useStepInspectorArtifactText(
  request: () => BackendWorkspaceStepDetailRequest | null,
  selectedArtifactId: () => string | undefined,
) {
  const text = shallowRef<string>()
  const loading = shallowRef(false)
  const error = shallowRef<string>()
  watch(
    [request, selectedArtifactId],
    async ([scope, artifactId], _, onCleanup) => {
      text.value = undefined
      error.value = undefined
      loading.value = Boolean(scope && artifactId)
      if (!scope || !artifactId) return
      let cancelled = false
      onCleanup(() => {
        cancelled = true
      })
      try {
        const { workspaceContextId, workspaceRevision } = scope
        const result = await getDesktopApi().backendWorkspace.getArtifact({
          workspaceContextId,
          workspaceRevision,
          artifactId,
        })
        if (cancelled) return
        const artifact = result.artifact
        if (
          result.workspaceContextId === workspaceContextId &&
          result.workspaceRevision === workspaceRevision &&
          (artifact.status === 'ready' || artifact.status === 'partial') &&
          artifact.data.artifactId === artifactId &&
          typeof artifact.data.text === 'string'
        ) {
          text.value = artifact.data.text
        } else {
          error.value =
            artifact.issues[0]?.detail ?? 'This artifact could not be opened as text.'
        }
      } catch (cause) {
        if (!cancelled)
          error.value = cause instanceof Error ? cause.message : String(cause)
      } finally {
        if (!cancelled) loading.value = false
      }
    },
    { immediate: true },
  )
  return { text, loading, error }
}
