import { ref, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue'
import type {
  EngineeringAnalysisDomain,
  WorkspaceEngineeringAnalysisSnapshot,
} from '@ecos-studio/shared'
import { getOptionalDesktopApi } from '@/platform/desktop'

type Domain = EngineeringAnalysisDomain | 'overview' | 'convergence' | null | undefined
type Snapshot = WorkspaceEngineeringAnalysisSnapshot
const domains = ['timing', 'physical', 'verification', 'power'] as const

/** One merged snapshot per active workspace revision. A null domain pauses reads. */
export function useEngineeringAnalysis(
  workspacePath: MaybeRefOrGetter<string | null | undefined>,
  revision: MaybeRefOrGetter<string | number | null | undefined> = 0,
  domain: MaybeRefOrGetter<Domain> = 'all',
) {
  const snapshot = shallowRef<Snapshot | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  let pending = new Map<EngineeringAnalysisDomain, Promise<void>>()
  let sequence = 0

  function reset() {
    pending = new Map()
    snapshot.value = null
    error.value = null
    loading.value = false
  }

  function read(path: string, key: EngineeringAnalysisDomain) {
    const cache = pending
    const existing = cache.get('all') ?? cache.get(key)
    if (existing) return existing
    const api = getOptionalDesktopApi()?.backendWorkspace
    if (!api?.readEngineeringAnalysis) return Promise.resolve()
    const request = api
      .readEngineeringAnalysis({ workspacePath: path, domain: key })
      .then((result) => {
        if (pending === cache) snapshot.value = { ...snapshot.value, ...result }
      })
      .finally(() => cache.delete(key))
    cache.set(key, request)
    return request
  }

  async function load() {
    const ticket = ++sequence
    const path = toValue(workspacePath)
    const active = toValue(domain)
    const key = active === 'overview' ? 'all' : active
    loading.value = false
    error.value = null
    if (!path || !key || key === 'convergence') return
    const missing = domains.filter((id) => !snapshot.value?.[id])
    if (key === 'all' ? !missing.length : snapshot.value?.[key]) return
    loading.value = true
    try {
      if (key === 'all' && (snapshot.value || pending.size)) {
        await Promise.all(missing.map((id) => read(path, id)))
      } else await read(path, key)
    } catch (reason) {
      if (ticket === sequence) error.value = String(reason)
    } finally {
      if (ticket === sequence) loading.value = false
    }
  }

  function refresh() {
    reset()
    return load()
  }
  watch(
    [() => toValue(workspacePath), () => toValue(revision), () => toValue(domain)],
    ([path, rev], [oldPath, oldRev]) => {
      if (path !== oldPath || rev !== oldRev) reset()
      void load()
    },
    { immediate: true },
  )
  return { snapshot, loading, error, refresh }
}
