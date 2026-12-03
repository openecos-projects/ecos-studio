import { computed, onScopeDispose, ref, watch } from 'vue'
import { eccFlowStepKey, type WorkspaceResourceIndex } from '@ecos-studio/shared'
import { getWorkspaceResourceIndexApi } from '@/api/workspaceResources'
import { useWorkspace } from '@/composables/useWorkspace'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { readOptionalProjectTextFile } from '@/utils/projectFiles'
import { getDesktopApi } from '@/platform/desktop'

const inFlightIndexes = new Map<string, Promise<WorkspaceResourceIndex>>()

async function workspaceStepFeaturePath(
  indexKey: string,
  stepId: string,
): Promise<string | undefined> {
  let pending = inFlightIndexes.get(indexKey)
  if (!pending) {
    pending = getWorkspaceResourceIndexApi().finally(() =>
      inFlightIndexes.delete(indexKey),
    )
    inFlightIndexes.set(indexKey, pending)
  }
  const index = await pending
  if (index.status === 'error') throw new Error(index.messages.join('\n'))
  const feature = index.flow.steps.find(
    (step) => eccFlowStepKey(step.name) === eccFlowStepKey(stepId),
  )?.resources.feature.step
  return feature?.exists ? feature.path : undefined
}

export function useWorkspaceJsonFile<T>(
  path: string | { stepId: string },
  parse: (value: unknown) => T | null,
  invalidMessage: string,
  stepId?: string,
  artifactKind?: string,
) {
  const { currentProject, resourceVersions } = useWorkspace()
  const session = useBackendWorkspaceSession()
  const data = ref<T | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  let requestVersion = 0

  const revision = computed(() => {
    const value = session.projection.data?.revision
    return value?.status === 'ready' || value?.status === 'partial'
      ? value.data.workspaceRevision
      : null
  })

  async function load(): Promise<void> {
    const projectPath = currentProject.value?.path
    const version = ++requestVersion
    const flow = session.projection.data?.flow
    const artifacts = session.projection.data?.artifacts
    const artifact =
      artifactKind && (artifacts?.status === 'ready' || artifacts?.status === 'partial')
        ? artifacts.data.items.find(
            (item) =>
              item.stepId === stepId &&
              item.kind === artifactKind &&
              item.availability === 'available',
          )
        : undefined
    const directory =
      flow?.status === 'ready' || flow?.status === 'partial'
        ? flow.data.steps.find((step) => step.name === stepId)?.directory
        : undefined
    if (!projectPath || (artifactKind && !artifact)) {
      data.value = null
      loading.value = false
      error.value = null
      return
    }

    loading.value = true
    error.value = null
    try {
      let text: string | null = null
      if (artifact) {
        const workspaceContextId = session.workspaceContextId
        const workspaceRevision = artifact.sourceRevision ?? revision.value
        if (workspaceContextId && workspaceRevision !== null) {
          const result = await getDesktopApi().backendWorkspace.getArtifact({
            artifactId: artifact.artifactId,
            workspaceContextId,
            workspaceRevision,
          })
          if (
            result.workspaceContextId === workspaceContextId &&
            result.workspaceRevision === workspaceRevision &&
            result.artifact.status === 'ready'
          )
            text = result.artifact.data.text ?? null
        }
      } else {
        const indexKey = JSON.stringify([
          projectPath,
          revision.value,
          session.generation,
          resourceVersions.value.all,
        ])
        const resolvedPath =
          typeof path !== 'string'
            ? await workspaceStepFeaturePath(indexKey, path.stepId)
            : directory
              ? `${directory}/${path}`
              : stepId
                ? await workspaceStepFeaturePath(indexKey, stepId)
                : path
        if (version !== requestVersion) return
        text = resolvedPath
          ? await readOptionalProjectTextFile(resolvedPath, { projectPath })
          : null
      }
      if (version !== requestVersion) return
      if (!text) {
        data.value = null
        return
      }
      const parsed = parse(JSON.parse(text) as unknown)
      data.value = parsed
      if (!parsed) error.value = invalidMessage
    } catch (cause) {
      if (version !== requestVersion) return
      data.value = null
      error.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      if (version === requestVersion) loading.value = false
    }
  }

  watch(
    [
      () => currentProject.value?.path ?? '',
      revision,
      () => session.generation,
      () => resourceVersions.value.all,
      () => session.projection.data?.artifacts,
      () => (artifactKind ? undefined : session.projection.data?.flow),
    ],
    () => void load(),
    {
      immediate: true,
    },
  )
  onScopeDispose(() => {
    requestVersion += 1
  })

  return { data, loading, error, refresh: load }
}
