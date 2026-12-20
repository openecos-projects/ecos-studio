import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, expect, it, vi } from 'vitest'
import type { EcosupEvent, EcosupState, EcosupTask } from '@ecos-studio/shared'
import { useEcosupStore } from './ecosupStore'

const api = vi.hoisted(() => ({ run: vi.fn(), onProgress: vi.fn() }))
vi.mock('@/platform/desktop', () => ({ getOptionalDesktopApi: () => ({ ecosup: api }) }))
const base: EcosupState = { available: true, dataRoot: '/tools' }
const task: EcosupTask = {
  taskId: 'abc',
  revision: 5,
  origin: 'suite',
  operation: 'install',
  phase: 'downloading',
  components: {},
  downloadedBytes: 12,
  totalBytes: 100,
  cancellable: true,
}
let emit: (event: EcosupEvent) => void
const stop = vi.fn()
beforeEach(() => {
  setActivePinia(createPinia())
  vi.resetAllMocks()
  api.onProgress.mockImplementation((listener) => {
    emit = listener
    return stop
  })
  api.run.mockResolvedValue(base)
})

it('ignores stale status, stale events and duplicate raw events with one subscription per store', async () => {
  const status = Promise.withResolvers<EcosupState>()
  api.run.mockReturnValueOnce(status.promise)
  const store = useEcosupStore()
  expect(store.mode).toBe('detecting')
  emit({
    protocol_version: 1,
    event: 'state',
    state: { ...base, revision: 5, activeTask: task },
  })
  status.resolve({ ...base, revision: 2 })
  await status.promise
  emit({ protocol_version: 1, event: 'state', state: { ...base, revision: 4 } })
  emit({ protocol_version: 1, event: 'complete', ok: true })
  await store.refresh()
  await store.install({ withAgent: true })
  expect(api.run).toHaveBeenCalledTimes(2)
  expect(store.activeTask?.taskId).toBe('abc')
  expect(useEcosupStore().busy).toBe(true)
  expect(api.onProgress).toHaveBeenCalledOnce()
  store.$dispose()
  expect(stop).toHaveBeenCalledOnce()
})

it('aggregates absolute offsets across tools and PDKs, resets one mirror and excludes reuse', async () => {
  const store = useEcosupStore()
  await store.refresh()
  emit({
    protocol_version: 1,
    event: 'plan',
    snapshot_digest: 'hash',
    download_bytes: 300,
    reused_bytes: 40,
    required_disk_bytes: 400,
    available_disk_bytes: 500,
    components: [
      { id: 'ecc', action: 'reuse', bytes: 40 },
      ...['yosys', 'pdk_pkg:a', 'pdk_pkg:b'].map((id) => ({
        id,
        action: 'download' as const,
        bytes: 100,
      })),
    ],
  })
  function report(id: string, bytes: number) {
    emit({
      protocol_version: 1,
      event: 'download_progress',
      component_id: id,
      mirror_id: 'cn',
      resumed: true,
      downloaded_bytes: bytes,
      total_bytes: 100,
      speed_bps: 12,
    })
  }
  report('yosys', 50)
  report('yosys', 75)
  report('pdk_pkg:a', 80)
  report('pdk_pkg:b', 20)
  expect(store.activeTask).toMatchObject({ totalBytes: 300, downloadedBytes: 175 })
  expect(store.componentProgressFor('tool:yosys')?.downloadedBytes).toBe(75)
  expect(store.componentProgressFor('pdk:ics55:managed:1')).toMatchObject({
    totalBytes: 200,
    downloadedBytes: 100,
  })
  emit({
    protocol_version: 1,
    event: 'mirror_switch',
    component_id: 'pdk_pkg:a',
    from_mirror: 'cn',
    to_mirror: 'global',
    reason: 'timeout',
  })
  expect(store.activeTask).toMatchObject({
    downloadedBytes: 95,
    speedBps: 0,
    mirrorId: 'global',
  })
  emit({ protocol_version: 1, event: 'stage', component_id: 'yosys', phase: 'verify' })
  expect(store.componentProgressFor('tool:yosys')?.status).toBe('verifying')
  emit({
    protocol_version: 1,
    event: 'error',
    code: 'CANCELLED',
    recoverable: true,
    previous_active_preserved: true,
    message: 'aborted',
  })
  expect(store.lastResult).toMatchObject({
    outcome: 'cancelled',
    previousActivePreserved: true,
  })
  expect(store.busy).toBe(false)
})
it('targets only the live task, preserving recovery outcomes through IPC rejection', async () => {
  const store = useEcosupStore()
  await store.refresh()
  const pending = Promise.withResolvers<EcosupState>()
  api.run.mockReturnValueOnce(pending.promise)
  const installing = store.install({ tier: 'lite' })
  expect(store.busy).toBe(true)
  await store.doctor()
  emit({
    protocol_version: 1,
    event: 'state',
    state: { ...base, revision: 5, activeTask: task },
  })
  await store.cancel('old')
  expect(api.run).toHaveBeenLastCalledWith({ action: 'install', tier: 'lite' })
  api.run.mockResolvedValueOnce({
    ...base,
    revision: 6,
    activeTask: { ...task, cancellable: false, phase: 'cancelling' },
  })
  await store.cancel()
  expect(api.run).toHaveBeenLastCalledWith({ action: 'cancel', taskId: 'abc' })
  emit({
    protocol_version: 1,
    event: 'state',
    state: {
      ...base,
      revision: 7,
      lastResult: {
        taskId: 'abc',
        operation: 'install',
        completedAt: 'now',
        outcome: 'needs_recovery',
        previousActivePreserved: false,
      },
    },
  })
  pending.reject(Error('IPC rejection'))
  expect(await installing).toBe(false)
  expect(store.lastResult?.outcome).toBe('needs_recovery')
  expect(store.busy).toBe(false)
})
it('inherits migration choices for suite previews and checks for incompatible updates', async () => {
  const migration = {
    previousProfile: 'studio-1',
    tier: 'lite',
    ownership: 'managed',
    ccs: ['all'],
    withCpuSim: true,
    withAgent: false,
    eccOnly: false,
  }
  api.run.mockResolvedValue({ ...base, migration })
  const store = useEcosupStore()
  await store.refresh()
  await store.requestSuitePreview('agent')
  expect(api.run).toHaveBeenLastCalledWith({
    action: 'resolve',
    origin: 'suite',
    preservePdk: true,
    withAgent: true,
    withCpuSim: true,
  })
  expect(store.choices.tier).toBe('lite')
  api.run.mockResolvedValueOnce({
    ...base,
    migration,
    updateInfo: { status: 'incompatible_available', latestTag: 'v2' },
  })
  await store.checkUpdates()
  expect(api.run).toHaveBeenLastCalledWith({ action: 'checkUpdates' })
  expect(store.updateInfo?.latestTag).toBe('v2')
})
