// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { computed, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StepEnum } from '@/api/type'

const testState = vi.hoisted(() => ({
  save: vi.fn(async () => true),
  runFlow: vi.fn(),
  viewerBusy: false,
  flowState: 'succeeded',
  flowProjectionAvailable: undefined as boolean | undefined,
  routeParameter: 'route.bottom_layer',
}))

vi.mock('@/composables/useBackendFlowStages', () => ({
  useBackendFlowStages: () => ({
    flowProjectionAvailable:
      testState.flowProjectionAvailable === undefined
        ? undefined
        : ref(testState.flowProjectionAvailable),
    dynamicFlowStages: ref(
      [
        { stepId: 'synthesis', label: 'Synthesis', path: 'synthesis', tool: 'yosys' },
        {
          stepId: 'pre_floorplan',
          label: 'Pre Floorplan',
          path: 'preFloorplan',
          tool: 'ecc',
        },
        { stepId: 'routing', label: 'Route', path: 'route', tool: 'ecc' },
      ].map((stage) => ({ ...stage, state: testState.flowState })),
    ),
  }),
}))
vi.mock('@/composables/useFlowRunner', () => ({
  useFlowRunner: () => ({ runFlow: testState.runFlow, runAllFlow: vi.fn() }),
}))
vi.mock('@/composables/useChipViewerBridge', () => ({
  useChipViewerBridge: () => ({
    whenHydrated: async () => {},
    editOpen: {
      get value() {
        return testState.viewerBusy
      },
    },
    open: ref(false),
    mode: ref(undefined),
    dirty: ref(false),
    saving: ref(false),
  }),
}))

vi.mock('@/composables/useStepConfigInfo', () => ({
  useStepConfigInfo: (step: import('vue').Ref<StepEnum>) => ({
    currentStep: step,
    hasFlowStep: computed(() => true),
    loading: ref(false),
    error: ref(null),
    runtimeMessages: ref([]),
    workspaceRevision: ref(1),
    isEmpty: computed(() => false),
    refetch: vi.fn(),
    stepConfigPathResolved: ref('Floorplan parameters'),
    stepConfigDisplay: computed(() => '{}'),
    stepConfigReadError: ref(null),
    stepConfigJsonInvalid: computed(() => false),
    stepConfigParameterCount: computed(() => 1),
    stepConfigParameterDescriptions: ref({}),
    stepConfigParameterTypes: ref({ 'floorplan.core_util': 'float' }),
    stepConfigParameterMeta: ref({
      'floorplan.core_util': {
        param: 'floorplan.core_util',
        hasDefault: true,
        defaultValue: 0.5,
      },
    }),
    stepConfigParsed: computed(() => ({ 'floorplan.core_util': 1.3 })),
    stepConfigDraft: ref({ 'floorplan.core_util': 1.3 }),
    stepConfigTextDraft: ref(''),
    hasStepConfigChanges: computed(() => true),
    isSavingStepConfig: ref(false),
    stepConfigSaveError: computed(() =>
      step.value === StepEnum.FLOORPLAN
        ? 'value 1.3 out of range [0.01, 1.0] for floorplan.core_util'
        : null,
    ),
    isMutationLocked: computed(() => false),
    markStepConfigEditorInitialized: vi.fn(),
    saveStepConfig: testState.save,
    pendingChanges: computed(() =>
      step.value === StepEnum.ROUTING
        ? [
            {
              step: StepEnum.ROUTING,
              stepLabel: 'Route',
              persistedStepId: 'routing',
              param: testState.routeParameter,
              applies: 'placement,routing',
              baseRevision: 1,
              committedValue: 'MET1',
              after: 'MET2',
            },
          ]
        : [],
    ),
    resetStepConfig: vi.fn(),
    reloadStepConfigFiles: vi.fn(),
  }),
}))

vi.mock('@/components/step-config/StepConfigDynamicView.vue', () => ({
  default: {
    name: 'StepConfigDynamicView',
    props: ['visibleKeys', 'highlightedKey', 'modelValue'],
    template: '<div class="step-config-dynamic-view" />',
  },
}))

vi.mock('@/components/step-config/MacroLocationFilePanel.vue', () => ({
  default: {
    name: 'MacroLocationFilePanel',
    template: '<div class="macro-location-file-panel" />',
  },
}))

import StepConfigPanel from './StepConfigPanel.vue'
import DownstreamInvalidationDialog from './step-config/DownstreamInvalidationDialog.vue'
import { useWorkspaceLifecycle } from '@/composables/useWorkspaceLifecycle'

describe('StepConfigPanel', () => {
  afterEach(() => {
    testState.save.mockClear()
    testState.runFlow.mockClear()
    testState.viewerBusy = false
    testState.flowState = 'succeeded'
    testState.flowProjectionAvailable = undefined
    testState.routeParameter = 'route.bottom_layer'
    useWorkspaceLifecycle().closeSession()
  })

  it('shows a visible banner when saving parameters fails', () => {
    const wrapper = mount(StepConfigPanel, {
      props: { step: StepEnum.FLOORPLAN },
      global: {
        stubs: {
          Textarea: true,
        },
      },
    })

    expect(wrapper.text()).toContain(
      'value 1.3 out of range [0.01, 1.0] for floorplan.core_util',
    )
    expect(wrapper.find('.macro-location-file-panel').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Baseline')
  })
  it('filters the active step with live counts and highlights a linked knob', async () => {
    const wrapper = mount(StepConfigPanel, { props: { step: StepEnum.FLOORPLAN } })
    const editor = wrapper.getComponent({ name: 'StepConfigDynamicView' })
    expect(editor.props('visibleKeys')).toEqual(new Set(['floorplan.core_util']))
    expect(wrapper.text()).toContain('Modified (1)')
    await wrapper.get('input[type="search"]').setValue('missing')
    expect(editor.props('visibleKeys')).toEqual(new Set())
    expect(wrapper.text()).toContain('No matching parameters')
    await wrapper.setProps({ requestedKnob: { id: 'floorplan.core_util' } })
    expect(editor.props('highlightedKey')).toBe('floorplan.core_util')
    expect(editor.props('visibleKeys')).toEqual(new Set(['floorplan.core_util']))
  })
  it.each([false, true])(
    'previews standalone Save and checks the viewer before rerun (busy: %s)',
    async (busy) => {
      testState.viewerBusy = busy
      const lifecycle = useWorkspaceLifecycle()
      const scope = lifecycle.beginSession({ workspaceId: 'demo', projectRoot: '/demo' })
      lifecycle.activateSession(scope.sessionId, { workspaceRevision: 1 })
      const wrapper = mount(StepConfigPanel, {
        props: { step: StepEnum.ROUTING },
        global: { stubs: { Dialog: { template: '<div><slot /></div>' } } },
      })
      await wrapper.get('button.btn-primary').trigger('click')
      expect(testState.save).not.toHaveBeenCalled()
      const dialog = wrapper.getComponent(DownstreamInvalidationDialog)
      expect(dialog.props('preview')?.affectedSteps.map(({ stepId }) => stepId)).toEqual([
        'pre_floorplan',
        'routing',
      ])
      expect(dialog.findAll('button').map((button) => button.text())).toEqual([
        'Cancel',
        'Save Only',
        'Save & Rerun Pre Floorplan',
      ])
      await dialog.findAll('button')[0]!.trigger('click')
      expect(wrapper.findComponent(DownstreamInvalidationDialog).exists()).toBe(false)
      expect(testState.save).not.toHaveBeenCalled()

      await wrapper.get('button.btn-primary').trigger('click')
      await wrapper
        .getComponent(DownstreamInvalidationDialog)
        .findAll('button')[2]!
        .trigger('click')
      await flushPromises()
      expect(testState.save).toHaveBeenCalledTimes(1)
      if (busy) {
        expect(testState.runFlow).not.toHaveBeenCalled()
        expect(wrapper.text()).toContain('Rerun blocked')
      } else {
        expect(testState.runFlow).toHaveBeenCalledExactlyOnceWith({
          step: 'pre_floorplan',
          rerun: true,
          resetDependents: true,
        })
      }
      wrapper.unmount()
    },
  )

  it('saves standalone directly when no affected step has executed', async () => {
    testState.flowProjectionAvailable = true
    testState.flowState = 'not-started'
    const wrapper = mount(StepConfigPanel, { props: { step: StepEnum.ROUTING } })
    await wrapper.get('button.btn-primary').trigger('click')
    expect(wrapper.findComponent(DownstreamInvalidationDialog).exists()).toBe(false)
    expect(testState.save).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('waits for confirmation of an invalidating edit when flow state is unavailable', async () => {
    testState.flowProjectionAvailable = false
    const wrapper = mount(StepConfigPanel, {
      props: { step: StepEnum.ROUTING },
      global: { stubs: { Dialog: { template: '<div><slot /></div>' } } },
    })
    await wrapper.get('button.btn-primary').trigger('click')
    const dialog = wrapper.getComponent(DownstreamInvalidationDialog)
    expect(dialog.get('[role="alert"]').text()).toContain(
      'Flow execution state is unavailable.',
    )
    expect(testState.save).not.toHaveBeenCalled()
    const buttons = dialog.findAll('button')
    expect(buttons.map((button) => button.text())).toEqual(['Cancel', 'Save'])
    await buttons[1]!.trigger('click')
    await flushPromises()
    expect(testState.save).toHaveBeenCalledOnce()
    expect(testState.runFlow).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('saves an output-only edit directly when flow state is unavailable', async () => {
    testState.flowProjectionAvailable = false
    testState.routeParameter = 'geometry.snapshot'
    const wrapper = mount(StepConfigPanel, { props: { step: StepEnum.ROUTING } })
    await wrapper.get('button.btn-primary').trigger('click')
    expect(wrapper.findComponent(DownstreamInvalidationDialog).exists()).toBe(false)
    expect(testState.save).toHaveBeenCalledOnce()
    wrapper.unmount()
  })
})
