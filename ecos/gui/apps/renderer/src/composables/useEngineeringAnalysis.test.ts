import { effectScope, nextTick, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { expect, vi, it, afterEach } from 'vitest'
import type {
  EngineeringAnalysisDomain,
  EngineeringAnalysisRequest,
  WorkspaceEngineeringAnalysisSnapshot,
} from '@ecos-studio/shared'
import { fixture } from '@/components/workbench-v2/analysis/analysisFixtures'
import { useEngineeringAnalysis } from './useEngineeringAnalysis'

const { api, read } = vi.hoisted(() => ({ api: vi.fn(), read: vi.fn() }))
vi.mock('@/platform/desktop', () => ({ getOptionalDesktopApi: api }))
function start(domain: EngineeringAnalysisDomain = 'timing') {
  const scope = effectScope()
  const path = ref('/projects/hhl')
  const revision = ref(1)
  const tab = ref<EngineeringAnalysisDomain | 'convergence' | 'overview' | null>(domain)
  const result = scope.run(() => useEngineeringAnalysis(path, revision, tab))!
  return { ...result, path, revision, tab, scope }
}
function connect() {
  api.mockReturnValue({ backendWorkspace: { readEngineeringAnalysis: read } })
  read.mockImplementation(
    async ({ workspacePath, domain }: EngineeringAnalysisRequest) => {
      const data = fixture()
      return domain && domain !== 'all'
        ? { workspacePath, [domain]: data[domain] }
        : { ...data, workspacePath }
    },
  )
}
afterEach(() => vi.resetAllMocks())
it('merges domain reads and fills only missing domains for overview', async () => {
  connect()
  const state = start()
  expect(state.loading.value).toBe(true)
  await flushPromises()
  state.tab.value = 'power'
  await flushPromises()
  state.tab.value = 'timing'
  await flushPromises()
  expect(read).toHaveBeenCalledTimes(2)
  expect(state.snapshot.value?.power?.emir.available).toBe(true)
  state.tab.value = 'overview'
  await flushPromises()
  expect(read.mock.calls.map(([request]) => request.domain)).toEqual([
    'timing',
    'power',
    'physical',
    'verification',
  ])
  expect(state.snapshot.value).toEqual(fixture())
  state.tab.value = 'convergence'
  await flushPromises()
  expect(read).toHaveBeenCalledTimes(4)
  state.scope.stop()
})
it('invalidates a full snapshot on revision, manual refresh, workspace switch or close', async () => {
  connect()
  const state = start('all')
  await flushPromises()
  state.tab.value = 'physical'
  await flushPromises()
  expect(read).toHaveBeenCalledTimes(1)
  state.revision.value++
  await flushPromises()
  expect(state.snapshot.value?.power).toBeUndefined()
  await state.refresh()
  expect(read).toHaveBeenCalledTimes(3)
  state.path.value = '/projects/b'
  await flushPromises()
  expect(state.snapshot.value?.workspacePath).toBe('/projects/b')
  expect(read).toHaveBeenLastCalledWith({
    workspacePath: '/projects/b',
    domain: 'physical',
  })
  state.path.value = ''
  await nextTick()
  expect(state.snapshot.value).toBeNull()
  state.scope.stop()
})
it('deduplicates in-flight reads and discards late results even on same-workspace refresh', async () => {
  connect()
  let finish!: (data: WorkspaceEngineeringAnalysisSnapshot) => void
  read.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  const state = start()
  state.tab.value = null
  await nextTick()
  state.tab.value = 'timing'
  await nextTick()
  expect(read).toHaveBeenCalledTimes(1)
  await state.refresh()
  finish({ workspacePath: 'stale' })
  await flushPromises()
  expect(state.snapshot.value?.workspacePath).toBe('/projects/hhl')
  expect(state.loading.value).toBe(false)
  state.scope.stop()
})
it('isolates a stale failure from a new workspace and retries current failures', async () => {
  connect()
  let reject!: (error: Error) => void
  read.mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail
    }),
  )
  const state = start()
  state.path.value = '/new'
  await flushPromises()
  reject(new Error('stale'))
  await flushPromises()
  expect(state.error.value).toBeNull()
  read.mockRejectedValueOnce(new Error('unreadable'))
  await state.refresh()
  expect(state.error.value).toContain('unreadable')
  await state.refresh()
  expect(state.error.value).toBeNull()
  expect(state.snapshot.value?.workspacePath).toBe('/new')
  state.scope.stop()
})
it('tolerates a missing bridge or an older desktop', async () => {
  const state = start()
  await flushPromises()
  expect(state.loading.value).toBe(false)
  api.mockReturnValue({ backendWorkspace: {} })
  await state.refresh()
  expect(state.error.value).toBeNull()
  expect(state.snapshot.value).toBeNull()
  state.scope.stop()
})
