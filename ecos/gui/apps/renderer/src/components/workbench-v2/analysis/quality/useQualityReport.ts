import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import type {
  QualityAnalysisReport,
  QualityAnalysisRequest,
  QualityAnalysisResult,
} from '@ecos-studio/shared'

export type QualityLocation =
  | { kind: 'timing'; path: QualityAnalysisReport['timing']['paths'][number] }
  | { kind: 'drc'; rule: string; layer: string | null }
  | { kind: 'lvs' }

// A lost Web grant is a transport condition, separate from ECC report failures.
export type QualityReadResult = QualityAnalysisResult | { ok: false; error: 'access' }

export interface QualitySource {
  read: (query: QualityAnalysisRequest, signal: AbortSignal) => Promise<QualityReadResult>
  locate: (target: QualityLocation) => Promise<void>
}

type ReadError = Extract<QualityReadResult, { ok: false }>['error']

/** The host keys this instance by project, workspace and result revision. */
export function useQualityReport(source: QualitySource, revision?: number) {
  const report = shallowRef<QualityAnalysisReport>()
  const request = shallowRef<QualityAnalysisRequest>({})
  const pending = ref(false)
  const error = ref<ReadError>()
  const locationError = ref(false)
  const locating = ref(false)
  const lifecycle = new AbortController()

  async function read(options: QualityAnalysisRequest, expectedRevision?: number) {
    if (pending.value || lifecycle.signal.aborted) return
    const query = { ...options }
    if (expectedRevision == null) delete query.expectedRevision
    else query.expectedRevision = expectedRevision
    pending.value = true
    error.value = undefined
    locationError.value = false
    try {
      const result = await source.read(query, lifecycle.signal)
      if (lifecycle.signal.aborted) return
      if (!result.ok) {
        if (result.error === 'access') {
          report.value = undefined
          request.value = {}
        }
        error.value = result.error
      } else if (
        expectedRevision != null &&
        result.report.workspaceRevision !== expectedRevision
      ) {
        error.value = 'stale'
      } else {
        report.value = result.report
        request.value = query
      }
    } catch {
      // Never render raw IPC exceptions, request bodies or local paths.
      if (!lifecycle.signal.aborted) error.value = 'unavailable'
    } finally {
      pending.value = false
    }
  }

  async function locate(target: QualityLocation) {
    if (!report.value || locating.value || pending.value || error.value === 'stale')
      return
    locating.value = true
    locationError.value = false
    try {
      await source.locate(target)
    } catch {
      locationError.value = true
    } finally {
      locating.value = false
    }
  }

  function preview(query: QualityAnalysisRequest) {
    if (!report.value || error.value === 'stale') return
    void read(query, report.value.workspaceRevision)
  }

  function refresh() {
    // A changed baseline must be reloaded before the user can revalidate edits.
    if (error.value === 'stale') {
      report.value = undefined
      request.value = {}
    }
    void read(request.value, report.value?.workspaceRevision)
  }

  onMounted(() => void read({}, revision))
  onBeforeUnmount(() => lifecycle.abort())
  return {
    report,
    request,
    pending,
    error,
    refresh,
    preview,
    locate,
    locating,
    locationError,
  }
}
