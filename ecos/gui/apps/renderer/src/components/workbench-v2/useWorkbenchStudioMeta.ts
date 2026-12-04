import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import {
  normalizeLocalPath,
  type ProjectManifest,
  type ProjectStudioMeta,
  type StudioMetaPatch,
  type WorkspaceAnnotation,
  type WorkspaceOverviewIdentity,
  type WorkspaceIterationSnapshot,
} from '@ecos-studio/shared'
import { studioMetaApi } from '@/api/studioMeta'
import { resolveProjectRouteContextForWorkspace } from '@/utils/projectManifestRegistration'

export function useWorkbenchStudioMeta(options: {
  path: Readonly<Ref<string | undefined>>
  sessionId: () => string | undefined
  identity: Readonly<Ref<WorkspaceOverviewIdentity | undefined>>
  manifest: Readonly<Ref<ProjectManifest | null>>
  report: (error: unknown) => void
}) {
  const metadata = shallowRef<ProjectStudioMeta>()
  const context = shallowRef<{ projectRoot: string; projectName?: string } | null>(null)
  const saving = ref(false)
  let queue = Promise.resolve()
  let resolution = Promise.resolve<typeof context.value>(null)
  const entry = computed(() =>
    options.manifest.value?.workspaces.find(
      ({ workspace_path }) =>
        normalizeLocalPath(workspace_path) ===
        normalizeLocalPath(options.path.value ?? ''),
    ),
  )
  const workspaceId = computed(() => {
    const identity = options.identity.value
    const projectedId =
      identity?.displayPath &&
      normalizeLocalPath(identity.displayPath) !==
        normalizeLocalPath(options.path.value ?? '')
        ? undefined
        : identity?.workspaceId
    return (
      entry.value?.workspace_id ??
      projectedId ??
      options.path.value?.split(/[/\\]/).filter(Boolean).pop()
    )
  })

  watch(
    [options.path, options.sessionId],
    ([path], _, cleanup) => {
      let current = true
      cleanup(() => {
        current = false
      })
      context.value = null
      metadata.value = undefined
      resolution = path
        ? resolveProjectRouteContextForWorkspace(path)
        : Promise.resolve(null)
      void resolution
        .then(async (resolved) => {
          if (!current || !resolved) return
          context.value = resolved
          const meta = await studioMetaApi.read(resolved.projectRoot)
          if (current && !metadata.value) metadata.value = meta
        })
        .catch((error) => {
          if (current) options.report(error)
        })
    },
    { immediate: true, flush: 'sync' },
  )

  function update(root: string, patch: StudioMetaPatch): Promise<void> {
    const write = queue.then(async () => {
      const meta = await studioMetaApi.update(root, patch)
      if (context.value?.projectRoot === root) metadata.value = meta
    })
    queue = write.catch(() => undefined)
    return write
  }

  async function saveAnnotation(annotation: WorkspaceAnnotation) {
    const root = context.value?.projectRoot
    const id = workspaceId.value
    if (!root || !id || saving.value) return
    saving.value = true
    try {
      await update(root, { workspaceAnnotations: { [id]: annotation } })
    } catch (error) {
      options.report(error)
    } finally {
      saving.value = false
    }
  }

  async function recordIteration(
    sets: string[],
    source: NonNullable<WorkspaceIterationSnapshot['source']>,
    label: string,
  ) {
    const id = workspaceId.value
    if (!id || !sets.length) return
    const snapshot = {
      id: crypto.randomUUID(),
      workspaceId: id,
      sets,
      source,
      label,
      createdAt: new Date().toISOString(),
    }
    try {
      const resolved = await resolution
      if (resolved) await update(resolved.projectRoot, { iterations: [snapshot] })
    } catch (error) {
      options.report(error)
    }
  }

  const annotation = computed(
    () => metadata.value?.workspaceAnnotations[workspaceId.value ?? ''],
  )
  const snapshots = computed(() =>
    (metadata.value?.iterations ?? [])
      .filter((item) => item.workspaceId === workspaceId.value && item.sets.length)
      .slice()
      .reverse(),
  )

  return {
    context,
    workspaceId,
    metadata,
    saving,
    annotation,
    snapshots,
    update,
    saveAnnotation,
    recordIteration,
  }
}
