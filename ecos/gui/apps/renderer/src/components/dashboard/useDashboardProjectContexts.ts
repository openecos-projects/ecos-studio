import { normalizeLocalPath } from '@ecos-studio/shared'
import { onScopeDispose, shallowReactive, watch } from 'vue'
import type { Project } from '@/types'
import { resolveProjectRouteContextForWorkspace } from '@/utils/projectManifestRegistration'
import type { DashboardProjectContext } from './dashboardModel'

export function useDashboardProjectContexts(history: () => readonly Project[]) {
  const contexts = shallowReactive(new Map<string, DashboardProjectContext>())
  const requests = new Map<string, { path: string; started: boolean }>()
  const inFlight = new Set<string>()
  let disposed = false

  function drain(): void {
    if (disposed) return
    for (const [key, request] of requests) {
      if (inFlight.size >= 3) break
      if (request.started || inFlight.has(key)) continue
      request.started = true
      inFlight.add(key)
      void resolve(key, request)
    }
  }

  async function resolve(key: string, request: { path: string }): Promise<void> {
    try {
      const context = await resolveProjectRouteContextForWorkspace(request.path)
      if (context && !disposed && requests.get(key) === request)
        contexts.set(key, context)
    } catch {
      // An unresolved workspace can still be opened directly from its card.
    } finally {
      inFlight.delete(key)
      drain()
    }
  }

  watch(
    history,
    (projects) => {
      const paths = new Map<string, string>()
      for (const { path } of projects) {
        const key = normalizeLocalPath(path)
        if (key && !paths.has(key)) paths.set(key, path)
      }
      for (const key of requests.keys()) {
        if (paths.has(key)) continue
        requests.delete(key)
        contexts.delete(key)
      }
      for (const [key, path] of paths) {
        if (!requests.has(key)) requests.set(key, { path, started: false })
      }
      drain()
    },
    { immediate: true },
  )

  onScopeDispose(() => {
    disposed = true
    requests.clear()
  })
  return contexts
}
