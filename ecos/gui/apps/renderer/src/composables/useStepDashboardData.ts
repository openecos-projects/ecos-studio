import { staleStepEvidence } from '@/components/step-dashboard/qorMetricPresentation'
import type {
  BackendWorkspaceArtifactContent,
  BackendWorkspaceStepDetailResult,
  WorkspaceArtifactDescriptor,
  WorkspaceStepDetail,
} from '@ecos-studio/shared'
import { computed, onScopeDispose, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { onWorkspaceRerunPrepared } from '@/composables/homeRunArtifacts'
import { useWorkspace } from '@/composables/useWorkspace'
import { getDesktopApi } from '@/platform/desktop'
import { mapWithConcurrency } from '@/views/project-management/asyncConcurrency'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { preferredSnapshotLayoutImage } from './snapshotLayoutImage'
import {
  snapshotStepDashboardData,
  applyTimingArtifacts,
  type StepDashboardData,
} from './stepDashboardSnapshot'

interface DashboardEntry {
  data: StepDashboardData
  generation: number
  contextId: string
  artifactRevision: number
  timingPathArtifacts: Map<string, WorkspaceArtifactDescriptor>
  loadedTimingCorners: Set<string>
}

const stepDashboardCache = new Map<string, DashboardEntry>()

function revokeDashboardData(data: StepDashboardData): void {
  if (data.layoutUrl?.startsWith('blob:')) URL.revokeObjectURL(data.layoutUrl)
}

function cacheKey(
  projectPath: string,
  contextId: string,
  step: string,
  revision: number,
): string {
  return `${projectPath.replace(/\\/g, '/')}\u0000${contextId}\u0000${step.toLowerCase()}\u0000${revision}`
}

export function clearStepDashboardDataCache(): void {
  for (const { data } of stepDashboardCache.values()) revokeDashboardData(data)
  stepDashboardCache.clear()
}

function clearStepDashboardDataForRerun(
  projectPath: string,
  affectedSteps: readonly string[],
): void {
  const workspace = projectPath.replace(/\\/g, '/')
  const affected = new Set(affectedSteps.map((step) => step.trim().toLowerCase()))
  for (const key of stepDashboardCache.keys()) {
    const [cachedWorkspace, , cachedStep] = key.split('\u0000')
    if (
      cachedWorkspace === workspace &&
      (!affected.size || affected.has(cachedStep ?? ''))
    ) {
      const cached = stepDashboardCache.get(key)
      if (cached) revokeDashboardData(cached.data)
      stepDashboardCache.delete(key)
    }
  }
}

function readyDetail(
  result: BackendWorkspaceStepDetailResult,
  contextId: string,
  revision: number,
): WorkspaceStepDetail | null {
  return result.workspaceContextId === contextId &&
    result.workspaceRevision === revision &&
    (result.detail.status === 'ready' || result.detail.status === 'partial')
    ? result.detail.data
    : null
}

export function useStepDashboardData() {
  const route = useRoute()
  const { currentProject } = useWorkspace()
  const session = useBackendWorkspaceSession()
  const data = ref<StepDashboardData | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const timingDetailErrors = ref<Record<string, string>>({})
  const timingDetailLoading = ref<string[]>([])
  const timingPathLoads = new Map<string, Promise<void>>()
  let activeEntry: DashboardEntry | null = null
  let requestVersion = 0
  let lastViewKey: string | null = null

  const currentStep = computed(() => {
    const param = route.params.step
    if (typeof param === 'string' && param) return param
    const segments = route.path.split('/').filter(Boolean)
    return segments[segments.length - 1] ?? ''
  })

  function committedRevision(): number | null {
    const section = session.projection.data?.revision
    return section?.status === 'ready' || section?.status === 'partial'
      ? section.data.workspaceRevision
      : null
  }

  function clearTimingArtifacts(): void {
    activeEntry = null
    timingDetailErrors.value = {}
    timingDetailLoading.value = []
    timingPathLoads.clear()
  }

  function setTimingLoading(corner: string, active: boolean): void {
    const values = new Set(timingDetailLoading.value)
    if (active) values.add(corner)
    else values.delete(corner)
    timingDetailLoading.value = [...values]
  }

  function setTimingError(corner: string, code: string | null): void {
    const errors = { ...timingDetailErrors.value }
    if (code) errors[corner] = code
    else delete errors[corner]
    timingDetailErrors.value = errors
  }

  async function loadTimingCorner(corner: string): Promise<void> {
    const entry = activeEntry
    if (entry?.loadedTimingCorners.has(corner)) return
    const artifact = entry?.timingPathArtifacts.get(corner)
    if (!entry || !artifact) {
      setTimingError(corner, 'TIMING_ARTIFACT_UNAVAILABLE')
      return
    }
    const { contextId, artifactRevision: revision } = entry
    const key = `${contextId}\u0000${revision}\u0000${corner}`
    const pending = timingPathLoads.get(key)
    if (pending) return await pending
    const version = requestVersion
    const isCurrent = () =>
      version === requestVersion && entry.generation === session.generation
    const request = (async () => {
      setTimingLoading(corner, true)
      setTimingError(corner, null)
      try {
        const result = await getDesktopApi().backendWorkspace.getArtifact({
          artifactId: artifact.artifactId,
          workspaceContextId: contextId,
          workspaceRevision: revision,
        })
        if (!isCurrent()) return
        if (
          result.workspaceContextId !== contextId ||
          result.workspaceRevision !== revision ||
          result.artifact.status !== 'ready' ||
          result.artifact.data.artifactId !== artifact.artifactId
        ) {
          setTimingError(
            corner,
            result.artifact.issues[0]?.code ?? 'TIMING_ARTIFACT_UNAVAILABLE',
          )
          return
        }
        const detail = result.artifact.data.timingPaths
        if (!detail || detail.corner !== corner || !data.value) {
          setTimingError(corner, 'TIMING_ARTIFACT_INVALID')
          return
        }
        applyTimingArtifacts(data.value, [], [detail])
        entry.loadedTimingCorners.add(corner)
      } catch {
        if (isCurrent()) setTimingError(corner, 'TIMING_ARTIFACT_READ_FAILED')
      } finally {
        if (isCurrent()) setTimingLoading(corner, false)
      }
    })()
    timingPathLoads.set(key, request)
    try {
      await request
    } finally {
      if (timingPathLoads.get(key) === request) timingPathLoads.delete(key)
    }
  }

  async function refresh(force = true): Promise<void> {
    const generation = session.generation
    const projectPath = currentProject.value?.path
    const stepId = currentStep.value
    const contextId = session.workspaceContextId
    const revision = committedRevision()
    const version = ++requestVersion
    clearTimingArtifacts()
    const viewKey =
      projectPath && contextId && stepId
        ? `${projectPath.replace(/\\/g, '/')}\u0000${contextId}\u0000${stepId.toLowerCase()}`
        : null
    const viewChanged = viewKey !== lastViewKey
    lastViewKey = viewKey
    if (!projectPath || !stepId || !contextId || revision === null) {
      if (viewChanged) data.value = null
      error.value = revision === null ? 'WORKSPACE_REVISION_UNAVAILABLE' : null
      loading.value = false
      return
    }
    const key = cacheKey(projectPath, contextId, stepId, revision)
    const cached = stepDashboardCache.get(key)
    error.value = null
    if (cached?.generation === generation && !force) {
      activeEntry = cached
      data.value = cached.data
      loading.value = false
      return
    }
    if (viewChanged) data.value = null
    loading.value = true
    try {
      const result = await getDesktopApi().backendWorkspace.getStepDetail({
        stepId,
        workspaceContextId: contextId,
        workspaceRevision: revision,
      })
      if (version !== requestVersion) return
      const detail = readyDetail(result, contextId, revision)
      if (!detail) {
        error.value = result.detail.issues[0]?.code ?? 'WORKSPACE_STEP_DETAIL_UNAVAILABLE'
        return
      }
      const stale = staleStepEvidence(detail)
      const artifacts = stale ? stale.artifacts : detail.artifacts
      const artifactRevision = stale ? stale.workspaceRevision : revision
      const readArtifact = async ({
        artifactId,
      }: WorkspaceArtifactDescriptor): Promise<BackendWorkspaceArtifactContent | null> => {
        if (version !== requestVersion) return null
        const artifact = await getDesktopApi().backendWorkspace.getArtifact({
          artifactId,
          workspaceContextId: contextId,
          workspaceRevision: artifactRevision,
        })
        if (
          version !== requestVersion ||
          artifact.workspaceContextId !== contextId ||
          artifact.workspaceRevision !== artifactRevision ||
          artifact.artifact.status !== 'ready' ||
          artifact.artifact.data.artifactId !== artifactId
        ) {
          return null
        }
        return artifact.artifact.data
      }
      const available = artifacts.filter((a) => a.availability === 'available')
      const layout = preferredSnapshotLayoutImage(available)
      const timingPathArtifacts = new Map<string, WorkspaceArtifactDescriptor>()
      for (const descriptor of available) {
        if (descriptor.kind === 'timing_paths' && descriptor.timingCorner) {
          timingPathArtifacts.set(descriptor.timingCorner, descriptor)
        }
      }
      const eager = [
        ...available.filter((a) => a.kind === 'qor_summary' || a.kind === 'qor_hotspots'),
        ...(layout ? [layout] : []),
        ...available
          .filter(
            (a) =>
              (a.kind === 'timing_summary' || a.kind === 'timing_paths') &&
              !a.timingCorner,
          )
          .slice(0, 32),
      ]
      const contents = await mapWithConcurrency(eager, 4, readArtifact)
      if (version !== requestVersion || session.generation !== generation) return

      const analysis = stale ? stale.analysis : detail.analysis
      const timingSummaries = []
      const timingPaths = []
      for (const artifact of contents) {
        if (artifact?.summary) analysis.summary = artifact.summary
        if (artifact?.hotspots) analysis.hotspots = artifact.hotspots
        if (artifact?.timingSummary) timingSummaries.push(artifact.timingSummary)
        if (artifact?.timingPaths) timingPaths.push(artifact.timingPaths)
      }
      const next = snapshotStepDashboardData(detail)
      applyTimingArtifacts(next, timingSummaries, timingPaths)
      if (layout) {
        const image = contents.find((a) => a?.artifactId === layout.artifactId)
        if (image?.bytes) {
          next.layoutUrl = URL.createObjectURL(
            new Blob([image.bytes.slice()], { type: image.mimeType }),
          )
        } else next.layoutAvailability = 'stale'
      }
      const previous = stepDashboardCache.get(key)
      if (previous) revokeDashboardData(previous.data)
      activeEntry = {
        data: next,
        generation,
        contextId,
        artifactRevision,
        timingPathArtifacts,
        loadedTimingCorners: new Set(timingPaths.map((path) => path.corner)),
      }
      stepDashboardCache.set(key, activeEntry)
      data.value = next
    } catch (cause) {
      if (version !== requestVersion) return
      error.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      if (version === requestVersion) loading.value = false
    }
  }

  const unregisterRerun = onWorkspaceRerunPrepared((event) => {
    const projectPath = currentProject.value?.path
    if (
      !projectPath ||
      projectPath.replace(/\\/g, '/') !== event.projectPath.replace(/\\/g, '/')
    ) {
      return
    }
    clearStepDashboardDataForRerun(projectPath, event.affectedSteps)
    if (
      !event.affectedSteps.length ||
      event.affectedSteps.some(
        (step) => step.toLowerCase() === currentStep.value.toLowerCase(),
      )
    ) {
      requestVersion += 1
      clearTimingArtifacts()
      loading.value = false
      data.value = null
    }
  })

  watch(
    [
      currentStep,
      () => currentProject.value?.path,
      () => session.workspaceContextId,
      () => session.generation,
      committedRevision,
    ],
    () => void refresh(false),
    { immediate: true },
  )

  onScopeDispose(() => {
    requestVersion += 1
    timingPathLoads.clear()
    unregisterRerun()
  })

  return {
    currentStep,
    data,
    error,
    loadTimingCorner,
    loading,
    refresh,
    timingDetailErrors,
    timingDetailLoading,
  }
}
