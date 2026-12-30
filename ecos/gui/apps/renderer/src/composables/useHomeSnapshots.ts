import { type WorkspaceArtifactDescriptor } from '@ecos-studio/shared'
import { onScopeDispose, ref, watch } from 'vue'
import { onWorkspaceRerunPrepared } from './homeRunArtifacts'
import { useWorkspace } from './useWorkspace'
import { getDesktopApi } from '@/platform/desktop'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'

export interface HomeLayoutThumbnail {
  id: string
  kind: 'layout'
  label: string
  step: string
  url: string | null
  hasGeometry: boolean
  materializable?: boolean
  availability: WorkspaceArtifactDescriptor['availability']
  reason: string | null
}

type GetArtifact = ReturnType<typeof getDesktopApi>['backendWorkspace']['getArtifact']
const pendingLayouts = new Map<string, ReturnType<GetArtifact>>()
function readLayout(cacheId: string, request: Parameters<GetArtifact>[0]) {
  const pending = pendingLayouts.get(cacheId)
  if (pending) return pending
  const task = getDesktopApi()
    .backendWorkspace.getArtifact(request)
    .finally(() => {
      if (pendingLayouts.get(cacheId) === task) pendingLayouts.delete(cacheId)
    })
  pendingLayouts.set(cacheId, task)
  return task
}

const layoutUrls = new Map<string, { url: string; blob: Blob }>()
const latestPreviewByWorkspace = new Map<string, { url: string; sourceUrl: string }>()
const previewVersion = ref(0)

function workspaceKey(path?: string | null): string {
  return path?.replace(/\\/g, '/').replace(/\/+$/g, '') ?? ''
}

function revoke(url: string): void {
  if (url.startsWith('blob:')) URL.revokeObjectURL(url)
}

export function clearHomeSnapshotCache(): void {
  for (const { url } of layoutUrls.values()) revoke(url)
  pendingLayouts.clear()
  layoutUrls.clear()
}

export function clearWorkspacePreviewCache(path: string): void {
  const key = workspaceKey(path)
  const preview = latestPreviewByWorkspace.get(key)
  if (!preview) return
  revoke(preview.url)
  latestPreviewByWorkspace.delete(key)
  previewVersion.value += 1
}

export function latestWorkspaceLayoutThumbnail(workspacePath?: string): string | null {
  void previewVersion.value
  const key = workspaceKey(workspacePath)
  const preview = latestPreviewByWorkspace.get(key)
  if (!preview) return null
  latestPreviewByWorkspace.delete(key)
  latestPreviewByWorkspace.set(key, preview)
  return preview.url
}

function rememberWorkspacePreview(
  key: string,
  layout: { url: string; blob: Blob },
): void {
  const previous = latestPreviewByWorkspace.get(key)
  const preview =
    previous?.sourceUrl === layout.url
      ? previous
      : { url: URL.createObjectURL(layout.blob), sourceUrl: layout.url }
  if (previous && previous !== preview) revoke(previous.url)
  latestPreviewByWorkspace.delete(key)
  latestPreviewByWorkspace.set(key, preview)
  if (latestPreviewByWorkspace.size > 4) {
    const oldest = latestPreviewByWorkspace.keys().next().value!
    clearWorkspacePreviewCache(oldest)
  } else if (previous !== preview) {
    previewVersion.value += 1
  }
}

onWorkspaceRerunPrepared(({ projectPath }) => clearWorkspacePreviewCache(projectPath))

function availableArtifacts(
  artifacts: WorkspaceArtifactDescriptor[],
  kind: string,
): WorkspaceArtifactDescriptor[] {
  return artifacts.filter(
    (artifact) => artifact.kind === kind && artifact.availability === 'available',
  )
}

export function useHomeSnapshots() {
  const { currentProject } = useWorkspace()
  const session = useBackendWorkspaceSession()
  const layoutThumbnails = ref<HomeLayoutThumbnail[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)
  let requestVersion = 0
  let lastViewKey: string | null = null

  async function refresh(): Promise<void> {
    const key = workspaceKey(currentProject.value?.path)
    const contextId = session.workspaceContextId
    const overview = session.projection.data
    const revisionSection = overview?.revision
    const artifactSection = overview?.artifacts
    const flowSection = overview?.flow
    const revision =
      revisionSection?.status === 'ready' || revisionSection?.status === 'partial'
        ? revisionSection.data.workspaceRevision
        : null
    const version = ++requestVersion
    const viewKey = key && contextId ? `${key}\u0000${contextId}` : null
    const viewChanged = viewKey !== lastViewKey
    lastViewKey = viewKey
    if (
      !key ||
      !contextId ||
      revision === null ||
      !artifactSection ||
      (artifactSection.status !== 'ready' && artifactSection.status !== 'partial') ||
      !flowSection ||
      (flowSection.status !== 'ready' && flowSection.status !== 'partial')
    ) {
      if (viewChanged) {
        clearHomeSnapshotCache()
        layoutThumbnails.value = []
      }
      error.value = revision === null ? 'WORKSPACE_REVISION_UNAVAILABLE' : null
      loading.value = false
      return
    }

    const artifacts = artifactSection.data.items
    const successfulSteps = new Set(
      flowSection.data.steps
        .filter((step) => step.state === 'succeeded' || step.state === 'skipped')
        .map((step) => step.stepId.trim().toLowerCase()),
    )
    const images = artifacts.filter(
      (artifact) =>
        artifact.kind === 'layout_image' &&
        artifact.availability !== 'missing' &&
        artifact.stepId &&
        (artifact.sourceRevision !== undefined ||
          successfulSteps.has(artifact.stepId.trim().toLowerCase())),
    )

    const geometries = availableArtifacts(artifacts, 'layout_geometry').filter(
      (artifact) =>
        artifact.stepId && successfulSteps.has(artifact.stepId.trim().toLowerCase()),
    )
    const geometryByStep = new Map(
      geometries.map((artifact) => [artifact.stepId!.trim().toLowerCase(), artifact]),
    )
    const imageSteps = new Set(
      images
        .filter((image) => image.availability === 'available')
        .map((image) => image.stepId!.trim().toLowerCase()),
    )
    const entries = [
      ...images.filter(
        (image) =>
          image.availability === 'available' ||
          !geometryByStep.has(image.stepId!.trim().toLowerCase()),
      ),
      ...geometries.filter(
        (geometry) => !imageSteps.has(geometry.stepId!.trim().toLowerCase()),
      ),
    ]
    loading.value = true
    error.value = null
    try {
      const thumbnails = await Promise.all(
        entries.map(async (artifact) => {
          const step = artifact.stepId!.trim()
          const geometry = geometryByStep.get(step.toLowerCase())
          const materializable = geometry?.materializable === true
          const thumbnail = (
            url: string | null,
            availability: WorkspaceArtifactDescriptor['availability'] = artifact.availability,
            reason: string | null = null,
          ): HomeLayoutThumbnail => ({
            id: artifact.artifactId,
            kind: 'layout',
            label: `${step} Layout`,
            step,
            url,
            hasGeometry: !!geometry && !materializable,
            ...(materializable && { materializable }),
            availability,
            reason,
          })
          if (
            artifact.kind === 'layout_geometry' ||
            artifact.availability !== 'available'
          )
            return thumbnail(null)
          const readFailed = (reason: string) =>
            geometry
              ? {
                  ...thumbnail(null),
                  id: geometry.artifactId,
                  availability: geometry.availability,
                }
              : thumbnail(null, 'stale', reason)
          const artifactRevision = artifact.sourceRevision ?? revision
          const cacheId = `${contextId}:${session.generation}:${artifactRevision}:${artifact.artifactId}`
          let layout = layoutUrls.get(cacheId)
          if (!layout) {
            let result
            try {
              result = await readLayout(cacheId, {
                artifactId: artifact.artifactId,
                workspaceContextId: contextId,
                workspaceRevision: artifactRevision,
              })
            } catch (cause) {
              if (!geometry) throw cause
              return readFailed('ARTIFACT_READ_FAILED')
            }
            if (
              version !== requestVersion ||
              result.workspaceContextId !== contextId ||
              result.workspaceRevision !== artifactRevision
            ) {
              return null
            }
            if (result.artifact.status !== 'ready') {
              return readFailed(result.artifact.issues[0]?.code ?? 'ARTIFACT_READ_FAILED')
            }
            if (
              result.artifact.data.artifactId !== artifact.artifactId ||
              !result.artifact.data.bytes
            ) {
              return readFailed('ARTIFACT_READ_FAILED')
            }
            const existing = layoutUrls.get(cacheId)
            if (existing) return thumbnail(existing.url, artifact.availability)
            const { bytes, mimeType } = result.artifact.data
            const blob = new Blob([bytes.slice()], { type: mimeType })
            const url = URL.createObjectURL(blob)
            if (version !== requestVersion) {
              revoke(url)
              return null
            }
            layout = { url, blob }
            const previous = layoutUrls.get(cacheId)
            if (previous) revoke(previous.url)
            layoutUrls.set(cacheId, layout)
          }
          return thumbnail(layout.url, artifact.availability)
        }),
      )
      if (version !== requestVersion) return
      const next = thumbnails.filter(
        (thumbnail): thumbnail is HomeLayoutThumbnail => thumbnail !== null,
      )
      const retained = new Set<string>()
      let latestUrl: string | undefined
      for (const { url } of next) {
        if (url) {
          retained.add(url)
          latestUrl = url
        }
      }
      for (const [cacheId, layout] of layoutUrls) {
        const { url } = layout
        if (url === latestUrl && key === workspaceKey(session.workspacePath)) {
          rememberWorkspacePreview(key, layout)
        }
        if (!retained.has(url)) {
          revoke(url)
          layoutUrls.delete(cacheId)
        }
      }
      layoutThumbnails.value = next
    } catch (cause) {
      if (version !== requestVersion) return
      error.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      if (version === requestVersion) loading.value = false
    }
  }

  const unregisterRerun = onWorkspaceRerunPrepared(({ projectPath }) => {
    if (workspaceKey(projectPath) !== workspaceKey(currentProject.value?.path)) return
    requestVersion += 1
    clearHomeSnapshotCache()
    layoutThumbnails.value = []
  })

  watch(
    () => [
      currentProject.value?.path ?? '',
      session.workspaceContextId,
      session.generation,
      session.projection.data?.revision?.status === 'ready'
        ? session.projection.data.revision.data.workspaceRevision
        : null,
    ],
    () => void refresh(),
    { immediate: true },
  )

  onScopeDispose(() => {
    requestVersion += 1
    unregisterRerun()
  })

  return { error, layoutThumbnails, loading, refresh }
}

export function cachedHomeLayoutThumbnail(
  contextId: string,
  generation: number,
  revision: number,
  artifacts: readonly WorkspaceArtifactDescriptor[],
): string | null {
  for (const artifact of artifacts.slice().reverse()) {
    if (artifact.kind !== 'layout_image' || artifact.availability !== 'available')
      continue
    const key = `${contextId}:${generation}:${artifact.sourceRevision ?? revision}:${artifact.artifactId}`
    const layout = layoutUrls.get(key)
    if (layout) return layout.url
  }
  return null
}
