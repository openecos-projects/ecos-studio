// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useEcosupStore } from '@/stores/ecosupStore'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useConfirmDialog } from '@/composables/useConfirmDialog'
import { useI18n } from '@/i18n'
import type { ResourceItem } from '@/api/plugin'
import PluginToolsView from './PluginToolsView.vue'

const viewMocks = vi.hoisted(() => ({
  bridge: vi.fn(),
  push: vi.fn(),
  loadProjectHistory: vi.fn(async () => [{ path: '/work/gcd' }]),
  importPdk: vi.fn(async () => ({ id: 'pdk-installation:ics55' })),
  getDesktopApi: vi.fn(() => ({
    dialog: { pickDirectory: vi.fn() },
    system: { openExternal: vi.fn() },
  })),
  store: {
    resources: [] as ResourceItem[],
    loading: false,
    refreshing: false,
    error: null as string | null,
    resourceProgress: {},
    resourceErrors: {},
    mirrorPreference: 'auto',
    loadMirrorPreference: vi.fn(async () => undefined),
    setMirrorPreference: vi.fn(async () => undefined),
    fetchTools: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
    cleanup: vi.fn(),
    cancelResource: vi.fn(),
    importLocalResource: vi.fn(),
    installResource: vi.fn(),
    removePdkReference: vi.fn(),
    uninstallResource: vi.fn(),
    updateResource: vi.fn(),
    validatePdk: vi.fn(),
  },
}))

vi.mock('@/utils/projectHistory', () => ({
  loadProjectHistory: viewMocks.loadProjectHistory,
}))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: viewMocks.push }) }))
vi.mock('@/stores/pluginStore', () => ({ usePluginStore: () => viewMocks.store }))
vi.mock('@/composables/usePdkManager', () => ({
  usePdkManager: () => ({ importPdk: viewMocks.importPdk }),
}))
vi.mock('@/platform/desktop', () => ({
  getOptionalDesktopApi: viewMocks.bridge,
  getDesktopApi: viewMocks.getDesktopApi,
}))
vi.mock('@/api/cliInstaller', () => ({
  fetchCliInstallerStatus: vi.fn(async () => null),
  installEccCli: vi.fn(),
  uninstallEccCli: vi.fn(),
  subscribeCliInstallerProgress: () => () => undefined,
}))

beforeEach(() => {
  setActivePinia(createPinia())
  viewMocks.bridge.mockReset()
})

it('identifies external tools separately from managed resource counts', async () => {
  const store = useEcosupStore()
  store.state = {
    available: false,
    dataRoot: '',
    mode: 'external',
    hostPdkConfigured: true,
  }
  const wrapper = mount(PluginToolsView, { global: { stubs: { StorageDrawer: true } } })
  await flushPromises()
  expect(wrapper.text()).toContain('External ECC')
  expect(wrapper.text()).toContain('Host PDK')
  expect(wrapper.text()).toContain('managed installs')
  expect(viewMocks.store.resources).toHaveLength(0)
  wrapper.unmount()
})

it('leaves the global resource change subscription owned by the store', async () => {
  viewMocks.store.cleanup.mockClear()
  const wrapper = mount(PluginToolsView, { global: { stubs: { StorageDrawer: true } } })
  await flushPromises()
  wrapper.unmount()
  expect(viewMocks.store.cleanup).not.toHaveBeenCalled()
})

function pdkResource(overrides: Partial<ResourceItem>): ResourceItem {
  return {
    id: 'pdk:ics55',
    type: 'pdk',
    name: 'ics55',
    display_name: 'ICS55',
    description: '',
    category: 'pdk',
    status: 'available',
    installed_version: null,
    available_versions: ['2.0.0'],
    active_version: null,
    active: false,
    path: null,
    managed_root: null,
    platform: 'all-platform',
    size: null,
    source: 'registry',
    homepage: '',
    actions: ['install'],
    health: {},
    error: null,
    ...overrides,
  }
}

it('opens the storage drawer with project history and routes to Project Hub', async () => {
  const wrapper = mount(PluginToolsView, { global: { stubs: { StorageDrawer: true } } })
  try {
    await wrapper.get('.manager-storage-button').trigger('click')
    await flushPromises()
    const drawer = wrapper.getComponent({ name: 'StorageDrawer' })
    expect(drawer.props('open')).toBe(true)
    expect(drawer.props('projectRoots')).toEqual(['/work/gcd'])
    drawer.vm.$emit('open-project', '/work/gcd')
    expect(viewMocks.push).toHaveBeenLastCalledWith({
      name: 'Projects',
      query: { projectRoot: '/work/gcd' },
    })
  } finally {
    wrapper.unmount()
  }
})

describe('PluginToolsView PDK behavior', () => {
  it('loads the selected download source and applies a per-install CNB override', async () => {
    viewMocks.store.resources = [
      pdkResource({
        status: 'error',
        error: 'Failed to download https://example.com/ics55.tar: HTTP 503',
        available_versions: ['2.0.0', '2.0.1'],
        mirror_available_versions: ['2.0.1'],
        available_version_sizes: {
          '2.0.0': 150 * 1024 ** 2,
          '2.0.1': 140 * 1024 ** 2,
        },
      }),
    ]
    const wrapper = mount(PluginToolsView)
    await flushPromises()
    expect(viewMocks.store.loadMirrorPreference).toHaveBeenCalled()
    await wrapper.get('.mirror-source select').setValue('github')
    expect(viewMocks.store.setMirrorPreference).toHaveBeenCalledWith('github')
    const version = wrapper.get('select[aria-label="ICS55 download version"]')
    expect(wrapper.get('.plugin-card-title small').text()).toBe('150.00 MB')
    await version.setValue('2.0.1')
    expect(wrapper.get('.plugin-card-title small').text()).toBe('140.00 MB')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Retry with CNB')!
      .trigger('click')
    expect(viewMocks.store.installResource).toHaveBeenLastCalledWith(
      'pdk:ics55',
      '2.0.1',
      'cnb',
    )
    wrapper.unmount()
  })

  it('translates a mirror preference error again when the locale changes', async () => {
    const { setLocale } = useI18n()
    setLocale('zh-CN')
    viewMocks.store.setMirrorPreference.mockRejectedValueOnce(
      new Error('disk unavailable'),
    )
    const wrapper = mount(PluginToolsView)
    try {
      await flushPromises()
      await wrapper.get('.mirror-source select').setValue('github')
      await flushPromises()
      const banner = wrapper.get('.resource-error')
      expect(banner.text()).toContain('无法保存下载来源设置')
      expect(banner.text()).toContain('disk unavailable')
      setLocale('en')
      await flushPromises()
      expect(banner.text()).toBe(
        'Could not save download source preference. Error: disk unavailable',
      )
      expect(banner.text()).not.toMatch(/\p{Script=Han}/u)
      setLocale('zh-CN')
      await flushPromises()
      expect(banner.text()).toContain('无法保存下载来源设置')
      expect(banner.text()).not.toContain('Could not save')
    } finally {
      setLocale('en')
      wrapper.unmount()
    }
  })

  it('shows unresolved required PDKs by name and marks partial suite download sizes', () => {
    const ecc = pdkResource({
      id: 'tool:ecc',
      type: 'tool',
      name: 'ecc',
      display_name: 'ECC',
      status: 'installed',
      installed_version: '1.0.0',
      requires: ['pdk:required-family'],
    })
    viewMocks.store.resources = [ecc, pdkResource({ status: 'installed' })]
    const missing = mount(PluginToolsView)
    const backend = missing.get('.suite')
    expect(backend.text()).toContain('Required PDK unavailable: required-family')
    expect(backend.text()).toContain('1 missing')
    expect(backend.text()).not.toContain('Ready')
    missing.unmount()

    viewMocks.store.resources = [
      ecc,
      pdkResource({
        id: 'pdk:required-family',
        name: 'required-family',
        size: 30 * 1024 ** 2,
        size_partial: true,
      }),
    ]
    const partial = mount(PluginToolsView)
    expect(partial.get('.suite').text()).toContain('30.00 MB + unknown sizes')
    partial.unmount()
  })

  it('queues only the missing members of a suite built from the catalog', async () => {
    const tool = (
      name: string,
      status: ResourceItem['status'],
      size: number,
    ): ResourceItem =>
      pdkResource({
        id: `tool:${name}`,
        type: 'tool',
        name,
        display_name: name,
        category: 'eda',
        status,
        size: size * 1024 ** 2,
        actions: status === 'available' ? ['install'] : ['uninstall'],
      })
    viewMocks.store.resources = [
      tool('openroad', 'installed', 60),
      tool('yosys', 'available', 40),
      tool('verilator', 'available', 30),
      pdkResource({ size: 150 * 1024 ** 2 }),
    ]
    viewMocks.store.installResource.mockClear()
    const wrapper = mount(PluginToolsView)
    const backend = wrapper
      .findAll('.suite')
      .find((suite) => suite.text().includes('Backend RTL-to-GDS Suite'))!
    expect(backend.text()).toContain('1 / 3 installed')
    expect(backend.text()).toContain('2 missing · 190.00 MB')
    await backend.get('button').trigger('click')
    await flushPromises()
    expect(viewMocks.store.installResource.mock.calls).toEqual([
      ['tool:yosys'],
      ['pdk:ics55'],
    ])
    wrapper.unmount()
  })

  it('installs the selected registry version and retries that same version', async () => {
    for (const status of ['available', 'error'] as const) {
      viewMocks.store.resources = [
        pdkResource({ status, available_versions: ['2.0.0', '2.0.1'] }),
      ]
      const wrapper = mount(PluginToolsView)
      const selector = wrapper.get('select[aria-label="ICS55 download version"]')
      expect((selector.element as HTMLSelectElement).value).toBe('2.0.0')
      await selector.setValue('2.0.1')
      await wrapper
        .get(
          status === 'error'
            ? 'button.danger'
            : '.plugin-card-actions button:not(.icon-only)',
        )
        .trigger('click')
      expect(viewMocks.store.installResource).toHaveBeenLastCalledWith(
        'pdk:ics55',
        '2.0.1',
      )
      wrapper.unmount()
    }
  })

  it('keeps Available Offers separate from Installed Installations', async () => {
    viewMocks.store.resources = [
      pdkResource({}),
      pdkResource({
        status: 'installed',
        installed_version: '2.0.0',
        available_versions: [],
        path: '/pdks/ics55',
        source: 'managed',
        actions: ['uninstall'],
      }),
    ]
    const wrapper = mount(PluginToolsView)

    expect(wrapper.findAll('.plugin-card')).toHaveLength(2)
    const tabs = wrapper.findAll('.resource-tabs button')
    await tabs.find((button) => button.text().includes('Available'))!.trigger('click')
    expect(wrapper.findAll('.plugin-card')).toHaveLength(1)
    expect(wrapper.find('.plugin-card').text()).toContain('Available')

    await tabs.find((button) => button.text().includes('Installed'))!.trigger('click')
    expect(wrapper.findAll('.plugin-card')).toHaveLength(1)
    expect(wrapper.find('.plugin-card').text()).toContain('Installed')
    wrapper.unmount()
  })

  it('uninstalls a managed resource only after confirming', async () => {
    viewMocks.store.uninstallResource.mockClear()
    viewMocks.store.resources = [
      pdkResource({
        status: 'installed',
        installed_version: '2.0.0',
        path: '/pdks/ics55',
        source: 'managed',
        actions: ['uninstall'],
      }),
    ]
    const wrapper = mount(PluginToolsView)
    const uninstall = wrapper.get('button[aria-label="Uninstall"]')
    const { active, settle } = useConfirmDialog()
    await uninstall.trigger('click')
    expect(active.value?.options.tone).toBe('danger')
    settle(active.value!, false)
    await flushPromises()
    expect(viewMocks.store.uninstallResource).not.toHaveBeenCalled()

    await uninstall.trigger('click')
    settle(active.value!, true)
    await flushPromises()
    expect(viewMocks.store.uninstallResource).toHaveBeenCalledWith('pdk:ics55')
    wrapper.unmount()
  })

  it('reuses the wizard PDK import flow', async () => {
    viewMocks.store.resources = [pdkResource({})]
    const wrapper = mount(PluginToolsView)
    viewMocks.importPdk.mockClear()
    viewMocks.getDesktopApi.mockClear()
    viewMocks.store.fetchTools.mockClear()

    await wrapper.find('[data-title="Import Local"]').trigger('click')

    expect(viewMocks.importPdk).toHaveBeenCalledOnce()
    expect(viewMocks.getDesktopApi).not.toHaveBeenCalled()
    expect(viewMocks.store.fetchTools).toHaveBeenCalledWith({ silent: true })
    wrapper.unmount()
  })

  it('stops the import spinner before the background resource refresh finishes', async () => {
    viewMocks.store.resources = [pdkResource({})]
    viewMocks.store.fetchTools.mockResolvedValue(undefined)
    const wrapper = mount(PluginToolsView)
    viewMocks.store.fetchTools.mockImplementationOnce(() => new Promise(() => {}))

    await wrapper.find('[data-title="Import Local"]').trigger('click')
    await vi.waitFor(() => expect(viewMocks.importPdk).toHaveBeenCalled())

    expect(wrapper.find('[data-title="Import Local"] i').classes()).not.toContain('spin')
    wrapper.unmount()
  })

  it('retries a failed registry PDK installation', async () => {
    viewMocks.store.resources = [
      pdkResource({
        status: 'error',
        error: 'PDK validation failed for ics55 v2.0.1',
      }),
    ]
    viewMocks.store.installResource.mockClear()
    const wrapper = mount(PluginToolsView)

    await wrapper.get('button.danger').trigger('click')

    expect(viewMocks.store.installResource).toHaveBeenCalledWith('pdk:ics55')
    wrapper.unmount()
  })
})

describe('PluginToolsView structure', () => {
  it('renders the full-window shell with top setup cards and a card grid instead of the legacy modal or table', () => {
    viewMocks.store.resources = [pdkResource({})]
    const wrapper = mount(PluginToolsView)

    expect(wrapper.find('.manager-dialog').exists()).toBe(true)
    expect(wrapper.find('.manager-scrim').exists()).toBe(false)
    expect(wrapper.find('.manager-body').exists()).toBe(true)
    expect(wrapper.find('.manager-top-cards').exists()).toBe(true)
    expect(wrapper.find('.resource-card-grid').exists()).toBe(true)
    expect(wrapper.find('.resource-table').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps the frontend readiness strip non-interactive', async () => {
    viewMocks.store.resources = [
      pdkResource({
        id: 'tool:yosys',
        type: 'tool',
        name: 'yosys',
        display_name: 'Yosys',
        description: 'Open synthesis suite',
        category: 'synthesis',
        platform: 'linux-x86_64',
      }),
    ]
    const wrapper = mount(PluginToolsView)
    const sidebarButtons = wrapper.findAll('.resource-nav-item')
    await sidebarButtons
      .find((button) => button.text().includes('Frontend Flow'))!
      .trigger('click')

    const strip = wrapper.find('.frontend-flow-strip')
    expect(strip.exists()).toBe(true)
    expect(strip.findAll('button')).toHaveLength(0)
    wrapper.unmount()
  })

  it('hides Import Local and destructive removal buttons for ecosup-managed tools', () => {
    viewMocks.store.resources = [
      pdkResource({
        id: 'tool:ecc',
        type: 'tool',
        name: 'ecc',
        display_name: 'ECOS Chip Compiler',
        category: 'backend',
        status: 'installed',
        installed_version: '0.1.0-alpha.12',
        path: '/ecos/trees/ecc',
        source: 'ecosup',
        actions: [],
      }),
    ]
    const wrapper = mount(PluginToolsView)
    expect(wrapper.find('[data-title="Import Local"]').exists()).toBe(false)
    expect(wrapper.find('[data-title="Uninstall"]').exists()).toBe(false)
    expect(wrapper.find('[data-title="Remove"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Installed')
    wrapper.unmount()
  })

  it('refreshes the resource list and top setup cards together when toolbar Refresh is clicked', async () => {
    viewMocks.store.resources = [pdkResource({})]
    viewMocks.store.refresh.mockClear()
    const refreshPdk = vi.spyOn(useEcosupStore(), 'refresh')
    const refreshMcp = vi.fn(async () => undefined)
    const wrapper = mount(PluginToolsView, {
      global: {
        stubs: {
          PdkTierPanel: {
            template: '<div class="stub-pdk"><slot /></div>',
          },
          EccMcpConfigCard: {
            template: '<div class="stub-mcp" />',
            setup(_, { expose }) {
              expose({ refreshStatus: refreshMcp })
              return {}
            },
          },
        },
      },
    })
    await flushPromises()
    await wrapper.get('.manager-table-actions button').trigger('click')
    await flushPromises()
    expect(viewMocks.store.refresh).toHaveBeenCalledOnce()
    expect(refreshPdk).toHaveBeenCalledOnce()
    expect(refreshMcp).toHaveBeenCalledOnce()
    wrapper.unmount()
  })
})

it('previews managed tools and suites, labels archived PDKs and refreshes both sources', async () => {
  viewMocks.store.installResource.mockClear()
  viewMocks.store.resources = [
    pdkResource({
      id: 'tool:slang',
      name: 'slang',
      display_name: 'Slang',
      type: 'tool',
      provider: 'ecosup',
      ecosup_suite: 'agent',
    }),
    pdkResource({
      id: 'pdk:ics55:managed:old',
      provider: 'ecosup',
      ecosup_suite: 'pdk',
      pdk_origin: 'ecosup-archived',
      status: 'installed',
      actions: ['validate'],
    }),
    pdkResource({
      id: 'pdk:ics55:managed:new',
      provider: 'ecosup',
      ecosup_suite: 'pdk',
      pdk_origin: 'ecosup-active',
      status: 'installed',
      actions: ['validate'],
    }),
  ]
  const run = vi
    .fn()
    .mockResolvedValue({ available: true, mode: 'ecosup', dataRoot: '/tools' })
  const onProgress = vi.fn(() => vi.fn())
  viewMocks.bridge.mockReturnValue({ ecosup: { run, onProgress } })
  const wrapper = mount(PluginToolsView)
  await flushPromises()
  expect(wrapper.find('.manager-header-actions .mirror-source select').exists()).toBe(
    true,
  )
  viewMocks.importPdk.mockClear()
  await wrapper.get('.import-pdk').trigger('click')
  await flushPromises()
  expect(viewMocks.importPdk).toHaveBeenCalledOnce()
  expect(wrapper.text()).toContain('Archived ecosup PDK')
  expect(wrapper.text()).toContain('Active ecosup PDK')
  const card = wrapper.get('.plugin-card')
  expect(card.find('[data-title="Import Local"]').exists()).toBe(false)
  expect(card.text()).toContain('Review Plan')
  await card.get('.primary').trigger('click')
  await flushPromises()
  expect(run).toHaveBeenLastCalledWith({
    action: 'resolve',
    origin: 'suite',
    withAgent: true,
    tier: 'standard',
  })
  expect(wrapper.findAll('.suite')).toHaveLength(3)
  await wrapper.findAll('.suite button')[2]!.trigger('click')
  await flushPromises()
  expect(run).toHaveBeenLastCalledWith({
    action: 'resolve',
    origin: 'suite',
    withCpuSim: true,
    tier: 'standard',
  })
  expect(viewMocks.store.installResource).not.toHaveBeenCalled()
  run.mockClear()
  await wrapper.get('.manager-table-actions button').trigger('click')
  await flushPromises()
  expect(run.mock.calls.map(([r]) => r.action)).toEqual(['status', 'checkUpdates'])
  expect(onProgress).toHaveBeenCalledOnce()
  const store = useEcosupStore()
  store.state.activeTask = {
    taskId: 'job',
    operation: 'install',
    origin: 'suite',
    revision: 2,
    phase: 'verifying',
    downloadedBytes: 32,
    totalBytes: 32,
    cancellable: true,
    components: {
      slang: {
        id: 'slang',
        status: 'verifying',
        action: 'download',
        totalBytes: 32,
        downloadedBytes: 32,
      },
    },
  }
  await flushPromises()
  expect(card.text()).toContain('Installing')
  expect(card.text()).toContain('Verifying')
  expect(card.get('[role=progressbar]').attributes('aria-valuenow')).toBe('100')
  store.state.activeTask = undefined
  await flushPromises()
  expect(card.text()).toContain('Available')
  wrapper.unmount()
})
