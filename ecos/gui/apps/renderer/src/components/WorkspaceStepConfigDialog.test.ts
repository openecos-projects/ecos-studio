// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const testState = vi.hoisted(() => ({
  getModel: vi.fn(),
  dirty: false,
}))

vi.mock('@/composables/useBackendFlowStages', () => ({
  useBackendFlowStages: () => ({
    dynamicFlowStages: ref([
      { label: 'Synthesis', path: 'Synthesis', icon: 'synth', tool: 'yosys' },
      { label: 'Pre Floorplan', path: 'preFloorplan', icon: 'floorplan', tool: 'ecc' },
      {
        label: 'Macro Placement',
        path: 'macroPlacement',
        icon: 'macro',
        tool: 'dreamplace',
      },
      { label: 'Post Floorplan', path: 'postFloorplan', icon: 'floorplan', tool: 'ecc' },
      { label: 'Place', path: 'place', icon: 'place', tool: 'dreamplace' },
      { label: 'CTS', path: 'CTS', icon: 'cts', tool: 'ecc' },
      { label: 'Route', path: 'route', icon: 'route', tool: 'ecc' },
      { label: 'Legalization', path: 'legalization', icon: 'legal', tool: 'dreamplace' },
      { label: 'DRC', path: 'drc', icon: 'drc', tool: 'ecc' },
    ]),
    error: ref(null),
    isLoading: ref(false),
  }),
}))

vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({ workspaceCreationModel: { get: testState.getModel } }),
}))

vi.mock('@/components/StepConfigPanel.vue', () => ({
  default: defineComponent({
    template:
      '<div class="step-config-root"><div class="workspace-step-config-heading"></div></div>',
    setup(_props, { expose }) {
      expose({
        get hasUnsavedChanges() {
          return testState.dirty
        },
      })
    },
  }),
}))

import { StepEnum } from '@/api/type'
import { useConfirmDialog } from '@/composables/useConfirmDialog'
import WorkspaceStepConfigDialog from './WorkspaceStepConfigDialog.vue'

describe('WorkspaceStepConfigDialog', () => {
  beforeEach(() => {
    testState.dirty = false
    testState.getModel.mockReset().mockResolvedValue({
      discovery: {
        parameterCatalog: [
          { id: 'design.frequency_mhz', appliesTo: 'synthesis' },
          { id: 'flow.run_analysis', appliesTo: 'all' },
          { id: 'floorplan.core_util', appliesTo: 'floorplan' },
          { id: 'floorplan.aspect_ratio', appliesTo: 'floorplan' },
          { id: 'place.target_density', appliesTo: 'placement' },
          { id: 'cts.max_fanout', appliesTo: 'cts' },
          { id: 'route.top_layer', appliesTo: 'routing' },
          { id: 'geometry.clock_tree', appliesTo: 'all' },
        ],
      },
    })
  })

  it('shows only flow steps with catalog parameters', async () => {
    const wrapper = mount(WorkspaceStepConfigDialog)
    await flushPromises()

    expect(wrapper.findAll('.workspace-step-config-heading')).toHaveLength(2)
    expect(
      wrapper.findAll('.workspace-step-config-list button').map((item) => item.text()),
    ).toEqual([
      'SynthesisYosys · 2 params',
      'FloorplanECC · 2 params',
      'PlaceDreamPlace · 1 param',
      'CTSECC · 1 param',
      'RouteECC · 1 param',
    ])
    expect(wrapper.text()).not.toContain('DRC')
    expect(wrapper.text()).not.toContain('Legalization')
    expect(wrapper.text()).not.toContain('Macro Placement')
    expect(wrapper.text()).not.toContain('Post Floorplan')
    wrapper.unmount()
  })

  it('selects a requested floorplan substep after the catalog loads and handles a new request', async () => {
    const wrapper = mount(WorkspaceStepConfigDialog, {
      props: { initialStep: StepEnum.MACRO_PLACEMENT },
    })
    await flushPromises()
    expect(wrapper.get('button[aria-pressed="true"]').text()).toContain('Floorplan')
    await wrapper.setProps({ initialStep: StepEnum.ROUTING })
    await flushPromises()
    expect(wrapper.get('button[aria-pressed="true"]').text()).toContain('Route')
    wrapper.unmount()
  })

  it('shows an explicit notice for an unavailable initial step and allows another selection', async () => {
    const wrapper = mount(WorkspaceStepConfigDialog, {
      props: { initialStep: StepEnum.DRC },
    })
    await flushPromises()
    expect(wrapper.get('[role="status"]').text()).toBe(
      'No configurable parameters are available for DRC.',
    )
    expect(wrapper.find('.step-config-root').exists()).toBe(false)
    expect(wrapper.find('button[aria-pressed="true"]').exists()).toBe(false)
    await wrapper.get('.workspace-step-config-list button').trigger('click')
    expect(wrapper.get('button[aria-pressed="true"]').text()).toContain('Synthesis')
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('counts only pre_floorplan/floorplan parameters that the Floorplan editor reads and saves', async () => {
    testState.getModel.mockResolvedValueOnce({
      discovery: {
        parameterCatalog: [
          { id: 'floorplan.core_util', appliesTo: 'pre_floorplan' },
          { id: 'floorplan.aspect_ratio', appliesTo: 'floorplan' },
          { id: 'floorplan.macro_only', appliesTo: 'macro_placement' },
        ],
      },
    })
    const wrapper = mount(WorkspaceStepConfigDialog, {
      props: { initialStep: StepEnum.PRE_FLOORPLAN },
    })
    await flushPromises()
    expect(wrapper.get('button[aria-pressed="true"]').text()).toBe(
      'FloorplanECC · 2 params',
    )
    expect(wrapper.find('.step-config-root').exists()).toBe(true)
    wrapper.unmount()
  })

  it('omits the floorplan group when it has no configurable catalog entries', async () => {
    testState.getModel.mockResolvedValueOnce({
      discovery: {
        parameterCatalog: [{ id: 'design.frequency_mhz', appliesTo: 'synthesis' }],
      },
    })
    const wrapper = mount(WorkspaceStepConfigDialog, {
      props: { initialStep: StepEnum.FLOORPLAN },
    })
    await flushPromises()
    expect(wrapper.get('[role="status"]').text()).toContain('Floorplan')
    expect(wrapper.findAll('.workspace-step-config-list button')).toHaveLength(1)
    expect(wrapper.find('.step-config-root').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps dirty changes until the user confirms switching steps', async () => {
    testState.dirty = true
    const wrapper = mount(WorkspaceStepConfigDialog)
    await flushPromises()
    const { active, settle } = useConfirmDialog()
    const route = wrapper
      .findAll('.workspace-step-config-list button')
      .find((button) => button.text().startsWith('Route'))!
    expect(route.attributes('aria-pressed')).toBe('false')
    await route.trigger('click')
    expect(active.value?.options.confirmLabel).toBe('Discard changes')
    settle(active.value!, false)
    await flushPromises()
    expect(route.attributes('aria-pressed')).toBe('false')

    await route.trigger('click')
    settle(active.value!, true)
    await flushPromises()
    expect(route.attributes('aria-pressed')).toBe('true')
    wrapper.unmount()
  })
})
