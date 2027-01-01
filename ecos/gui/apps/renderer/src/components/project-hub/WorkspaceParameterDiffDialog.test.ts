// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import WorkspaceParameterDiffDialog from './WorkspaceParameterDiffDialog.vue'

const dialogStub = {
  template: '<div class="dialog-stub"><slot /></div>',
}

describe('WorkspaceParameterDiffDialog', () => {
  it('lists only differing parameters and forks a merged workspace with checked items', async () => {
    const wrapper = mount(WorkspaceParameterDiffDialog, {
      props: {
        visible: true,
        workspaceA: 'ws_base',
        workspaceB: 'ws_opt',
        parametersA: {
          'core.utilitization': 0.5,
          'core.area': 120,
          '_param_sources.core.utilitization': 'pdk',
          'step_params.placement.place.target_density': 0.6,
          'cts.skew_bound': 0.1,
        },
        parametersB: {
          'floorplan.core_util': 0.7,
          'core.utilitization': 0.5,
          'placement:place.target_density': 0.6,
          'cts.skew_bound': 0.08,
        },
      },
      global: {
        stubs: { Dialog: dialogStub },
      },
    })

    const rows = wrapper.findAll('tbody tr')
    expect(rows).toHaveLength(2)
    expect(wrapper.text()).toContain('floorplan.core_util')
    expect(wrapper.text()).toContain('cts.skew_bound')
    expect(wrapper.text()).not.toContain('place.target_density')

    const forkBtn = wrapper
      .findAll('button')
      .find((button) => button.text().includes('Fork Merged Workspace'))!
    expect((forkBtn.element as HTMLButtonElement).disabled).toBe(true)

    const checkboxes = wrapper.findAll('tbody input[type="checkbox"]')
    await checkboxes[0]!.setValue(true)
    expect((forkBtn.element as HTMLButtonElement).disabled).toBe(false)

    await forkBtn.trigger('click')
    expect(wrapper.emitted('fork')).toEqual([['ws_base', ['cts.skew_bound=0.08']]])

    const swapBtn = wrapper
      .findAll('button')
      .find((button) => button.text().includes('Swap A / B'))!
    await swapBtn.trigger('click')
    expect(wrapper.emitted('swap')).toEqual([[]])
  })

  it('shows an empty message when both workspaces have identical parameters', () => {
    const wrapper = mount(WorkspaceParameterDiffDialog, {
      props: {
        visible: true,
        workspaceA: 'ws_a',
        workspaceB: 'ws_b',
        parametersA: { 'floorplan.core_util': 0.6 },
        parametersB: { 'floorplan.core_util': 0.6 },
      },
      global: {
        stubs: { Dialog: dialogStub },
      },
    })

    expect(wrapper.find('tbody tr').exists()).toBe(false)
    expect(wrapper.text()).toContain('No parameter differences between ws_a and ws_b.')
    expect(wrapper.text()).not.toContain('Fork Merged Workspace')
  })
})
