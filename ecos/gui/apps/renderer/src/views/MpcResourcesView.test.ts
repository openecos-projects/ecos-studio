// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { consumeWorkspaceWizardRequest } from '@/utils/workspaceNavigation'
import MpcResourcesView from './MpcResourcesView.vue'

const mocks = vi.hoisted(() => ({
  listResourcesApi: vi.fn(),
  push: vi.fn(),
  readMpcSpecApi: vi.fn(),
}))

vi.mock('@/api/plugin', () => ({
  listResourcesApi: mocks.listResourcesApi,
  readMpcSpecApi: mocks.readMpcSpecApi,
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mocks.push }),
}))

const resource = {
  id: 'mpc:mpc-frame',
  type: 'mpc',
  name: 'mpc-frame',
  display_name: 'MPC Frame',
  description: 'Multi-project chip frame template.',
  category: 'mpc',
  status: 'installed',
  installed_version: '0.1.0',
  available_versions: ['0.1.0'],
  active_version: null,
  active: false,
  path: '/resources/mpcs/mpc-frame/0.1.0',
  managed_root: '/resources/mpcs',
  platform: 'all-platform',
  size: 471915,
  source: 'registry',
  homepage: 'https://github.com/openecos-projects/mpc-frame',
  actions: ['uninstall'],
  health: { status: 'ok', managed: true },
  error: null,
}

const spec = {
  number: 1,
  designs: [
    {
      directory: './designs/template',
      design_name: 'mpc-frame-template',
      dbu: null,
      die: { width: null, height: null, area: null },
      core: { width: null, height: null, area: null },
      io_pins: {
        number: 1,
        list: [{ name: 'clock', info: 'FrameTop clock input.' }],
      },
      core_template: {
        name: '@MODULE@',
        minimum_area: 100,
        ports: [{ name: 'clock', direction: 'input', width: 1 }],
      },
    },
  ],
}

describe('MpcResourcesView', () => {
  beforeEach(() => {
    mocks.listResourcesApi.mockReset()
    mocks.readMpcSpecApi.mockReset()
    mocks.push.mockReset()
  })

  it('loads an installed managed MPC and renders both resource groups', async () => {
    mocks.listResourcesApi.mockResolvedValue([resource])
    mocks.readMpcSpecApi.mockResolvedValue({
      resource_id: resource.id,
      installed_version: resource.installed_version,
      spec_path: `${resource.path}/spec/spec.json.in`,
      spec,
    })

    const wrapper = mount(MpcResourcesView)
    await flushPromises()

    expect(mocks.listResourcesApi).toHaveBeenCalledOnce()
    expect(mocks.readMpcSpecApi).toHaveBeenCalledWith('mpc:mpc-frame')
    expect(wrapper.find('.mpc-resource-row.is-selected').text()).toContain('MPC Frame')
    expect(wrapper.text()).toContain('mpc-frame-template')
    expect(wrapper.text()).toContain('MPC Resources')
    expect(wrapper.text()).toContain('Top-level design resources')
    expect(wrapper.text()).toContain('Core Template')
    expect(wrapper.text()).toContain('minimum area')
  })

  it('requests a backend project wizard with the selected template snapshot', async () => {
    mocks.listResourcesApi.mockResolvedValue([resource])
    mocks.readMpcSpecApi.mockResolvedValue({
      resource_id: resource.id,
      installed_version: resource.installed_version,
      spec_path: `${resource.path}/spec/spec.json.in`,
      spec,
    })
    const wrapper = mount(MpcResourcesView)
    await flushPromises()
    const create = wrapper.get('.mpc-create-project')
    expect(create.text()).toBe('Create Project with Template')
    expect(create.attributes('disabled')).toBeUndefined()
    await create.trigger('click')
    expect(consumeWorkspaceWizardRequest()).toEqual({
      initialConfig: {
        designTool: 'backend',
        mpc: {
          resource_id: resource.id,
          display_name: resource.display_name,
          installed_version: resource.installed_version,
          path: resource.path,
          spec_path: `${resource.path}/spec/spec.json.in`,
          design: {
            index: 0,
            design_name: 'mpc-frame-template',
            directory: './designs/template',
          },
          core_template: spec.designs[0]!.core_template,
        },
      },
    })
    wrapper.unmount()
  })

  it('links the empty state to Resource Manager', async () => {
    mocks.listResourcesApi.mockResolvedValue([])

    const wrapper = mount(MpcResourcesView)
    await flushPromises()

    expect(wrapper.text()).toContain('No installed MPC resources')
    await wrapper.find('.mpc-catalog-state .mpc-command-button').trigger('click')
    expect(mocks.push).toHaveBeenCalledWith('/tools')
    expect(mocks.readMpcSpecApi).not.toHaveBeenCalled()
  })

  it('shows a retryable specification error without hiding the resource list', async () => {
    mocks.listResourcesApi.mockResolvedValue([resource])
    mocks.readMpcSpecApi.mockRejectedValue(new Error('Malformed MPC spec.'))

    const wrapper = mount(MpcResourcesView)
    await flushPromises()

    expect(wrapper.find('.mpc-resource-row').exists()).toBe(true)
    expect(wrapper.find('.mpc-detail-state.is-error').text()).toContain(
      'Malformed MPC spec.',
    )
  })

  it('badges a newer published version as an available update', async () => {
    mocks.listResourcesApi.mockResolvedValue([
      { ...resource, status: 'update_available', update_kind: 'version' },
    ])
    mocks.readMpcSpecApi.mockResolvedValue({
      resource_id: resource.id,
      installed_version: resource.installed_version,
      spec_path: `${resource.path}/spec/spec.json.in`,
      spec,
    })

    const wrapper = mount(MpcResourcesView)
    await flushPromises()

    expect(wrapper.find('.mpc-resource-detail__identity .is-update').text()).toBe(
      'Update available',
    )
  })

  it('badges a same-version republish as republished', async () => {
    mocks.listResourcesApi.mockResolvedValue([
      { ...resource, status: 'update_available', update_kind: 'rebuild' },
    ])
    mocks.readMpcSpecApi.mockResolvedValue({
      resource_id: resource.id,
      installed_version: resource.installed_version,
      spec_path: `${resource.path}/spec/spec.json.in`,
      spec,
    })

    const wrapper = mount(MpcResourcesView)
    await flushPromises()

    expect(wrapper.find('.mpc-resource-detail__identity .is-update').text()).toBe(
      'Republished',
    )
  })

  it('shows a last-checked footnote when an update check has run', async () => {
    mocks.listResourcesApi.mockResolvedValue([
      {
        ...resource,
        health: {
          status: 'ok',
          managed: true,
          update_check: {
            checked_at: '2020-01-01T00:00:00Z',
            stale: true,
            commit: 'abcdef1234567890',
          },
        },
      },
    ])
    mocks.readMpcSpecApi.mockResolvedValue({
      resource_id: resource.id,
      installed_version: resource.installed_version,
      spec_path: `${resource.path}/spec/spec.json.in`,
      spec,
    })

    const wrapper = mount(MpcResourcesView)
    await flushPromises()

    const footnote = wrapper.find('.mpc-update-check')
    expect(footnote.text()).toContain('Last checked')
    expect(footnote.text()).toContain('may be outdated')
    expect(footnote.text()).toContain('abcdef12')
  })

  it('omits the footnote without an update check record', async () => {
    mocks.listResourcesApi.mockResolvedValue([resource])
    mocks.readMpcSpecApi.mockResolvedValue({
      resource_id: resource.id,
      installed_version: resource.installed_version,
      spec_path: `${resource.path}/spec/spec.json.in`,
      spec,
    })

    const wrapper = mount(MpcResourcesView)
    await flushPromises()

    expect(wrapper.find('.mpc-update-check').exists()).toBe(false)
  })
})
