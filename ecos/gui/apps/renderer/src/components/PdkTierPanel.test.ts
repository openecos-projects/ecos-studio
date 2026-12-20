// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useEcosupStore } from '@/stores/ecosupStore'
import { beforeEach, expect, it, vi } from 'vitest'
import type { EcosupEvent } from '@ecos-studio/shared'
import PdkTierPanel from './PdkTierPanel.vue'
import MissingCornerNotice from './MissingCornerNotice.vue'

const api = vi.hoisted(() => ({ run: vi.fn(), onProgress: vi.fn() }))
vi.mock('@/platform/desktop', () => ({ getOptionalDesktopApi: () => ({ ecosup: api }) }))
beforeEach(() => {
  setActivePinia(createPinia())
  api.run.mockReset()
  api.onProgress.mockReset().mockReturnValue(vi.fn())
})
it('previews standard by default, invalidates the plan after changing tiers and adds missing corners', async () => {
  const callbacks = new Set<(event: EcosupEvent) => void>()
  api.onProgress.mockImplementation((listener) => {
    callbacks.add(listener)
    return () => callbacks.delete(listener)
  })
  api.run.mockResolvedValue({ available: true, dataRoot: '/shared' })
  const panel = mount(PdkTierPanel)
  const notice = mount(MissingCornerNotice)
  await flushPromises()
  expect(panel.text()).toContain('195 MB')
  expect(panel.get('[aria-pressed=true]').text()).toContain('standard')
  await panel.get('button.primary').trigger('click')
  expect(api.run).toHaveBeenLastCalledWith({ action: 'resolve', tier: 'standard' })
  await panel.get('.tiers button').trigger('click')
  await panel.get('button.primary').trigger('click')
  expect(api.run).toHaveBeenLastCalledWith({ action: 'resolve', tier: 'lite' })
  await panel.get('button.primary').trigger('click')
  expect(api.run).toHaveBeenLastCalledWith({ action: 'install', tier: 'lite' })
  for (const cb of callbacks)
    cb({ protocol_version: 1, event: 'missing', tier: 'extra', files: ['ss.lib'] })
  await flushPromises()
  expect(notice.text()).toContain('ss.lib')
  await notice.get('button').trigger('click')
  expect(api.run).toHaveBeenLastCalledWith({
    action: 'add',
    tier: 'extra',
    origin: 'missing-corner',
  })
  api.run.mockResolvedValueOnce({
    available: true,
    dataRoot: '/shared',
    profile: 'studio-0.1.0-alpha.12',
    tier: 'standard',
    snapshot: 'a'.repeat(64),
  })
  for (const cb of callbacks) {
    cb({
      protocol_version: 1,
      event: 'error',
      code: 'NET',
      message: 'stale error',
      recoverable: true,
      previous_active_preserved: true,
    })
    cb({
      protocol_version: 1,
      event: 'stage',
      component_id: 'ecos-agent',
      phase: 'verify',
    })
    cb({
      protocol_version: 1,
      event: 'complete',
      ok: true,
      profile: 'studio-0.1.0-alpha.12',
    })
  }
  await flushPromises()
  expect(panel.find('[role="alert"]').exists()).toBe(false)
  expect(panel.text()).toContain('studio-0.1.0-alpha.12')
  panel.unmount()
  notice.unmount()
  expect(callbacks.size).toBe(1)
  useEcosupStore().$dispose()
  expect(callbacks.size).toBe(0)
})

it('keeps legacy setup hidden while detecting and shows tier coverage, additive options and update guidance', async () => {
  const status = Promise.withResolvers<object>()
  api.run.mockReturnValueOnce(status.promise)
  const panel = mount(PdkTierPanel, { slots: { default: 'Legacy setup' } })
  expect(panel.text()).not.toContain('Legacy setup')
  expect(panel.text()).toContain('Checking')
  status.resolve({
    available: true,
    dataRoot: '/data',
    mode: 'ecosup',
    revision: 3,
    migration: {
      previousVersion: '1.0',
      previousProfile: 'studio-1.0',
      ownership: 'imported',
      externalPdkRoot: '/external',
      tier: 'full',
      ccs: ['all'],
      withAgent: true,
      withCpuSim: false,
      eccOnly: false,
    },
    discovery: { kind: 'cli_incompatible', cliVersion: '1.2' },
    updateInfo: { status: 'incompatible_available', latestTag: 'v3.0' },
  })
  await flushPromises()
  expect(panel.text()).toContain('CLI 1.2')
  expect(panel.text()).toContain('v3.0')
  expect(panel.text()).toContain('/external')
  expect(panel.text()).toContain('studio-1.0')
  expect(panel.text()).toContain('16 NLDM')
  expect(panel.text()).toContain('Recommended')
  expect(panel.get('[aria-pressed=true]').text()).toContain('full')
  const [agent, cpu] = panel.findAll<HTMLInputElement>('input')
  expect(agent!.element.disabled && agent!.element.checked).toBe(true)
  expect(cpu!.element.checked).toBe(false)
  await cpu!.setValue(true)
  expect(useEcosupStore().choices.withCpuSim).toBe(true)
  api.run.mockResolvedValue({
    ...useEcosupStore().state,
    preview: {
      planId: 'upgrade',
      downloadBytes: 50,
      reusedBytes: 1024,
      requiredDiskBytes: 3000,
      availableDiskBytes: 4000,
      diskOk: true,
    },
  })
  await panel.get('.notice button').trigger('click')
  await flushPromises()
  expect(api.run).toHaveBeenLastCalledWith({
    action: 'resolve',
    origin: 'migration',
    preservePdk: true,
    withAgent: true,
    withCpuSim: true,
  })
  expect(panel.text()).toContain('Download 50 B · Reuse 1 KB')
  await panel.get('button.primary').trigger('click')
  expect(api.run).toHaveBeenLastCalledWith({
    action: 'install',
    origin: 'migration',
    preservePdk: true,
    withAgent: true,
    withCpuSim: true,
    planId: 'upgrade',
  })
  panel.unmount()
})

it('shows progress through activation and targets only a cancellable task', async () => {
  const activeTask = {
    taskId: 'current',
    phase: 'downloading',
    operation: 'install',
    cancellable: true,
    downloadedBytes: 20,
    totalBytes: 40,
    speedBps: 10,
    currentComponent: 'slang',
    components: {},
    mirrorId: 'cnb',
  }
  const status = { revision: 1, available: true, dataRoot: '', activeTask }
  api.run.mockResolvedValueOnce(status).mockResolvedValueOnce({
    ...status,
    revision: 2,
    activeTask: { ...activeTask, phase: 'cancelling', cancellable: false },
  })
  const panel = mount(PdkTierPanel)
  await flushPromises()
  expect(panel.get('[role=progressbar]').attributes('aria-valuenow')).toBe('50')
  expect(panel.text()).toContain('10 B/s · cnb')
  await panel.get('.progress button').trigger('click')
  expect(api.run).toHaveBeenLastCalledWith({ action: 'cancel', taskId: 'current' })
  await flushPromises()
  expect(panel.text()).toContain('Cancelling')
  expect(panel.get<HTMLButtonElement>('.progress button').element.disabled).toBe(true)
  expect(panel.get('[role=progressbar]').attributes('aria-valuenow')).toBeUndefined()
  panel.unmount()
})

it('shows the rejected disk estimate, full reuse stages and a single recovery result', async () => {
  let send!: (event: EcosupEvent) => void
  api.onProgress.mockImplementation((listener) => {
    send = listener
    return vi.fn()
  })
  const base = { available: true, dataRoot: '/shared' }
  api.run.mockResolvedValue(base)
  const panel = mount(PdkTierPanel)
  await flushPromises()
  const task = {
    operation: 'install',
    origin: 'suite',
    taskId: 'job',
    revision: 1,
    components: {},
    downloadedBytes: 0,
    totalBytes: 0,
    cancellable: true,
    phase: 'downloading',
  } as const
  const plan = {
    planId: 'zero',
    snapshotDigest: 'hash',
    components: [],
    selection: { withAgent: false, withCpuSim: false, ccs: [], eccOnly: false },
    downloadBytes: 0,
    reusedBytes: 100,
    requiredDiskBytes: 80,
    availableDiskBytes: 20,
    diskOk: false,
  }
  send({
    event: 'state',
    protocol_version: 1,
    state: { ...base, revision: 1, activeTask: { ...task, plan } },
  })
  await flushPromises()
  expect(panel.get('[role=progressbar]').attributes('aria-valuenow')).toBeUndefined()
  send({
    event: 'state',
    protocol_version: 1,
    state: {
      ...base,
      revision: 2,
      lastResult: {
        operation: 'resolve',
        taskId: 'job',
        outcome: 'failed',
        completedAt: 'now',
      },
    },
  })
  await flushPromises()
  expect(panel.text()).toContain('Insufficient free disk space')
  expect(panel.get('.primary').text()).toBe('Preview Plan')
  await panel.get('.tiers button').trigger('click')
  expect(panel.text()).not.toContain('Insufficient free disk space')
  send({
    event: 'state',
    protocol_version: 1,
    state: {
      ...base,
      revision: 3,
      activeTask: {
        ...task,
        taskId: 'next',
        phase: 'binding',
        totalBytes: 100,
        downloadedBytes: 100,
        cancellable: false,
      },
    },
  })
  await flushPromises()
  expect(panel.text()).not.toContain('Installed')
  expect(panel.get('[role=progressbar]').attributes('aria-valuenow')).toBeUndefined()
  send({
    event: 'state',
    protocol_version: 1,
    state: {
      ...base,
      revision: 4,
      lastResult: {
        taskId: 'next',
        operation: 'install',
        outcome: 'needs_recovery',
        message: 'binding failed',
        completedAt: 'now',
        previousActivePreserved: false,
      },
    },
  })
  await flushPromises()
  expect(panel.findAll('[role=alert]')).toHaveLength(1)
  expect(panel.text()).toContain('Recovery required')
  expect(panel.text()).not.toContain('Previous profile preserved')
  panel.unmount()
})

it.each(['darwin', 'win32'])(
  'explains local toolchain requirements on %s without offering installation',
  async (platform) => {
    api.run.mockResolvedValue({
      available: false,
      dataRoot: '',
      mode: 'unavailable',
      platform,
    })
    const panel = mount(PdkTierPanel, {
      slots: { default: '<button>Install ECC</button>' },
    })
    await flushPromises()
    const notice = panel.get('[role="status"]').text()
    expect(notice).toContain('GUI and Chip Viewer run natively')
    expect(notice).toContain('ECC and Yosys')
    expect(notice).toContain('ICS55 9T PDK')
    expect(notice).toContain('Linux x86_64')
    expect(panel.find('button').exists()).toBe(false)
    panel.unmount()
  },
)

it('identifies an older channel release without prompting a Studio upgrade', async () => {
  api.run.mockResolvedValue({
    available: true,
    dataRoot: '/data',
    mode: 'ecosup',
    updateInfo: { status: 'channel_older', latestTag: 'v0.1.0-alpha.11' },
  })
  const panel = mount(PdkTierPanel)
  await flushPromises()
  expect(panel.text()).toContain('v0.1.0-alpha.11, an older release')
  expect(panel.text()).not.toContain('Update ECOS Studio')
  panel.unmount()
})
