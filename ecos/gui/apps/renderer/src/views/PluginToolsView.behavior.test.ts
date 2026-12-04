// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { useConfirmDialog } from '@/composables/useConfirmDialog'
import { useI18n } from '@/i18n'
import type { ResourceItem } from '@/api/plugin'
import PluginToolsView from './PluginToolsView.vue'

const viewMocks = vi.hoisted(() => ({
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
  getDesktopApi: viewMocks.getDesktopApi,
}))
vi.mock('@/api/cliInstaller', () => ({
  fetchCliInstallerStatus: vi.fn(async () => null),
  installEccCli: vi.fn(),
  uninstallEccCli: vi.fn(),
  subscribeCliInstallerProgress: () => () => undefined,
}))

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
    available_versions: ['1.10.100'],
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
        available_versions: ['2.0.0', '1.10.103'],
        mirror_available_versions: ['1.10.103'],
        available_version_sizes: {
          '2.0.0': 150 * 1024 ** 2,
          '1.10.103': 140 * 1024 ** 2,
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
    await version.setValue('1.10.103')
    expect(wrapper.get('.plugin-card-title small').text()).toBe('140.00 MB')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Retry with CNB')!
      .trigger('click')
    expect(viewMocks.store.installResource).toHaveBeenLastCalledWith(
      'pdk:ics55',
      '1.10.103',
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
        pdkResource({ status, available_versions: ['2.0.0', '1.10.103'] }),
      ]
      const wrapper = mount(PluginToolsView)
      const selector = wrapper.get('select[aria-label="ICS55 download version"]')
      expect((selector.element as HTMLSelectElement).value).toBe('2.0.0')
      await selector.setValue('1.10.103')
      await wrapper
        .get(
          status === 'error'
            ? 'button.danger'
            : '.plugin-card-actions button:not(.icon-only)',
        )
        .trigger('click')
      expect(viewMocks.store.installResource).toHaveBeenLastCalledWith(
        'pdk:ics55',
        '1.10.103',
      )
      wrapper.unmount()
    }
  })

  it('keeps Available Offers separate from Installed Installations', async () => {
    viewMocks.store.resources = [
      pdkResource({}),
      pdkResource({
        status: 'installed',
        installed_version: '1.10.100',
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
        installed_version: '1.10.100',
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
        error: 'PDK validation failed for ics55 v1.10.102',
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
  it('renders the dialog shell with a card grid instead of the legacy table', () => {
    viewMocks.store.resources = [pdkResource({})]
    const wrapper = mount(PluginToolsView)

    expect(wrapper.find('.manager-dialog').exists()).toBe(true)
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
})
