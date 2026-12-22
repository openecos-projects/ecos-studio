// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { consumeRequestedStepConfigStep } from '@/composables/stepConfigDialogState'
import { StepEnum } from '@/api/type'
import { computed, nextTick, reactive, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  layoutThumbnails: null as any,
  steps: null as any,
  session: null as any,
  loading: null as any,
  error: null as any,
  refreshFlowStages: vi.fn(),
  getStepDetail: vi.fn(),
}))
vi.mock('@/composables/useBackendFlowStages', () => ({
  useBackendFlowStages: () => ({
    projectedSteps: state.steps,
    dynamicFlowStages: computed(() =>
      state.steps.value.map((step: { stepId: string; name: string }) => ({
        path: step.stepId,
        label: step.name,
      })),
    ),
    isLoading: state.loading,
    error: state.error,
    refreshFlowStages: state.refreshFlowStages,
  }),
}))
vi.mock('@/composables/useHomeSnapshots', () => ({
  useHomeSnapshots: () => ({ layoutThumbnails: state.layoutThumbnails }),
}))
vi.mock('@/stores/backendWorkspaceSession', () => ({
  useBackendWorkspaceSession: () => state.session,
}))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    backendWorkspace: { getStepDetail: state.getStepDetail },
    workspaceCreationModel: {
      get: async () => ({
        discovery: {
          parameterCatalog: [{ id: 'design.frequency_mhz', appliesTo: 'synthesis' }],
        },
      }),
    },
  }),
}))
import type { EccRuntimeOperation } from '@ecos-studio/shared'
import dashboardSource from './WorkspaceFlowDashboard.vue?raw'
import WorkspaceFlowDashboard from './WorkspaceFlowDashboard.vue'

describe('workspace flow diagram', () => {
  beforeEach(() => {
    state.loading = ref(false)
    state.error = ref(null)
    state.refreshFlowStages.mockReset()
    state.layoutThumbnails = ref([])
    state.steps = ref(
      [
        'Synthesis',
        'filler',
        'lvs',
        'drc',
        'antennaCheck',
        'postRouteLec',
        'RCX',
        'sta',
        'powerAnalysis',
        'emir',
        'Harden',
        'Signoff',
      ].map((stepId, order) => ({ stepId, name: stepId, order, state: 'succeeded' })),
    )
    state.session = reactive({
      workspaceContextId: 'context-a',
      projection: { data: { checklist: { status: 'ready', data: { findings: [] } } } },
    })
  })

  function render(stubTeleport = true, withOverview = false) {
    return mount(WorkspaceFlowDashboard, {
      props: {
        log: {
          activeStepName: '',
          contentByKey: {},
          ensureContent: async () => false,
          error: null,
          executionActive: false,
          loading: false,
          segments: [],
        },
      },
      slots: withOverview
        ? {
            overview:
              '<article class="flow-overview test-overview">Status overview</article>',
          }
        : {},
      global: {
        stubs: {
          ReplayControl: { template: '<button class="replay-control">Replay</button>' },
          Teleport: stubTeleport,
          FlowRunControl: {
            props: ['step', 'status'],
            template: '<button class="run-control">{{ step || "Full flow" }}</button>',
          },
          Dialog: {
            props: ['visible'],
            template: '<div v-if="visible" class="test-dialog"><slot /></div>',
          },
          StepChecklistDialog: {
            props: ['step'],
            template: '<div class="checklist-dialog">{{ step.id }}</div>',
          },
          StepReportsDialog: {
            props: ['step'],
            template: '<div class="reports-dialog">{{ step.id }}</div>',
          },
          StepLogDialog: {
            props: ['step'],
            template: '<div class="log-dialog">{{ step.id }}</div>',
          },
          FlowSignoffCard: {
            props: ['eligible'],
            template: '<div class="signoff-milestone">Signoff</div>',
          },
        },
      },
    })
  }

  it('highlights the selected compact card and emits the next step for the inspector', async () => {
    const wrapper = render()
    try {
      await wrapper.setProps({ inlineDetails: true, selectedStepId: 'RCX' })
      const rcx = wrapper.get('.flow-step-card--compact[data-step="RCX"]')
      const sta = wrapper.get('.flow-step-card--compact[data-step="sta"]')
      expect(rcx.attributes('aria-pressed')).toBe('true')
      expect(sta.attributes('aria-pressed')).toBe('false')
      const relatedEdges = () =>
        wrapper
          .findAll('.flow-edges > path.is-related')
          .map((edge) => edge.text())
          .sort()
      expect(relatedEdges()).toEqual(['RCX → sta', 'filler → RCX'])
      expect(
        wrapper
          .findAll('.flow-edges > path')
          .slice(-2)
          .every((edge) => edge.classes().includes('is-related')),
      ).toBe(true)
      await sta.trigger('mouseenter')
      expect(relatedEdges()).toEqual(['RCX → sta', 'sta → Harden'])
      await sta.trigger('mouseleave')
      expect(relatedEdges()).toEqual(['RCX → sta', 'filler → RCX'])
      await sta.trigger('click')
      expect(wrapper.emitted('details')).toEqual([
        [expect.objectContaining({ id: 'sta' })],
      ])
      await wrapper.setProps({ selectedStepId: 'sta' })
      expect(sta.classes()).toContain('is-selected')
      expect(rcx.classes()).not.toContain('is-selected')
    } finally {
      wrapper.unmount()
    }
  })

  it('renders every node and dependency and opens step-specific dialogs without routing', async () => {
    const wrapper = render()
    expect(wrapper.text()).not.toContain('Checks converge before Harden and Signoff')
    expect(wrapper.findAll('.flow-step-card')).toHaveLength(12)
    expect(wrapper.get('svg').text()).toContain('RCX → sta')
    for (const [label, dialog] of [
      ['LVS checklist details', '.checklist-dialog'],
      ['LVS reports', '.reports-dialog'],
      ['LVS log', '.log-dialog'],
      ['Antenna Check checklist details', '.checklist-dialog'],
      ['EMIR reports', '.reports-dialog'],
      ['EMIR log', '.log-dialog'],
    ]) {
      await wrapper.get(`button[aria-label="${label}"]`).trigger('click')
      expect(wrapper.get(dialog).text()).toBe(
        label.startsWith('Antenna')
          ? 'antennaCheck'
          : label.startsWith('EMIR')
            ? 'emir'
            : 'lvs',
      )
    }
    state.session.workspaceContextId = 'context-b'
    await nextTick()
    expect(wrapper.find('.log-dialog').exists()).toBe(false)
  })

  it('opens macro placement from preFloorplan geometry before MacroPlacement runs', async () => {
    const source = {
      id: 'preFloorplan-image',
      kind: 'layout' as const,
      label: 'Pre Floorplan Layout',
      step: 'preFloorplan',
      url: 'blob:preFloorplan',
      hasGeometry: true,
      availability: 'available' as const,
      reason: null,
    }
    state.steps.value = [
      { stepId: 'preFloorplan', name: 'Pre Floorplan', order: 0, state: 'succeeded' },
      {
        stepId: 'macroPlacement',
        name: 'Macro Placement',
        order: 1,
        state: 'not-started',
      },
    ]
    state.layoutThumbnails.value = [source]
    const wrapper = render()

    const macroCard = wrapper.get('[data-step="macroPlacement"]')
    const layoutButton = macroCard.get('button.step-layout')
    expect(layoutButton.text()).toContain('Open Chip Viewer')

    await layoutButton.trigger('click')
    expect(wrapper.emitted('layout')).toEqual([[source]])
    wrapper.unmount()
  })

  it('keeps the status overview outside the movable canvas when fitting', async () => {
    const wrapper = render(false, true)
    const overview = wrapper.get('.test-overview').element
    const viewport = wrapper.get('.flow-scroll').element as HTMLElement
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 640 },
      clientHeight: { configurable: true, value: 360 },
    })
    expect(wrapper.get('.flow-overview').text()).toContain('Status overview')
    expect(wrapper.get('.flow-overview').element.parentElement).toBe(
      wrapper.get('.workspace-flow-dashboard').element,
    )
    expect(overview.nextElementSibling).toBe(wrapper.get('.flow-viewport').element)
    expect(wrapper.get('.flow-scroll').element.parentElement).toBe(
      wrapper.get('.flow-viewport').element,
    )
    expect(wrapper.find('.flow-scroll .test-overview').exists()).toBe(false)
    await wrapper.get('input[aria-label="Flow diagram zoom"]').setValue('1')
    expect(wrapper.get('.test-overview').element).toBe(overview)
    await wrapper.get('button[aria-label="Fit flow diagram"]').trigger('click')
    await nextTick()
    await nextTick()
    expect(wrapper.get('.test-overview').element).toBe(overview)
    await nextTick()
    expect(wrapper.get('.test-overview').element).toBe(overview)
    wrapper.unmount()
  })

  it('renders lane bands and wires the toolbar and card actions', async () => {
    const wrapper = render()
    expect(
      wrapper.findAll('.flow-lane').map((lane) => lane.attributes('data-lane')),
    ).toEqual(['floorplan', 'implementation', 'verification'])
    const toolbar = wrapper.get('.flow-header')
    expect(toolbar.find('.run-control').exists()).toBe(true)
    expect(toolbar.find('.replay-control').exists()).toBe(true)
    expect(toolbar.findAll('button').map((button) => button.text())).toContain('Config')
    await wrapper.get('[aria-label="Zoom to 100%"]').trigger('click')
    expect(wrapper.get('[aria-label="Zoom to 100%"]').text()).toBe('100%')
    await wrapper.get('[aria-label="Zoom out"]').trigger('click')
    expect(wrapper.get('[aria-label="Zoom to 100%"]').text()).toBe('95%')
    await wrapper.get('[aria-label="Zoom in"]').trigger('click')
    expect(wrapper.get('[aria-label="Zoom to 100%"]').text()).toBe('100%')
    await flushPromises()
    expect(wrapper.find('[aria-label="Configure DRC"]').exists()).toBe(false)
    await wrapper.get('[aria-label="Configure Synthesis"]').trigger('click')
    expect(consumeRequestedStepConfigStep()).toBe(StepEnum.SYNTHESIS)
    await wrapper.get('[aria-label="Fork workspace from Synthesis"]').trigger('click')
    expect(wrapper.emitted('fork')?.[0]).toEqual([
      expect.objectContaining({ id: 'Synthesis' }),
      'filler',
    ])
    await wrapper
      .findAll('.flow-tool')
      .find((button) => button.text() === 'Live Log')!
      .trigger('click')
    expect(wrapper.emitted('toggle-log')).toEqual([[]])
    wrapper.unmount()
  })

  it('keeps only zoom and fit controls in the minimal toolbar', async () => {
    const wrapper = render()
    await wrapper.setProps({ minimalToolbar: true })
    const toolbar = wrapper.get('.flow-header')
    expect(toolbar.element.parentElement).toBe(wrapper.get('.flow-viewport').element)
    expect(toolbar.find('h2').exists()).toBe(false)
    expect(
      toolbar.findAll('button').map((button) => button.attributes('aria-label')),
    ).toEqual(['Zoom out', 'Zoom to 100%', 'Zoom in', 'Fit flow diagram'])
    const slider = toolbar.get<HTMLInputElement>('input[type="range"]')
    const reset = toolbar.get('[aria-label="Zoom to 100%"]')
    await slider.setValue('0.75')
    expect(reset.text()).toBe('75%')
    expect(toolbar.find('output').exists()).toBe(false)
    await reset.trigger('click')
    expect(reset.text()).toBe('100%')
    expect(slider.element.value).toBe('1')
    wrapper.unmount()
  })

  it('streams into parallel checkers and keeps one clock across telemetry updates', async () => {
    vi.useFakeTimers()
    const wrapper = render()
    try {
      const operation: EccRuntimeOperation = {
        operationId: 'run-a',
        kind: 'flow',
        origin: 'gui',
        createdAt: 1,
        updatedAt: 1,
        currentTool: '',
        error: null,
        result: null,
        rerun: false,
        step: '',
        workspaceId: 'ws-a',
        state: 'running',
        currentStep: 'lvs',
        ongoingSteps: ['lvs'],
        subflows: {
          lvs: [
            { name: 'Load', state: 'Success' },
            { name: 'Compare', state: 'Ongoing' },
          ],
        },
      }
      await wrapper.setProps({ inlineDetails: true, operation })
      const timers = vi.getTimerCount()
      await vi.advanceTimersByTimeAsync(2000)
      await wrapper.setProps({
        operation: {
          ...operation,
          ongoingSteps: ['lvs', 'drc'],
          liveProgress: { step: 'drc', message: 'Iter 3', metrics: {} },
        },
      })
      expect(vi.getTimerCount()).toBe(timers)
      expect(wrapper.get('[data-step="lvs"] .step-duration').text()).toBe('00:02')
      expect(wrapper.get('[data-step="drc"] .step-duration').text()).toBe('00:00')
      expect(wrapper.get('[data-step="lvs"] .step-memory').text()).toBe('Compare')
      expect(
        wrapper.get('[data-step="lvs"] .step-runtime-bar span').attributes('style'),
      ).toBe('width: 50%;')
      expect(wrapper.get('[data-step="drc"] .step-memory').text()).toBe('Iter 3')
      expect(
        wrapper.findAll('path.is-active.is-flowing').map((edge) => edge.text()),
      ).toEqual(expect.arrayContaining(['filler → lvs', 'filler → drc']))
      expect(
        wrapper.findAll('.is-active-lane').map((lane) => lane.attributes('data-lane')),
      ).toEqual(['verification'])
      await wrapper.setProps({ operation: undefined })
      expect(wrapper.find('.is-active-lane, .is-flowing').exists()).toBe(false)
      expect(vi.getTimerCount()).toBe(timers - 1)
      await wrapper.setProps({ operation })
      wrapper.unmount()
      expect(vi.getTimerCount()).toBe(timers - 1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads subflow progress for the running step at the displayed revision', async () => {
    state.session.projection.data.revision = {
      status: 'ready',
      data: { workspaceRevision: 3 },
    }
    state.steps.value[2].state = 'running'
    state.getStepDetail.mockResolvedValue({
      workspaceContextId: 'context-a',
      workspaceRevision: 3,
      detail: {
        status: 'ready',
        data: {
          step: { state: 'running' },
          subflow: {
            status: 'available',
            steps: [
              { name: 'Load', state: 'Success' },
              { name: 'Compare', state: 'Ongoing' },
            ],
          },
        },
      },
    })
    const wrapper = render()
    await wrapper.setProps({ inlineDetails: true })
    await flushPromises()
    expect(state.getStepDetail).toHaveBeenCalledWith({
      workspaceContextId: 'context-a',
      workspaceRevision: 3,
      stepId: 'lvs',
    })
    expect(wrapper.get('[data-step="lvs"] .step-memory').text()).toBe('Compare')
    expect(
      wrapper.get('[data-step="lvs"] .step-runtime-bar span').attributes('style'),
    ).toBe('width: 50%;')
    state.session.workspaceContextId = 'context-b'
    await flushPromises()
    expect(wrapper.get('[data-step="lvs"] .step-runtime-bar').classes()).toContain(
      'is-sweeping',
    )
    wrapper.unmount()
  })

  it('keeps incoming edges static under reduced motion', () => {
    expect(dashboardSource).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.flow-edges > path\.is-flowing\s*\{\s*animation: none;/,
    )
  })

  it('summarizes raw runtimes and cycles through issues in the Inspector', async () => {
    state.steps.value = [
      {
        stepId: 'Synthesis',
        name: 'Synthesis',
        order: 0,
        state: 'succeeded',
        runtimeSeconds: 60,
      },
      {
        stepId: 'place',
        name: 'Place',
        order: 1,
        state: 'succeeded',
        runtimeSeconds: 30,
        checklistStatus: 'attention',
      },
      { stepId: 'cts', name: 'CTS', order: 2, state: 'failed', runtimeSeconds: 12 },
      {
        stepId: 'route',
        name: 'Route',
        order: 3,
        state: 'running',
        checklistStatus: 'blocked',
      },
    ]
    const wrapper = render()
    await wrapper.setProps({ inlineDetails: true, minimalToolbar: true })
    const pill = wrapper.get('.flow-viewport > .flow-status-pill')
    expect(pill.get('.flow-status-progress').text()).toBe('2/4')
    expect(pill.find('.flow-status-live').exists()).toBe(true)
    expect(pill.get('.flow-status-runtime').text()).toBe('1m 42s')
    expect(
      wrapper.get('[data-step="place"] .step-runtime-bar span').attributes('style'),
    ).toBe('width: 50%;')
    expect(wrapper.find('[data-step="route"] .step-runtime-bar span').exists()).toBe(
      false,
    )
    const badge = pill.get('button')
    expect(badge.text()).toBe('1 failed · 2 warnings')
    expect(badge.classes()).toContain('has-failure')
    for (const id of ['place', 'cts', 'route', 'place']) {
      await badge.trigger('click')
      expect(wrapper.emitted('details')?.slice(-1)[0]).toEqual([
        expect.objectContaining({ id }),
      ])
      await wrapper.setProps({ selectedStepId: id })
    }
    state.steps.value = state.steps.value.map((step: Record<string, unknown>) => ({
      ...step,
      state: 'succeeded',
      checklistStatus: 'passed',
    }))
    await nextTick()
    expect(pill.find('button').exists()).toBe(false)
    expect(pill.get('.flow-status-progress').text()).toBe('4/4')
    expect(pill.find('.flow-status-done').exists()).toBe(true)
    wrapper.unmount()
  })

  it('keeps finalization gated when execution succeeded but verification evidence is absent', async () => {
    const wrapper = render()
    await wrapper.get('button[aria-label="Succeeded — run Harden"]').trigger('click')
    expect(wrapper.get('.test-dialog').text()).toContain(
      'require mandatory verification steps',
    )
    expect(wrapper.findAll('.run-control')).toHaveLength(1)
    state.session.projection.data.checklist.data.findings = state.steps.value
      .filter((step: { stepId: string }) =>
        ['lvs', 'drc', 'postRouteLec', 'RCX', 'sta', 'powerAnalysis'].includes(
          step.stepId,
        ),
      )
      .map((step: { stepId: string }) => ({
        id: step.stepId,
        step: step.stepId,
        state: 'pass',
        blocked: false,
        title: 'Passed',
        summary: '',
        category: 'gate',
      }))
    await nextTick()
    expect(wrapper.get('.step-run-action').text()).toContain('Harden')
    expect(wrapper.findAll('.run-control')).toHaveLength(2)
  })

  it('shows advisory attention without preventing Harden when mandatory checks pass', async () => {
    const required = ['lvs', 'drc', 'postRouteLec', 'RCX', 'sta', 'powerAnalysis']
    const advisory = ['antennaCheck', 'emir']
    state.steps.value = state.steps.value.map((step: { stepId: string }) => ({
      ...step,
      state: advisory.includes(step.stepId) ? 'failed' : 'succeeded',
    }))
    state.session.projection.data.checklist.data.findings = [
      ...required,
      ...advisory,
    ].map((step) => ({
      id: `flow.${step}.completed`,
      step,
      state: advisory.includes(step) ? 'warning' : 'pass',
      blocked: false,
      title: step,
      summary: '',
      category: 'flow',
    }))
    const wrapper = render()
    for (const label of ['Antenna Check', 'EMIR']) {
      const button = wrapper.get(`button[aria-label="${label} checklist details"]`)
      expect(
        button.element.closest('.flow-step-card')?.getAttribute('data-check-state'),
      ).toBe('warning')
    }
    await wrapper.get('button[aria-label="Succeeded — run Harden"]').trigger('click')
    expect(wrapper.get('.step-run-action').text()).toContain('Harden')
    wrapper.unmount()
  })

  it('shows Signoff as a delivery milestone when ECC ends at Harden, without adding a runtime step', () => {
    state.steps.value = state.steps.value.filter(
      (step: { stepId: string }) => step.stepId !== 'Signoff',
    )
    const wrapper = render()
    expect(wrapper.find('.signoff-milestone').exists()).toBe(true)
    expect(wrapper.findAll('.flow-step-card')).toHaveLength(11)
    expect(wrapper.get('svg').text()).toContain('Harden → signoff-package-review')
  })

  it('fits and centers the existing diagram without replacing any step cards', async () => {
    const wrapper = render(false)
    const step = wrapper.find('.flow-step-card').element
    const viewport = wrapper.get('.flow-scroll').element as HTMLElement
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 600 },
    })
    const canvas = wrapper.get('.flow-canvas').element as HTMLElement
    const graphWidth = Number.parseFloat(canvas.style.width)
    const graphHeight = Number.parseFloat(canvas.style.height)
    const expectedZoom = Math.max(
      0.25,
      Math.min(
        1.5,
        Math.floor(Math.min((800 - 48) / graphWidth, (600 - 48) / graphHeight) * 20) / 20,
      ),
    )

    await wrapper.get('button[aria-label="Fit flow diagram"]').trigger('click')
    await nextTick()
    await nextTick()
    await nextTick()

    expect(wrapper.get('[aria-label="Zoom to 100%"]').text()).toBe(
      `${Math.round(expectedZoom * 100)}%`,
    )
    expect(wrapper.find('.flow-step-card').element).toBe(step)
    const canvasLeft = Number.parseFloat(canvas.style.left)
    const canvasTop = Number.parseFloat(canvas.style.top)
    expect(viewport.scrollLeft).toBeCloseTo(
      Math.max(0, canvasLeft + (graphWidth * expectedZoom) / 2 - 400),
    )
    expect(viewport.scrollTop).toBeCloseTo(
      Math.max(0, canvasTop + (graphHeight * expectedZoom) / 2 - 300),
    )
    expect(wrapper.find('.workspace-flow-dashboard').classes()).not.toContain(
      'is-expanded',
    )
    await nextTick()
    wrapper.unmount()
  })

  it('fits the first flow layout automatically when the workspace opens', async () => {
    const wrapper = render(false)
    const viewport = wrapper.get('.flow-scroll').element as HTMLElement
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 600 },
    })
    window.dispatchEvent(new Event('resize'))
    await nextTick()
    await nextTick()
    await nextTick()

    const canvas = wrapper.get('.flow-canvas').element as HTMLElement
    const graphWidth = Number.parseFloat(canvas.style.width)
    const graphHeight = Number.parseFloat(canvas.style.height)
    const expectedZoom = Math.max(
      0.25,
      Math.min(
        1.5,
        Math.floor(Math.min((800 - 48) / graphWidth, (600 - 48) / graphHeight) * 20) / 20,
      ),
    )

    expect(wrapper.get('[aria-label="Zoom to 100%"]').text()).toBe(
      `${Math.round(expectedZoom * 100)}%`,
    )
    wrapper.unmount()
  })

  it('waits for loaded workspace content before the initial fit', async () => {
    state.loading.value = true
    const wrapper = render(false)
    const viewport = wrapper.get('.flow-scroll').element as HTMLElement
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 600 },
    })
    window.dispatchEvent(new Event('resize'))
    await nextTick()
    await nextTick()
    await nextTick()
    expect(wrapper.get('[aria-label="Zoom to 100%"]').text()).toBe('75%')

    state.loading.value = false
    await nextTick()
    await nextTick()
    await nextTick()

    const canvas = wrapper.get('.flow-canvas').element as HTMLElement
    const graphWidth = Number.parseFloat(canvas.style.width)
    const graphHeight = Number.parseFloat(canvas.style.height)
    const expectedZoom = Math.max(
      0.25,
      Math.min(
        1.5,
        Math.floor(Math.min((800 - 48) / graphWidth, (600 - 48) / graphHeight) * 20) / 20,
      ),
    )
    expect(wrapper.get('[aria-label="Zoom to 100%"]').text()).toBe(
      `${Math.round(expectedZoom * 100)}%`,
    )
    wrapper.unmount()
  })

  it('zooms continuously with the slider and clamps Ctrl-wheel zoom to its bounds', async () => {
    const wrapper = render()
    const slider = wrapper.get('input[aria-label="Flow diagram zoom"]')
    expect(slider.attributes('type')).toBe('range')
    await slider.setValue('1.1')
    expect(wrapper.get('[aria-label="Zoom to 100%"]').text()).toBe('110%')
    expect(wrapper.get('.flow-canvas').attributes('style')).toContain('scale(1.1)')
    await wrapper.get('.flow-scroll').trigger('wheel', { deltaY: -100 })
    expect(wrapper.get('[aria-label="Zoom to 100%"]').text()).toBe('110%')
    await wrapper.get('.flow-scroll').trigger('wheel', { ctrlKey: true, deltaY: -100 })
    expect(wrapper.get('[aria-label="Zoom to 100%"]').text()).toBe('115%')
    await slider.setValue('1.5')
    await wrapper.get('.flow-scroll').trigger('wheel', { ctrlKey: true, deltaY: -100 })
    expect(wrapper.get('[aria-label="Zoom to 100%"]').text()).toBe('150%')
    await slider.setValue('0.25')
    await wrapper.get('.flow-scroll').trigger('wheel', { ctrlKey: true, deltaY: 100 })
    expect(wrapper.get('[aria-label="Zoom to 100%"]').text()).toBe('25%')
    wrapper.unmount()
  })

  it('preserves the Ctrl-wheel pointer anchor instead of returning to the first step', async () => {
    const wrapper = render(false)
    await nextTick()
    const viewport = wrapper.get('.flow-scroll').element as HTMLElement
    viewport.scrollLeft = 100
    viewport.scrollTop = 200
    const wheel = Object.assign(new Event('wheel', { cancelable: true }), {
      ctrlKey: true,
      deltaY: -100,
      clientX: 25,
      clientY: 50,
    })
    viewport.dispatchEvent(wheel)
    await nextTick()
    await nextTick()
    expect(wheel.defaultPrevented).toBe(true)
    expect(viewport.scrollLeft).toBeCloseTo((125 / 0.75) * 0.8 - 25)
    expect(viewport.scrollTop).toBeCloseTo((250 / 0.75) * 0.8 - 50)
    wrapper.unmount()
  })

  it('shows grabbing on left-button press and pans after the drag threshold', async () => {
    const wrapper = render(false)
    await nextTick()
    const viewport = wrapper.get('.flow-scroll')
    const element = viewport.element as HTMLElement
    element.scrollLeft = 100
    element.scrollTop = 200
    const canvas = wrapper.get('.flow-canvas')
    await canvas.trigger('pointerdown', {
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      button: 0,
      clientX: 100,
      clientY: 100,
    })
    expect(viewport.classes()).toContain('is-panning')
    await viewport.trigger('pointermove', {
      pointerId: 1,
      buttons: 1,
      clientX: 98,
      clientY: 99,
    })
    expect(element.scrollLeft).toBe(100)
    expect(viewport.classes()).toContain('is-panning')
    await viewport.trigger('pointermove', {
      pointerId: 1,
      buttons: 1,
      clientX: 70,
      clientY: 60,
    })
    expect(element.scrollLeft).toBe(130)
    expect(element.scrollTop).toBe(240)
    expect(viewport.classes()).toContain('is-panning')
    await viewport.trigger('pointerup', { pointerId: 1 })
    expect(viewport.classes()).not.toContain('is-panning')
    const click = new MouseEvent('click', { cancelable: true, bubbles: true })
    element.dispatchEvent(click)
    expect(click.defaultPrevented).toBe(true)
    await viewport.trigger('pointermove', {
      pointerId: 1,
      buttons: 1,
      clientX: 20,
      clientY: 20,
    })
    expect(element.scrollLeft).toBe(130)
    wrapper.unmount()
  })

  it('does not pan from action buttons, right mouse button, or touch input', async () => {
    const wrapper = render(false)
    await nextTick()
    const viewport = wrapper.get('.flow-scroll')
    const element = viewport.element as HTMLElement
    element.scrollLeft = 100
    for (const [target, pointerType, button] of [
      [wrapper.get('.flow-step-card'), 'mouse', 0],
      [wrapper.get('button[aria-label="LVS reports"]'), 'mouse', 0],
      [wrapper.get('.flow-canvas'), 'mouse', 2],
      [wrapper.get('.flow-canvas'), 'touch', 0],
    ] as const) {
      await target.trigger('pointerdown', {
        pointerId: 1,
        pointerType,
        isPrimary: true,
        button,
        clientX: 100,
        clientY: 100,
      })
      await viewport.trigger('pointermove', {
        pointerId: 1,
        buttons: 1,
        clientX: 20,
        clientY: 20,
      })
      expect(element.scrollLeft).toBe(100)
      expect(viewport.classes()).not.toContain('is-panning')
    }
    await wrapper.get('button[aria-label="LVS reports"]').trigger('click')
    expect(wrapper.get('.reports-dialog').text()).toBe('lvs')
    wrapper.unmount()
  })

  it('cleans up a pan on cancellation, lost capture, window blur, and workspace change', async () => {
    const wrapper = render(false)
    await nextTick()
    const viewport = wrapper.get('.flow-scroll')
    const canvas = wrapper.get('.flow-canvas')
    for (const reason of ['pointercancel', 'lostpointercapture', 'blur', 'workspace']) {
      await canvas.trigger('pointerdown', {
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
        button: 0,
        clientX: 100,
        clientY: 100,
      })
      await viewport.trigger('pointermove', {
        pointerId: 1,
        buttons: 1,
        clientX: 70,
        clientY: 60,
      })
      expect(viewport.classes()).toContain('is-panning')
      if (reason === 'blur') window.dispatchEvent(new Event('blur'))
      else if (reason === 'workspace') state.session.workspaceContextId = 'context-b'
      else await viewport.trigger(reason, { pointerId: 1 })
      await nextTick()
      expect(viewport.classes()).not.toContain('is-panning')
    }
    wrapper.unmount()
  })

  it('renders all 21 snake_case NPC steps when sta and power_analysis run in parallel', async () => {
    const npcSteps = [
      'synthesis',
      'pre_floorplan',
      'macro_placement',
      'post_floorplan',
      'preplace',
      'placement',
      'diff_sizing',
      'cts',
      'legalization',
      'timing_optimization',
      'routing',
      'filler',
      'lvs',
      'drc',
      'antenna_check',
      'post_route_lec',
      'rcx',
      'sta',
      'power_analysis',
      'emir',
      'harden',
    ]
    state.steps.value = npcSteps.map((stepId, order) => ({
      stepId,
      name: stepId,
      order,
      state:
        stepId === 'sta' || stepId === 'power_analysis'
          ? 'running'
          : stepId === 'emir' || stepId === 'harden'
            ? 'not-started'
            : 'succeeded',
    }))
    const wrapper = render()
    try {
      await wrapper.setProps({ inlineDetails: true, minimalToolbar: true })
      expect(wrapper.find('.flow-empty').exists()).toBe(false)
      expect(wrapper.findAll('.flow-step-card')).toHaveLength(21)
      expect(wrapper.find('.signoff-milestone').exists()).toBe(true)
      expect(
        wrapper.findAll('.flow-lane').map((lane) => lane.attributes('data-lane')),
      ).toEqual(['floorplan', 'placement', 'routing', 'verification'])
      expect(
        wrapper.findAll('.is-active-lane').map((lane) => lane.attributes('data-lane')),
      ).toEqual(['verification'])
      expect(
        wrapper.findAll('path.is-active.is-flowing').map((edge) => edge.text()),
      ).toEqual(expect.arrayContaining(['rcx → sta', 'filler → power_analysis']))
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps the Flow DAG visible alongside a non-blocking alert when a refresh error occurs', async () => {
    state.error.value = 'ENGINEERING_SNAPSHOT_SECTION_INVALID'
    const wrapper = render()
    try {
      expect(wrapper.find('.flow-empty').exists()).toBe(false)
      expect(wrapper.find('.flow-scroll').exists()).toBe(true)
      expect(wrapper.findAll('.flow-step-card')).toHaveLength(12)
      expect(wrapper.findAll('.flow-edges > path').length).toBeGreaterThan(0)
      const banner = wrapper.get('.flow-stale-banner[role="alert"]')
      expect(banner.text()).toContain('ENGINEERING_SNAPSHOT_SECTION_INVALID')
      await banner.get('button.flow-stale-refresh').trigger('click')
      expect(state.refreshFlowStages).toHaveBeenCalledOnce()
    } finally {
      wrapper.unmount()
    }
  })

  it('shows the empty error state only when no flow steps are available', () => {
    state.steps.value = []
    state.error.value = 'BACKEND_WORKSPACE_QUERY_FAILED'
    const wrapper = render()
    try {
      expect(wrapper.find('.flow-scroll').exists()).toBe(false)
      expect(wrapper.find('.flow-stale-banner').exists()).toBe(false)
      expect(wrapper.get('.flow-empty[role="alert"]').text()).toContain(
        'BACKEND_WORKSPACE_QUERY_FAILED',
      )
    } finally {
      wrapper.unmount()
    }
  })
})
