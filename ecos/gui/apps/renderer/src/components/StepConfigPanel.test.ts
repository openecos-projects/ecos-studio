// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { computed, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import PrimeVue from 'primevue/config'
import {
  createStepConfigSession,
  stepConfigSessionKey,
} from './step-config/stepConfigSession'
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
    dirty: {
      get value() {
        return testState.viewerBusy
      },
    },
    open: ref(true),
    mode: ref('edit'),
    editOpen: ref(true),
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

  it('stages frequency as a number immediately, resets, and saves the workspace key', async () => {
    const { default: editor } = await vi.importActual<
      typeof import('./step-config/StepConfigDynamicView.vue')
    >('./step-config/StepConfigDynamicView.vue')
    const session = createStepConfigSession()
    const param = 'design.frequency_mhz'
    session.load(
      StepEnum.SYNTHESIS,
      'synthesis',
      1,
      { [param]: 90.9090909090909 },
      { [param]: { param, type: 'float', defaultValue: 100, hasDefault: true } },
    )
    const wrapper = mount(StepConfigPanel, {
      props: { step: StepEnum.SYNTHESIS },
      global: {
        plugins: [PrimeVue],
        provide: { [stepConfigSessionKey]: session },
        stubs: { StepConfigDynamicView: editor },
      },
    })
    const input = wrapper.get<HTMLInputElement>('.sc-field input')
    const save = wrapper.get<HTMLButtonElement>('button.btn-primary')
    const reset = wrapper
      .get<HTMLButtonElement>('.ri-arrow-go-back-line')
      .element.closest('button')!
    expect(save.element.disabled).toBe(true)
    expect(input.element.value).toBe('90.91')
    await input.trigger('focus')
    expect(input.element.value).toBe('90.9090909090909')
    await input.setValue('')
    expect(save.element.disabled).toBe(true)
    await input.trigger('blur')
    expect(input.element.value).toBe('90.91')
    await input.setValue('200')
    expect(save.element.disabled).toBe(false)
    expect(reset.disabled).toBe(false)
    expect(session.changesFor(StepEnum.SYNTHESIS)).toMatchObject([{ param, after: 200 }])
    reset.click()
    await flushPromises()
    expect(input.element.value).toBe('90.91')
    expect(save.element.disabled).toBe(true)
    expect(reset.disabled).toBe(true)
    await input.trigger('focus')
    await input.setValue('125.5670')
    expect(input.element.value).toBe('125.5670')
    await input.trigger('blur')
    expect(input.element.value).toBe('125.57')
    expect(session.changesFor(StepEnum.SYNTHESIS)).toMatchObject([
      { param, after: 125.567 },
    ])
    await input.setValue('200.5')
    await save.trigger('click')
    expect(wrapper.emitted('saveStaged')).toHaveLength(1)
    session.markSaved(session.changesFor(StepEnum.SYNTHESIS))
    await flushPromises()
    expect(input.element.value).toBe('200.5')
    expect(save.element.disabled).toBe(true)
    wrapper.unmount()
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
        'Save & Rerun Pre-floorplan',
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
