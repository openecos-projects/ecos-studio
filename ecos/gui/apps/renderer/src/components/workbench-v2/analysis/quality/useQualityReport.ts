import { ref, shallowRef, watch, toValue, type MaybeRefOrGetter } from 'vue'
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
export function useQualityReport(
  source: MaybeRefOrGetter<QualitySource | undefined>,
  revision?: number,
  initial: MaybeRefOrGetter<QualityAnalysisRequest> = {},
) {
  const report = shallowRef<QualityAnalysisReport>()
  const request = shallowRef<QualityAnalysisRequest>({})
  const pending = ref(false)
  const error = ref<ReadError>()
  let signal: AbortSignal

  async function read(options: QualityAnalysisRequest, expectedRevision?: number) {
    const reader = toValue(source)
    const current = signal
    if (!reader || pending.value || current.aborted) return
    const query = { ...options }
    if (expectedRevision == null) delete query.expectedRevision
    else query.expectedRevision = expectedRevision
    pending.value = true
    error.value = undefined

    try {
      const result = await reader.read(query, current)
      if (current.aborted) return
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
      if (!current.aborted) error.value = 'unavailable'
    } finally {
      if (!current.aborted) pending.value = false
    }
  }

  function preview(query: QualityAnalysisRequest) {
    if (error.value === 'stale') return
    // The Hub can recover from an unavailable default baseline by selecting
    // another workspace. Parameter previews always require a loaded revision.
    if (!report.value && (revision != null || query.overrides?.length)) return
    void read(query, report.value?.workspaceRevision)
  }

  function refresh() {
    // A changed baseline must be reloaded before the user can revalidate edits.
    if (error.value === 'stale') {
      report.value = undefined
      request.value = toValue(initial)
    }
    void read(request.value, report.value?.workspaceRevision)
  }

  watch(
    [() => toValue(source), () => toValue(initial)],
    ([reader, query], _, cleanup) => {
      const lifecycle = new AbortController()
      signal = lifecycle.signal
      cleanup(() => lifecycle.abort())
      report.value = undefined
      request.value = query
      error.value = undefined
      pending.value = false
      if (reader) void read(query, revision)
    },
    { immediate: true },
  )
  return { report, request, pending, error, refresh, preview }
}
