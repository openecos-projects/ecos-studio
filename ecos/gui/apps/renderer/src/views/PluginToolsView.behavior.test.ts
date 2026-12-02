// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { useConfirmDialog } from '@/composables/useConfirmDialog'
import type { ResourceItem } from '@/api/plugin'
import PluginToolsView from './PluginToolsView.vue'

const viewMocks = vi.hoisted(() => ({
  push: vi.fn(),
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

describe('PluginToolsView PDK behavior', () => {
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
