import {
  computed,
  onScopeDispose,
  ref,
  shallowRef,
  toValue,
  watch,
  type MaybeRefOrGetter,
} from 'vue'
import { eccFlowStepKey, type WorkspaceResourceIndex } from '@ecos-studio/shared'
import { getWorkspaceResourceIndexApi } from '@/api/workspaceResources'
import { useWorkspace } from '@/composables/useWorkspace'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { readOptionalProjectTextFile } from '@/utils/projectFiles'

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

export interface UseWorkspaceJsonFileOptions {
  enabled?: MaybeRefOrGetter<boolean>
}

export function useWorkspaceJsonFile<T>(
  path: string | { stepId: string },
  parse: (value: unknown) => T | null,
  invalidMessage: string,
  options: UseWorkspaceJsonFileOptions = {},
) {
  const { currentProject, resourceVersions } = useWorkspace()
  const session = useBackendWorkspaceSession()
  const data = shallowRef<T | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  let requestVersion = 0
  let loadedKey: string | null = null

  const revision = computed(() => {
    const value = session.projection.data?.revision
    return value?.status === 'ready' || value?.status === 'partial'
      ? value.data.workspaceRevision
      : null
  })
  const isEnabled = computed(() =>
    options.enabled === undefined ? true : Boolean(toValue(options.enabled)),
  )

  async function load(force = false): Promise<void> {
    const projectPath = currentProject.value?.path
    if (!projectPath) {
      requestVersion += 1
      loadedKey = null
      data.value = null
      loading.value = false
      error.value = null
      return
    }
    const cacheKey = JSON.stringify([
      projectPath,
      revision.value,
      session.generation,
      resourceVersions.value.all,
    ])
    if (!force && loadedKey === cacheKey) return

    const version = ++requestVersion
    loading.value = true
    error.value = null
    try {
      const resolvedPath =
        typeof path === 'string'
          ? path
          : await workspaceStepFeaturePath(cacheKey, path.stepId)
      if (version !== requestVersion) return
      const text = resolvedPath
        ? await readOptionalProjectTextFile(resolvedPath, { projectPath })
        : null
      if (version !== requestVersion) return
      loadedKey = cacheKey
      if (!text) {
        data.value = null
        return
      }
      const parsed = parse(JSON.parse(text) as unknown)
      data.value = parsed
      if (!parsed) error.value = invalidMessage
    } catch (cause) {
      if (version !== requestVersion) return
      loadedKey = null
      data.value = null
      error.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      if (version === requestVersion) loading.value = false
    }
  }

  watch(
    [
      isEnabled,
      () => currentProject.value?.path,
      revision,
      () => session.generation,
      () => resourceVersions.value.all,
    ],
    ([enabled, projectPath]) => {
      if (!projectPath) {
        void load()
        return
      }
      if (!enabled) return
      void load()
    },
    { immediate: true },
  )
  onScopeDispose(() => {
    requestVersion += 1
  })

  return { data, loading, error, refresh: () => load(true) }
}
