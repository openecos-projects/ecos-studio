// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { computed, defineComponent, inject, ref, watch } from 'vue'
import { invalidateWorkspaceParameterDisplayIndex } from '@/api/workspaceParameterCatalog'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const testState = vi.hoisted(() => ({
  getModel: vi.fn(),
  persist: vi.fn(),
  read: vi.fn(),
  runFlow: vi.fn(),
  runAllFlow: vi.fn(),
  showToast: vi.fn(),
  viewerBusy: false,
  flowState: 'not-started',
  flowProjectionAvailable: undefined as boolean | undefined,
  synthesisParameter: 'geometry.clock_tree',
  routeParameter: 'route.thread_num',
  initialLearningRate: null as number | null,
}))

vi.mock('@/composables/useBackendFlowStages', () => ({
  useBackendFlowStages: () => ({
    flowProjectionAvailable:
      testState.flowProjectionAvailable === undefined
        ? undefined
        : ref(testState.flowProjectionAvailable),
    dynamicFlowStages: ref(
      [
        {
          label: 'Synthesis',
          path: 'Synthesis',
          stepId: 'synthesis',
          icon: 'synth',
          tool: 'yosys',
        },
        {
          label: 'Pre Floorplan',
          path: 'preFloorplan',
          stepId: 'pre_floorplan',
          icon: 'floorplan',
          tool: 'ecc',
        },
        {
          label: 'Macro Placement',
          path: 'macroPlacement',
          stepId: 'macro_placement',
          icon: 'macro',
          tool: 'ecc',
        },
        {
          label: 'Post Floorplan',
          path: 'postFloorplan',
          stepId: 'post_floorplan',
          icon: 'floorplan',
          tool: 'ecc',
        },
        {
          label: 'Place',
          path: 'place',
          stepId: 'placement',
          icon: 'place',
          tool: 'placeopt',
        },
        { label: 'CTS', path: 'CTS', stepId: 'cts', icon: 'cts', tool: 'placeopt' },
        {
          label: 'Route',
          path: 'route',
          stepId: 'routing',
          icon: 'route',
          tool: 'placeopt',
        },
        { label: 'DRC', path: 'drc', stepId: 'drc', icon: 'drc', tool: 'ecc' },
      ].map((step) => ({ ...step, state: testState.flowState })),
    ),
    error: ref(null),
    isLoading: ref(false),
  }),
}))

vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    workspaceCreationModel: { get: testState.getModel },
    workspace: {
      readOptionalProjectTextFile: async () => '{"INPUT":{"thread_number":4}}',
    },
  }),
}))

vi.mock('@/api/workspace', () => ({
  updateWorkspaceStepConfigurationApi: testState.persist,
  readWorkspaceStepConfigurationApi: testState.read,
}))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({ showToast: testState.showToast }),
}))
vi.mock('@/composables/useFlowRunner', () => ({
  isFlowExecutionActiveForWorkspace: () => false,
  useFlowRunner: () => ({ runFlow: testState.runFlow, runAllFlow: testState.runAllFlow }),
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
vi.mock('@/components/StepConfigPanel.vue', async () => {
  const { stepConfigSessionKey } = await import('./step-config/stepConfigSession')
  const { default: StepConfigValueBlock } =
    await import('./step-config/StepConfigValueBlock.vue')
  return {
    default: defineComponent({
      name: 'StepConfigPanel',
      components: { StepConfigValueBlock },
      props: ['step', 'persistedStepId', 'globalQuery', 'globalMatches', 'requestedKnob'],
      emits: ['save-staged', 'navigate-knob'],
      template: `<div class="step-config-root">
        <div class="workspace-step-config-heading"></div>
        <input :value="draft?.[param]" @input="edit(param, Number($event.target.value))" />
        <select v-if="draft?.['route.top_layer']" :value="draft['route.top_layer']"
          @change="edit('route.top_layer', $event.target.value)">
          <option>MET3</option><option>MET4</option><option>MET5</option>
        </select>
        <template v-if="step === 'place'">
          <output data-learning-rate>{{ JSON.stringify(draft?.[learningRate]) }}</output>
          <StepConfigValueBlock v-if="draft?.[learningRate] === null"
            :model-value="draft[learningRate]" :path="learningRate" :parameter-meta="metadata" readonly />
          <button type="button" @click="edit(learningRate, 0.1)">Set learning rate</button>
          <button type="button" @click="edit(learningRate, null)">Remove learning rate override</button>
        </template>
        <p data-query>{{ globalQuery }}</p>
        <p data-match>{{ globalMatches?.join(',') }}</p>
        <button type="button" @click="$emit('save-staged')">Save active</button>
        <button type="button" @click="$emit('navigate-knob', 'place.target_density')">Navigate</button>
      </div>`,
      setup(props) {
        const session = inject(stepConfigSessionKey)!
        const lifecycle = useWorkspaceLifecycle()
        const param = computed(() =>
          props.step === StepEnum.PLACEMENT
            ? 'place.target_density'
            : props.step === StepEnum.FLOORPLAN
              ? 'floorplan.core_util'
              : props.step === StepEnum.SYNTHESIS
                ? testState.synthesisParameter
                : testState.routeParameter,
        )
        const learningRate = 'place.placement_initial_learning_rate_max'
        const draft = computed(() => session.draftFor(props.step as StepEnum))
        const metadata = computed(() => session.metadataFor(props.step as StepEnum))
        watch(
          [() => props.step, lifecycle.currentSessionId, () => props.persistedStepId],
          ([step]) => {
            const metadata: Record<
              string,
              import('./step-config/stepConfigMetadata').StepParameterMeta
            > = {
              [param.value]: {
                param: param.value,
                defaultValue: 1,
                hasDefault: true,
                ...(param.value === 'flow.run_analysis' ? { applies: 'all' } : {}),
              },
            }
            const values: Record<string, unknown> = { [param.value]: 1 }
            if (step === StepEnum.PLACEMENT) {
              values[learningRate] = testState.initialLearningRate
              metadata[learningRate] = {
                param: learningRate,
                hasDefault: true,
                defaultValue: null,
                committedValue: testState.initialLearningRate,
                source: testState.initialLearningRate === null ? 'default' : 'workspace',
                applies: 'placement',
              }
            }
            if ([StepEnum.PLACEMENT, StepEnum.ROUTING].includes(step)) {
              const route = 'route.top_layer'
              values[route] = 'MET3'
              metadata[route] = {
                param: route,
                hasDefault: true,
                defaultValue: 'MET3',
                applies: 'placement,routing',
              }
            }
            session.load(
              step,
              props.persistedStepId,
              lifecycle.session.value.workspaceRevision ?? null,
              values,
              metadata,
            )
          },
          { immediate: true },
        )
        function edit(key: string, value: unknown) {
          session.updateDraft(props.step, { ...draft.value, [key]: value })
        }
        return { draft, param, edit, learningRate, metadata }
      },
    }),
  }
})

import { StepEnum } from '@/api/type'
import { useWorkspaceLifecycle } from '@/composables/useWorkspaceLifecycle'
import { useConfirmDialog } from '@/composables/useConfirmDialog'
import WorkspaceStepConfigDialog from './WorkspaceStepConfigDialog.vue'

describe('WorkspaceStepConfigDialog', () => {
  beforeEach(() => {
    invalidateWorkspaceParameterDisplayIndex()
    testState.flowState = 'not-started'
    testState.flowProjectionAvailable = undefined
    testState.initialLearningRate = null
    testState.synthesisParameter = 'geometry.clock_tree'
    testState.routeParameter = 'route.thread_num'
    testState.viewerBusy = false
    testState.read.mockReset()
    testState.persist.mockReset().mockResolvedValue({ workspaceRevision: 2 })
    testState.runFlow.mockReset()
    testState.runAllFlow.mockReset()
    testState.showToast.mockReset()
    activateWorkspace('demo')
    testState.getModel.mockReset().mockResolvedValue({
      discovery: {
        parameterCatalog: [
          { id: 'design.frequency_mhz', appliesTo: 'synthesis' },
          { id: 'flow.run_analysis', appliesTo: 'all' },
          { id: 'floorplan.core_util', appliesTo: 'floorplan' },
          { id: 'floorplan.aspect_ratio', appliesTo: 'floorplan' },
          { id: 'place.target_density', appliesTo: 'placement' },
          { id: 'cts.max_fanout', appliesTo: 'cts' },
          { id: 'route.top_layer', appliesTo: 'placement,routing' },
          { id: 'geometry.clock_tree', appliesTo: 'all' },
          ...['db.thread_number', 'db.spef_path', 'db.vcd_path'].map((id) => ({
            id,
            applies: 'all',
          })),
        ],
      },
    })
  })

  it('lists ECC DB first without duplicating its parameters under Synthesis', async () => {
    const wrapper = mount(WorkspaceStepConfigDialog)
    await flushPromises()

    expect(wrapper.findAll('.workspace-step-config-heading')).toHaveLength(2)
    expect(
      wrapper.findAll('.workspace-step-config-list button').map((item) => item.text()),
    ).toEqual([
      'ECC DBdb_ecc.json',
      'SynthesisYosys · 2 params',
      'FloorplanECC · 2 params',
      'PlacementPlaceOpt · 2 params',
      'CTSPlaceOpt · 1 param',
      'RoutingPlaceOpt · 1 param',
    ])
    expect(wrapper.text()).not.toContain('DRC')
    expect(wrapper.text()).not.toContain('Legalization')
    expect(wrapper.text()).not.toContain('Macro placement')
    expect(wrapper.text()).not.toContain('Post-floorplan')
    wrapper.unmount()
  })

  it('finds the DB by name and input fields and keeps drafts when switching editors', async () => {
    const wrapper = await mountDialog(StepEnum.ROUTING)
    const search = wrapper.get('input[type="search"]')
    for (const query of [
      'ecc_db',
      'db_ecc.json',
      'thread_number',
      'routing_layer_1st',
      'tech_lef',
      'lef_paths',
      'lib_path',
      'sdc_path',
      'spef_path',
      'vcd_path',
    ]) {
      await search.setValue(query)
      expect(wrapper.get('button[aria-pressed="true"]').text()).toContain('ECC DB')
    }
    await flushPromises()
    await wrapper.get('[name="thread_number"]').setValue(8)
    await search.setValue('')
    await select(wrapper, 'Floorplan')
    expect(wrapper.get('.step-config-root').isVisible()).toBe(true)
    await select(wrapper, 'ECC DB')
    expect(wrapper.get<HTMLInputElement>('[name="thread_number"]').element.value).toBe(
      '8',
    )
    await wrapper.setProps({ initialStepRequest: 2 })
    expect(wrapper.get('button[aria-pressed="true"]').text()).toContain('Routing')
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
    expect(wrapper.get('button[aria-pressed="true"]').text()).toContain('Routing')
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
    await select(wrapper, 'Synthesis')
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
    expect(wrapper.findAll('.workspace-step-config-list button')).toHaveLength(2)
    expect(wrapper.find('.step-config-root').exists()).toBe(false)
    wrapper.unmount()
  })

  it('searches the entire catalog, selects the matching step, and navigates by knob', async () => {
    const wrapper = await mountDialog()
    await wrapper.get('input[type="search"]').setValue('spread movable cells')
    expect(wrapper.findAll('.workspace-step-config-list button')).toHaveLength(1)
    expect(wrapper.get('button[aria-pressed="true"]').text()).toContain('Placement')
    expect(wrapper.get('[title="1 matches"]').text()).toBe('1')
    expect(wrapper.get('[data-query]').text()).toBe('spread movable cells')
    expect(wrapper.get('[data-match]').text()).toBe('place.target_density')
    await clickButton(wrapper, 'Navigate')
    expect(wrapper.get<HTMLInputElement>('input[type="search"]').element.value).toBe('')
    const panel = wrapper.getComponent({ name: 'StepConfigPanel' })
    expect(panel.props('requestedKnob')).toEqual({ id: 'place.target_density' })
    wrapper.unmount()
  })

  it('keeps drafts across step switches and confirms close even from a clean step', async () => {
    const wrapper = await mountDialog(StepEnum.FLOORPLAN)
    const { active, settle } = useConfirmDialog()
    await wrapper.get('.step-config-root input').setValue('8')
    await select(wrapper, 'Placement')
    await wrapper.get('.step-config-root input').setValue('7')
    await select(wrapper, 'Routing')
    expect(active.value).toBeUndefined()
    expect(wrapper.findAll('[title="1 pending changes"]')).toHaveLength(2)
    expect(wrapper.text()).toContain('2 pending parameter changes across 2 steps')
    const close = wrapper.vm.confirmDiscardChanges()
    expect(active.value?.options.confirmLabel).toBe('Discard changes')
    settle(active.value!, false)
    expect(await close).toBe(false)
    await select(wrapper, 'Floorplan')
    expect(wrapper.get<HTMLInputElement>('.step-config-root input').element.value).toBe(
      '8',
    )
    await clickButton(wrapper, 'Discard All')
    settle(active.value!, true)
    await flushPromises()
    expect(wrapper.get<HTMLInputElement>('.step-config-root input').element.value).toBe(
      '1',
    )
    expect(wrapper.findAll('[title="1 pending changes"]')).toHaveLength(0)
    wrapper.unmount()
  })

  it('persists synthesis frequency as an unscoped workspace parameter', async () => {
    testState.flowProjectionAvailable = true
    testState.synthesisParameter = 'design.frequency_mhz'
    const wrapper = await mountDialog(StepEnum.SYNTHESIS, true)
    await wrapper.get('.step-config-root input').setValue('200')
    await clickButton(wrapper, 'Save active')
    await flushPromises()
    expect(testState.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        stepId: 'synthesis',
        parameters: { 'design.frequency_mhz': 200 },
        expectedWorkspaceRevision: 1,
      }),
    )
    expect(wrapper.emitted('saved')).toEqual([[new Map([['design.frequency_mhz', 200]])]])
    wrapper.unmount()
  })

  it('saves immediately when no executed steps are affected', async () => {
    testState.flowProjectionAvailable = true
    const wrapper = await mountDialog(StepEnum.PLACEMENT)
    await wrapper.get('.step-config-root input').setValue('3')
    await clickButton(wrapper, 'Save active')
    await flushPromises()
    expect(wrapper.text()).not.toContain('Review downstream changes')
    expect(testState.persist).toHaveBeenCalledWith(
      expect.objectContaining({
        stepId: 'placement',
        expectedWorkspaceRevision: 1,
        parameters: { 'place.target_density': 3 },
      }),
    )
    expect(wrapper.text()).not.toContain('Save All')
    expect(testState.runFlow).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('reports committed inline parameter values for iteration snapshots', async () => {
    testState.flowProjectionAvailable = true
    const wrapper = await mountDialog(StepEnum.PLACEMENT, true)
    await wrapper.get('.step-config-root input').setValue('0.7')
    expect(wrapper.emitted('saved')).toBeUndefined()
    await clickButton(wrapper, 'Save active')
    await flushPromises()
    expect(wrapper.emitted('saved')).toEqual([
      [new Map([['placement:place.target_density', 0.7]])],
    ])
    wrapper.unmount()
  })

  it('requires confirmation for a routing edit when flow state is unavailable', async () => {
    testState.flowProjectionAvailable = false
    testState.routeParameter = 'route.bottom_layer'
    const wrapper = await mountDialog(StepEnum.ROUTING)
    await wrapper.get('.step-config-root input').setValue('3')
    await clickButton(wrapper, 'Save All (1)')
    expect(wrapper.get('[role="alert"]').text()).toContain(
      'Flow execution state is unavailable.',
    )
    expect(wrapper.text()).not.toContain('Save & Rerun')
    expect(testState.persist).not.toHaveBeenCalled()
    await clickButton(wrapper, 'Save')
    await flushPromises()
    expect(testState.persist).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        stepId: 'routing',
        parameters: { 'route.bottom_layer': 3 },
      }),
    )
    expect(testState.runFlow).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('serializes four dirty steps and uses each committed revision for the next save', async () => {
    const wrapper = await mountDialog(StepEnum.SYNTHESIS)
    const lifecycle = useWorkspaceLifecycle()
    await wrapper.get('.step-config-root input').setValue('4')
    for (const label of ['Floorplan', 'Placement', 'Routing']) {
      await select(wrapper, label)
      await wrapper.get('.step-config-root input').setValue('3')
    }
    let release!: () => void
    testState.persist.mockImplementation(
      ({ expectedWorkspaceRevision }) =>
        new Promise((resolve) => {
          release = () => resolve({ workspaceRevision: expectedWorkspaceRevision + 1 })
        }),
    )
    await clickButton(wrapper, 'Save All (4)')
    for (const revision of [1, 2, 3, 4]) {
      await flushPromises()
      expect(testState.persist).toHaveBeenCalledTimes(revision)
      expect(testState.persist.mock.calls.at(-1)![0].expectedWorkspaceRevision).toBe(
        revision,
      )
      expect(lifecycle.session.value.workspaceRevision).toBe(revision)
      release()
    }
    await flushPromises()
    expect(lifecycle.session.value.workspaceRevision).toBe(5)
    wrapper.unmount()
  })

  it('refreshes and stops the batch chain after a missing apply receipt', async () => {
    const message =
      'ECC param apply did not return a committed Workspace Revision receipt.'
    testState.persist.mockRejectedValueOnce(new Error(message))
    const wrapper = await mountDialog(StepEnum.FLOORPLAN)
    await wrapper.get('.step-config-root input').setValue('4')
    await select(wrapper, 'Routing')
    await wrapper.get('.step-config-root input').setValue('3')
    const lifecycle = useWorkspaceLifecycle()
    const versions = lifecycle.resourceVersions.value
    await clickButton(wrapper, 'Save All (2)')
    await flushPromises()
    expect(testState.persist).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        stepId: 'pre_floorplan',
        expectedWorkspaceRevision: 1,
      }),
    )
    expect(testState.read).not.toHaveBeenCalled()
    expect(wrapper.get('[role="alert"]').text()).toBe(
      `Could not save Floorplan. ${message}`,
    )
    expect(wrapper.text()).toContain('Save All (2)')
    expect(lifecycle.session.value.workspaceRevision).toBe(1)
    for (const scope of ['step-config', 'step', 'flow'] as const) {
      expect(lifecycle.resourceVersions.value[scope]).toBe(versions[scope] + 1)
    }
    wrapper.unmount()
  })

  it('previews, cancels, then saves in flow order and retains only unsuccessful patches', async () => {
    testState.flowState = 'succeeded'
    testState.persist
      .mockResolvedValueOnce({ workspaceRevision: 2 })
      .mockRejectedValueOnce(new Error('conflict'))
    const wrapper = await mountDialog(StepEnum.ROUTING)
    await wrapper.get('.step-config-root input').setValue('3')
    await select(wrapper, 'Floorplan')
    await wrapper.get('.step-config-root input').setValue('4')
    await clickButton(wrapper, 'Save All (2)')
    expect(wrapper.text()).toContain('Review downstream changes')
    expect(wrapper.text()).toContain('1 → 4')
    await clickButton(wrapper, 'Cancel')
    expect(testState.persist).not.toHaveBeenCalled()
    await clickButton(wrapper, 'Save All (2)')
    await clickButton(wrapper, 'Save & Rerun Pre-floorplan')
    await flushPromises()
    expect(
      testState.persist.mock.calls.map(([request]) => [
        request.stepId,
        request.expectedWorkspaceRevision,
      ]),
    ).toEqual([
      ['pre_floorplan', 1],
      ['routing', 2],
    ])
    expect(testState.runFlow).not.toHaveBeenCalled()
    expect(wrapper.get('[role="alert"]').text()).toMatch(
      /Saved Floorplan.*Routing failed at revision 2.*conflict.*remaining: 1/,
    )
    expect(wrapper.text()).toContain('Save All (1)')
    testState.read.mockResolvedValue(live('routing', { 'route.thread_num': 1 }))
    await clickButton(wrapper, 'Save All (1)')
    await clickButton(wrapper, 'Save Only')
    await flushPromises()
    expect(wrapper.text()).not.toContain('Save All')
    expect(wrapper.emitted('close')).toBeUndefined()
    wrapper.unmount()
  })

  it.each([false, true])(
    'commits before rerun and honors the Chip Viewer guard (busy=%s)',
    async (busy) => {
      testState.viewerBusy = busy
      testState.flowState = 'failed'
      const wrapper = await mountDialog(StepEnum.PLACEMENT)
      await wrapper.get('.step-config-root input').setValue('3')
      await clickButton(wrapper, 'Save All (1)')
      await clickButton(wrapper, 'Save & Rerun Placement')
      await flushPromises()
      expect(testState.persist).toHaveBeenCalledOnce()
      if (busy) {
        expect(testState.runFlow).not.toHaveBeenCalled()
        expect(wrapper.get('[role="alert"]').text()).toMatch(
          /All changes saved.*Chip Viewer/,
        )
        expect(wrapper.emitted('close')).toBeUndefined()
      } else {
        expect(useWorkspaceLifecycle().session.value.workspaceRevision).toBe(2)
        expect(testState.runFlow).toHaveBeenCalledWith({
          step: 'placement',
          rerun: true,
          resetDependents: true,
        })
        expect(wrapper.emitted('close')).toEqual([[]])
      }
      wrapper.unmount()
    },
  )

  it('indexes the literal appliesTo list and saves the shared draft once from a valid step', async () => {
    testState.flowState = 'succeeded'
    const wrapper = await mountDialog(StepEnum.PLACEMENT)
    await wrapper.get('input[type="search"]').setValue('route.top_layer')
    expect(
      wrapper
        .findAll('.workspace-step-config-list button')
        .map((button) => button.text()),
    ).toEqual([expect.stringContaining('Placement'), expect.stringContaining('Routing')])
    expect(wrapper.get('[data-match]').text()).toBe('route.top_layer')
    await wrapper.get('select').setValue('MET4')
    await select(wrapper, 'Routing')
    expect(wrapper.get('[data-match]').text()).toBe('route.top_layer')
    expect(wrapper.get('select').element.value).toBe('MET4')
    await wrapper.get('select').setValue('MET5')
    await clickButton(wrapper, 'Save All (1)')
    expect(wrapper.text()).toContain('Review downstream changes')
    expect(wrapper.text()).toContain('"MET3" → "MET5"')
    expect(
      wrapper.findAll('li').filter((item) => item.text().includes('route.top_layer')),
    ).toHaveLength(1)
    expect(wrapper.text()).toContain('Save & Rerun Placement')
    await clickButton(wrapper, 'Save & Rerun Placement')
    await flushPromises()
    expect(testState.persist).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        stepId: 'placement',
        parameters: { 'route.top_layer': 'MET5' },
      }),
    )
    expect(testState.runFlow).toHaveBeenCalledWith(
      expect.objectContaining({ step: 'placement' }),
    )
    wrapper.unmount()
  })

  it.each([null, 0.05])(
    'reads back the effective value %s after removing an override',
    async (inherited) => {
      const param = 'place.placement_initial_learning_rate_max'
      testState.initialLearningRate = inherited
      const wrapper = await mountDialog(StepEnum.PLACEMENT)
      await clickButton(wrapper, 'Set learning rate')
      await clickButton(wrapper, 'Save All (1)')
      await flushPromises()
      expect(testState.persist).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          parameters: { [param]: 0.1 },
          expectedWorkspaceRevision: 1,
        }),
      )
      expect(wrapper.get('[data-learning-rate]').text()).toBe('0.1')

      testState.persist.mockResolvedValue({ workspaceRevision: 3 })
      testState.read.mockImplementation(async () => ({
        ...live('placement', { [param]: inherited }),
        workspaceRevision: useWorkspaceLifecycle().session.value.workspaceRevision,
        parameters: [
          {
            param,
            value:
              useWorkspaceLifecycle().session.value.workspaceRevision === 2
                ? 0.1
                : inherited,
            default: null,
            applies: 'placement',
            source: inherited === null ? 'default' : 'project',
          },
        ],
      }))
      await clickButton(wrapper, 'Remove learning rate override')
      await clickButton(wrapper, 'Save All (1)')
      await flushPromises()
      expect(testState.persist).toHaveBeenLastCalledWith(
        expect.objectContaining({
          expectedWorkspaceRevision: 2,
          stepId: 'placement',
          parameters: {},
          unsetParameters: [param],
        }),
      )
      expect(testState.read).toHaveBeenLastCalledWith({
        step: 'placement',
        workspaceHandle: 'demo',
      })
      expect(wrapper.get('[data-learning-rate]').text()).toBe(JSON.stringify(inherited))
      if (inherited === null) {
        expect(testState.showToast).not.toHaveBeenCalled()
      } else {
        expect(testState.showToast).toHaveBeenCalledWith(
          expect.objectContaining({
            severity: 'info',
            summary: expect.stringContaining('Restored inherited values'),
          }),
        )
      }
      expect(wrapper.text()).not.toContain('Save All')
      wrapper.unmount()
    },
  )

  it('labels a pending override removal in the editor and save preview', async () => {
    testState.flowState = 'succeeded'
    testState.initialLearningRate = 0.1
    const wrapper = await mountDialog(StepEnum.PLACEMENT)
    await clickButton(wrapper, 'Remove learning rate override')
    expect(wrapper.get('.sc-field span').text()).toBe('Remove workspace override')
    await clickButton(wrapper, 'Save All (1)')
    expect(wrapper.text()).toContain(
      '0.1 → Remove workspace override (restore inherited baseline)',
    )
    expect(testState.persist).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('offers and dispatches a full rerun for a first-stage workspace-wide change', async () => {
    testState.synthesisParameter = 'flow.run_analysis'
    testState.flowState = 'succeeded'
    const wrapper = await mountDialog(StepEnum.SYNTHESIS)
    await wrapper.get('.step-config-root input').setValue('2')
    await clickButton(wrapper, 'Save All (1)')
    await clickButton(wrapper, 'Save & Rerun Full Flow')
    await flushPromises()
    expect(testState.persist).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ stepId: 'synthesis' }),
    )
    expect(testState.runAllFlow).toHaveBeenCalledExactlyOnceWith({ rerun: true })
    expect(testState.runFlow).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it.each([true, false])(
    'immediately saves output-only edits (flow projection available: %s)',
    async (available) => {
      testState.flowState = 'succeeded'
      testState.flowProjectionAvailable = available
      testState.synthesisParameter = 'geometry.snapshot'
      const wrapper = await mountDialog(StepEnum.SYNTHESIS)
      await wrapper.get('.step-config-root input').setValue('2')
      await clickButton(wrapper, 'Save All (1)')
      await flushPromises()
      expect(wrapper.text()).not.toContain('Review downstream changes')
      expect(testState.persist).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          parameters: { 'geometry.snapshot': 2 },
        }),
      )
      expect(testState.runFlow).not.toHaveBeenCalled()
      expect(testState.runAllFlow).not.toHaveBeenCalled()
      wrapper.unmount()
    },
  )

  it.each([false, true])(
    'checks stale drafts before any write (same-field conflict=%s)',
    async (conflict) => {
      const wrapper = await mountDialog(StepEnum.FLOORPLAN)
      await wrapper.get('.step-config-root input').setValue('4')
      await select(wrapper, 'Routing')
      await wrapper.get('.step-config-root input').setValue('5')
      const lifecycle = useWorkspaceLifecycle()
      lifecycle.updateWorkspaceRevision(2, lifecycle.currentSessionId.value)
      testState.read.mockImplementation(({ step }) =>
        Promise.resolve(
          step === 'pre_floorplan'
            ? live(step, { 'floorplan.core_util': 1, 'floorplan.other': true })
            : live(step, { 'route.thread_num': conflict ? 8 : 1 }),
        ),
      )
      testState.persist
        .mockResolvedValueOnce({ workspaceRevision: 3 })
        .mockResolvedValueOnce({ workspaceRevision: 4 })
      await clickButton(wrapper, 'Save All (2)')
      await flushPromises()
      expect(testState.read.mock.calls.map(([request]) => request.step)).toEqual([
        'pre_floorplan',
        'routing',
      ])
      if (conflict) {
        expect(testState.persist).not.toHaveBeenCalled()
        expect(wrapper.get('[role="alert"]').text()).toMatch(
          /External Conflict.*route.thread_num.*draft: 5.*workspace: 8/,
        )
        expect(wrapper.text()).toContain('Save All (2)')
      } else {
        expect(
          testState.persist.mock.calls.map(([request]) => [
            request.stepId,
            request.expectedWorkspaceRevision,
          ]),
        ).toEqual([
          ['pre_floorplan', 2],
          ['routing', 3],
        ])
        expect(wrapper.text()).not.toContain('Save All')
      }
      wrapper.unmount()
    },
  )

  it('clears drafts on workspace changes', async () => {
    const wrapper = await mountDialog(StepEnum.PLACEMENT)
    await wrapper.get('.step-config-root input').setValue('7')
    expect(wrapper.text()).toContain('Save All (1)')
    activateWorkspace('other')
    await flushPromises()
    expect(wrapper.text()).not.toContain('Save All')
    expect(wrapper.get<HTMLInputElement>('.step-config-root input').element.value).toBe(
      '1',
    )
    wrapper.unmount()
  })

  afterEach(() => useWorkspaceLifecycle().closeSession())
})

function live(stepId: string, values: Record<string, unknown>) {
  return {
    status: 'available',
    stepId,
    workspaceRevision: 2,
    parameters: Object.entries(values).map(([param, value]) => ({ param, value })),
  }
}

function activateWorkspace(workspaceId: string) {
  const lifecycle = useWorkspaceLifecycle()
  const scope = lifecycle.beginSession({
    workspaceId,
    projectRoot: '/work/' + workspaceId,
  })
  lifecycle.activateSession(scope.sessionId, { workspaceRevision: 1 })
}

async function mountDialog(initialStep?: StepEnum, inline = false) {
  const wrapper = mount(WorkspaceStepConfigDialog, {
    props: { initialStep, inline },
    global: {
      stubs: {
        Dialog: { props: ['header'], template: '<div>{{ header }}<slot /></div>' },
      },
    },
  })
  await flushPromises()
  return wrapper
}

type DialogWrapper = Awaited<ReturnType<typeof mountDialog>>

async function clickButton(wrapper: DialogWrapper, label: string) {
  await wrapper
    .findAll('button')
    .find((button) => button.text() === label)!
    .trigger('click')
}

async function select(wrapper: DialogWrapper, label: string) {
  await wrapper
    .findAll('.workspace-step-config-list button')
    .find((button) => button.text().startsWith(label))!
    .trigger('click')
  await flushPromises()
}
