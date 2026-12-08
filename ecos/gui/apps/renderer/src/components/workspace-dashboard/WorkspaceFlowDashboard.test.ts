// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { nextTick, reactive, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as flowLayout from './elkFlowLayout'

const state = vi.hoisted(() => ({
  layoutThumbnails: null as any,
  steps: null as any,
  session: null as any,
  loading: null as any,
  operation: null as any,
  activeRun: null as any,
  topologyStatus: null as any,
  topologyMessage: null as any,
  cancelOperation: vi.fn(),
}))
vi.mock('@/composables/useBackendFlowStages', () => ({
  useBackendFlowStages: () => ({
    projectedSteps: state.steps,
    activeOperation: state.operation,
    activeRun: state.activeRun,
    topologyStatus: state.topologyStatus,
    topologyMessage: state.topologyMessage,
    isLoading: state.loading,
    error: ref(null),
  }),
}))
vi.mock('@/stores/backgroundOperationStore', () => ({
  useBackgroundOperationStore: () => ({ cancelOperation: state.cancelOperation }),
}))
vi.mock('@/composables/useHomeSnapshots', () => ({
  useHomeSnapshots: () => ({ layoutThumbnails: state.layoutThumbnails }),
}))
vi.mock('@/stores/backendWorkspaceSession', () => ({
  useBackendWorkspaceSession: () => state.session,
}))
import { FLOW_CARD } from './flowGraphLayout'
import WorkspaceFlowDashboard from './WorkspaceFlowDashboard.vue'

describe('workspace flow diagram', () => {
  beforeEach(() => {
    state.loading = ref(false)
    state.operation = ref(undefined)
    state.activeRun = ref(null)
    state.topologyStatus = ref('planned')
    state.topologyMessage = ref(undefined)
    state.cancelOperation.mockReset().mockResolvedValue(undefined)
    state.layoutThumbnails = ref([])
    state.steps = ref(
      [
        'synthesis',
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
        'Signoff',
      ].map((stepId, order) => ({
        stepId,
        name: stepId,
        category: [
          'lvs',
          'drc',
          'antenna_check',
          'post_route_lec',
          'rcx',
          'sta',
          'power_analysis',
          'emir',
        ].includes(stepId)
          ? 'CHECKER'
          : 'PNR',
        stage: [1, 2, 3, 3, 3, 3, 3, 4, 4, 5, 6, 7][order],
        ...(stepId === 'sta' || stepId === 'power_analysis'
          ? { inputProducers: { filled: 'filler', parasitics: 'rcx' } }
          : stepId === 'emir'
            ? {
                inputProducers: {
                  filled: 'filler',
                  parasitics: 'rcx',
                  power: 'power_analysis',
                },
              }
            : {}),
        order,
        state: 'succeeded',
      })),
    )
    state.session = reactive({
      workspaceContextId: 'context-a',
      refresh: vi.fn(),
      projection: { data: { checklist: { status: 'ready', data: { findings: [] } } } },
    })
  })

  function render(stubTeleport = true, withOverview = false) {
    return mount(WorkspaceFlowDashboard, {
      slots: withOverview
        ? {
            overview:
              '<div class="test-overview"><article class="qor-card">Quality of Results · QoR v3 score · QoR details</article><article class="signoff-overview-card">Signoff Checklist · Sign-off details</article></div>',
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
          FlowSignoffCard: {
            props: ['eligible'],
            template:
              '<button class="signoff-milestone" :disabled="!eligible">Signoff</button>',
          },
        },
      },
    })
  }

  it('renders every node and dependency and routes step actions into the inspector', async () => {
    const wrapper = render()
    expect(wrapper.text()).not.toContain('Checks converge before Harden and Signoff')
    expect(wrapper.findAll('.flow-step-card')).toHaveLength(12)
    const svgText = wrapper.get('svg').text()
    expect(svgText).not.toContain('drc → sta')
    expect(svgText).not.toContain('sta → emir')
    expect(svgText).toContain('rcx → sta')
    expect(svgText).toContain('rcx → power_analysis')
    expect(svgText).toContain('power_analysis → emir')
    expect(svgText).toContain('lvs → harden')
    expect(svgText).toContain('sta → harden')
    expect(svgText).toContain('emir → harden')
    expect(wrapper.findAll('svg > path.is-advisory')).toHaveLength(2)
    expect(wrapper.get('.flow-parallel-group').text()).toBe('Stage 3 · 5 steps')
    await wrapper.get('button[aria-label="Succeeded — run STA"]').trigger('click')
    expect(wrapper.get('.step-inputs').text()).toContain('parasitics')
    expect(wrapper.get('.step-inputs').text()).toContain('RCX')
    const lvs = wrapper.get('.flow-step-card[data-step="lvs"]')
    expect(lvs.attributes('data-check-state')).toBeDefined()
    expect(lvs.text()).not.toMatch(/Reports|Log|Details/)
    await lvs.get('button.step-checklist').trigger('click')
    expect(wrapper.emitted('inspect-step')).toEqual([
      [{ stepId: 'lvs', tab: 'checklist' }],
    ])
    expect(wrapper.emitted('update:selectedStepId')).toEqual([['lvs']])
    expect(wrapper.get('[data-step="lvs"]').classes()).toContain('is-selected')
  })

  it('compares runtimes across the displayed flow as resource data changes', async () => {
    const runtimes: Record<string, number> = { synthesis: 42, sta: 84 }
    state.steps.value = state.steps.value.map((step: { stepId: string }) => ({
      ...step,
      runtimeSeconds: runtimes[step.stepId],
    }))
    const wrapper = render()
    const fill = (id: string) =>
      wrapper.get<HTMLElement>(`[data-step="${id}"] .step-runtime-fill`).element.style
        .width

    expect(fill('synthesis')).toBe('50%')
    expect(fill('sta')).toBe('100%')
    expect(wrapper.get('[data-step="emir"]').find('.step-runtime-bar').exists()).toBe(
      false,
    )

    state.steps.value.find(
      (step: { stepId: string }) => step.stepId === 'sta',
    ).runtimeSeconds = 168
    await nextTick()
    expect(fill('synthesis')).toBe('25%')
    wrapper.unmount()
  })

  it('shows waiting only within a known active flow range', async () => {
    state.steps.value = state.steps.value.map((step: { stepId: string }) => ({
      ...step,
      state: step.stepId === 'sta' ? 'running' : 'not-started',
    }))
    state.operation.value = { kind: 'flow', flowScope: { fromStep: 'sta' } }
    const wrapper = render()
    expect(wrapper.get('[data-step="synthesis"] .step-execution-state').text()).toBe(
      'Not started',
    )
    expect(wrapper.get('[data-step="sta"] .step-execution-state').text()).toBe('Running')
    expect(wrapper.get('[data-step="emir"] .step-execution-state').text()).toBe('Waiting')
    state.operation.value = {
      kind: 'flow',
      flowScope: { fromStep: 'sta', throughStep: 'power_analysis' },
    }
    await nextTick()
    expect(wrapper.get('[data-step="power_analysis"] .step-execution-state').text()).toBe(
      'Waiting',
    )
    expect(wrapper.get('[data-step="emir"] .step-execution-state').text()).toBe(
      'Not started',
    )
    state.operation.value = { kind: 'flow' }
    await nextTick()
    expect(wrapper.get('[data-step="emir"] .step-execution-state').text()).toBe(
      'Not started',
    )
    wrapper.unmount()
  })

  it('shows the fallback topology notice and retries the workspace summary', async () => {
    state.topologyStatus.value = 'fallback-linear'
    state.topologyMessage.value = 'ECC topology metadata could not be read.'
    const wrapper = render()

    expect(wrapper.get('.flow-topology-warning').text()).toContain(
      'ECC topology metadata could not be read.',
    )
    expect(wrapper.get('.flow-topology-warning').attributes('role')).toBe('status')

    await wrapper.get('.flow-topology-warning button').trigger('click')

    expect(state.session.refresh).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('cancels a running step from its card without opening the run dialog', async () => {
    state.steps.value = state.steps.value.map((step: { stepId: string }) => ({
      ...step,
      state: step.stepId === 'sta' ? 'running' : 'not-started',
    }))
    state.operation.value = {
      kind: 'flow',
      operationId: 'operation-1',
      workspaceHandle: 'workspace-handle',
      flowScope: { fromStep: 'sta' },
    }
    state.activeRun.value = {
      operationId: 'operation-1',
      state: 'running',
      currentStep: 'sta',
      cancellable: true,
    }
    const wrapper = render()

    await wrapper
      .get('[data-step="sta"] button[aria-label="Cancel running flow"]')
      .trigger('click')

    expect(state.cancelOperation).toHaveBeenCalledWith(state.operation.value)
    expect(wrapper.find('.test-dialog').exists()).toBe(false)
    wrapper.unmount()
  })

  it('opens macro placement from preFloorplan geometry before MacroPlacement runs', async () => {
    const source = {
      id: 'preFloorplan-image',
      kind: 'layout' as const,
      label: 'Pre Floorplan Layout',
      step: 'pre_floorplan',
      url: 'blob:preFloorplan',
      hasGeometry: true,
      availability: 'available' as const,
      reason: null,
    }
    state.steps.value = [
      { stepId: 'pre_floorplan', name: 'Pre Floorplan', order: 0, state: 'succeeded' },
      {
        stepId: 'macro_placement',
        name: 'Macro Placement',
        order: 1,
        state: 'not-started',
      },
    ]
    state.layoutThumbnails.value = [source]
    const wrapper = render()

    const macroCard = wrapper.get('[data-step="macro_placement"]')
    await wrapper.get('input[aria-label="Flow diagram zoom"]').setValue('1')
    const layoutButton = macroCard.get('button.step-layout')
    expect(layoutButton.text()).toContain('Place macros')

    await layoutButton.trigger('click')
    expect(wrapper.emitted('layout')).toEqual([[source]])
    wrapper.unmount()
  })

  it('keeps the QoR and signoff cards fixed beside the minimap when fitting', async () => {
    const wrapper = render(false, true)
    const overview = wrapper.get('.test-overview').element
    const viewport = wrapper.get('.flow-scroll').element as HTMLElement
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 640 },
      clientHeight: { configurable: true, value: 360 },
    })
    const dashboard = wrapper.get('.workspace-flow-dashboard').element
    const viewportRegion = wrapper.get('.flow-viewport').element
    const header = wrapper.get('.flow-header').element
    const overviewContainer = wrapper.get('.flow-overview').element
    expect(header.parentElement).toBe(dashboard)
    expect(header.nextElementSibling).toBe(viewportRegion)
    expect(wrapper.get('.flow-scroll').element.parentElement).toBe(viewportRegion)
    expect(wrapper.get('.run-control').element.parentElement).toBe(header)
    expect(
      header.contains(wrapper.get('input[aria-label="Flow diagram zoom"]').element),
    ).toBe(true)
    expect(
      header.contains(wrapper.get('button[aria-label="Fit flow diagram"]').element),
    ).toBe(true)
    expect(overviewContainer.parentElement).toBe(viewportRegion)
    expect(wrapper.get('.qor-card').text()).toContain('Quality of Results')
    expect(wrapper.get('.signoff-overview-card').text()).toContain('Signoff Checklist')
    expect(wrapper.get('.flow-minimap').element.parentElement).toBe(viewportRegion)
    await wrapper.get('input[aria-label="Flow diagram zoom"]').setValue('1')
    expect(wrapper.get('.test-overview').element).toBe(overview)
    await wrapper.get('button[aria-label="Fit flow diagram"]').trigger('click')
    await nextTick()
    await nextTick()
    expect(wrapper.get('.flow-overview .test-overview').element).toBe(overview)
    wrapper.unmount()
  })

  it.each(['omitted', 'skipped'])(
    'allows Harden and signoff review with post-route LEC %s',
    async (selection) => {
      state.steps.value = state.steps.value.flatMap(
        (step: { stepId: string; state: string }) => {
          if (step.stepId === 'Signoff') return []
          if (step.stepId !== 'post_route_lec') return [step]
          return selection === 'skipped' ? [{ ...step, state: 'skipped' }] : []
        },
      )
      const wrapper = render()
      await wrapper.get('button[aria-label="Succeeded — run Harden"]').trigger('click')
      expect(wrapper.get('.step-run-action').text()).toContain('harden')
      expect(wrapper.get('.signoff-milestone').attributes('disabled')).toBeUndefined()
      wrapper.unmount()
    },
  )

  it('shows advisory attention without preventing Harden when mandatory checks pass', async () => {
    const required = ['lvs', 'drc', 'post_route_lec', 'rcx', 'sta', 'power_analysis']
    const advisory = ['antenna_check', 'emir']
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
    expect(wrapper.get('[data-step="antenna_check"]').classes()).toContain('is-advisory')
    expect(wrapper.get('[data-step="emir"]').classes()).toContain('is-advisory')
    expect(wrapper.get('[data-step="sta"]').classes()).not.toContain('is-advisory')
    for (const label of ['Antenna Check', 'EMIR']) {
      const button = wrapper.get(
        `button[aria-label="${label} checklist details: Warning"]`,
      )
      expect(
        button.element.closest('.flow-step-card')?.getAttribute('data-check-state'),
      ).toBe('warning')
    }
    await wrapper.get('button[aria-label="Succeeded — run Harden"]').trigger('click')
    expect(wrapper.get('.step-run-action').text()).toContain('harden')
    wrapper.unmount()
  })

  it('shows Signoff as a delivery milestone when ECC ends at Harden, without adding a runtime step', () => {
    state.steps.value = state.steps.value.filter(
      (step: { stepId: string }) => step.stepId !== 'Signoff',
    )
    const wrapper = render()
    expect(wrapper.find('.signoff-milestone').exists()).toBe(true)
    expect(wrapper.findAll('.flow-step-card')).toHaveLength(11)
    expect(wrapper.get('svg').text()).toContain('harden → signoff-package-review')
  })

  it('shows the current fallback immediately and ignores a late layout for an older topology', async () => {
    let resolveOlder!: (layout: flowLayout.ElkFlowLayoutResult) => void
    const older = new Promise<flowLayout.ElkFlowLayoutResult>((resolve) => {
      resolveOlder = resolve
    })
    const current = flowLayout.createFallbackFlowLayout([
      { id: 'filler' },
      { id: 'harden' },
    ])
    const compute = vi
      .spyOn(flowLayout, 'computeElkFlowLayout')
      .mockReturnValueOnce(older)
      .mockResolvedValueOnce({ ...current, width: current.width + 10 })
    const wrapper = render()
    try {
      expect(wrapper.findAll('.flow-step-card')).toHaveLength(12)
      state.steps.value[0].state = 'running'
      await nextTick()
      expect(compute).toHaveBeenCalledOnce()

      state.steps.value = state.steps.value.filter(({ stepId }: { stepId: string }) =>
        ['filler', 'harden'].includes(stepId),
      )
      await nextTick()
      expect(wrapper.findAll('.flow-step-card')).toHaveLength(2)
      expect(wrapper.get('svg').text()).toContain('filler → harden')
      expect(compute).toHaveBeenCalledTimes(2)
      await nextTick()
      const canvas = wrapper.get<HTMLElement>('.flow-canvas').element
      expect(canvas.style.width).toBe(`${current.width + 10}px`)

      resolveOlder(flowLayout.createFallbackFlowLayout([{ id: 'synthesis' }]))
      await older
      await nextTick()
      expect(canvas.style.width).toBe(`${current.width + 10}px`)
      expect(wrapper.get('svg').text()).toContain('filler → harden')
    } finally {
      wrapper.unmount()
      compute.mockRestore()
    }
  })

  it('fits and centers the existing diagram without replacing any step cards', async ({
    onTestFinished,
  }) => {
    const computeLayout = vi.spyOn(flowLayout, 'computeElkFlowLayout')
    const wrapper = render(false)
    onTestFinished(() => {
      wrapper.unmount()
      computeLayout.mockRestore()
    })
    const step = wrapper.find('.flow-step-card').element
    expect(computeLayout).toHaveBeenCalledOnce()
    await computeLayout.mock.results[0].value
    await nextTick()
    const viewport = wrapper.get('.flow-scroll').element as HTMLElement
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 600 },
    })
    const canvas = wrapper.get('.flow-canvas').element as HTMLElement
    const graphWidth = Number.parseFloat(canvas.style.width)
    const graphHeight = Number.parseFloat(canvas.style.height)
    const expectedZoom = Math.max(
      0.5,
      Math.min(
        1.8,
        Math.floor(Math.min((800 - 48) / graphWidth, (600 - 48) / graphHeight) * 20) / 20,
      ),
    )

    await wrapper.get('button[aria-label="Fit flow diagram"]').trigger('click')
    await nextTick()
    await nextTick()
    await nextTick()

    expect(wrapper.get('output').text()).toBe(`${Math.round(expectedZoom * 100)}%`)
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
  })

  it('fits the first flow layout automatically when the workspace opens', async () => {
    const wrapper = render(false)
    const viewport = wrapper.get('.flow-scroll').element as HTMLElement
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 600 },
    })
    window.dispatchEvent(new Event('resize'))
    const canvas = wrapper.get('.flow-canvas').element as HTMLElement
    await vi.waitFor(() => {
      const graphWidth = Number.parseFloat(canvas.style.width)
      const graphHeight = Number.parseFloat(canvas.style.height)
      const expectedZoom = Math.max(
        0.5,
        Math.min(
          1.8,
          Math.floor(Math.min((800 - 48) / graphWidth, (600 - 48) / graphHeight) * 20) /
            20,
        ),
      )
      expect(wrapper.get('output').text()).toBe(`${Math.round(expectedZoom * 100)}%`)
    })
    wrapper.unmount()
  })

  it('waits for loaded workspace content before the initial fit', async ({
    onTestFinished,
  }) => {
    state.loading.value = true
    const computeLayout = vi.spyOn(flowLayout, 'computeElkFlowLayout')
    const wrapper = render(false)
    onTestFinished(() => {
      wrapper.unmount()
      computeLayout.mockRestore()
    })
    const viewport = wrapper.get('.flow-scroll').element as HTMLElement
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 600 },
    })
    window.dispatchEvent(new Event('resize'))
    expect(computeLayout).toHaveBeenCalledOnce()
    await computeLayout.mock.results[0].value
    await nextTick()
    expect(wrapper.get('output').text()).toBe('75%')

    state.loading.value = false
    await nextTick()
    await nextTick()
    await nextTick()

    const canvas = wrapper.get('.flow-canvas').element as HTMLElement
    const graphWidth = Number.parseFloat(canvas.style.width)
    const graphHeight = Number.parseFloat(canvas.style.height)
    const expectedZoom = Math.max(
      0.5,
      Math.min(
        1.8,
        Math.floor(Math.min((800 - 48) / graphWidth, (600 - 48) / graphHeight) * 20) / 20,
      ),
    )
    expect(wrapper.get('output').text()).toBe(`${Math.round(expectedZoom * 100)}%`)
  })

  it('zooms continuously with the slider and clamps exponential wheel zoom to its bounds', async () => {
    const wrapper = render()
    const slider = wrapper.get('input[aria-label="Flow diagram zoom"]')
    expect(slider.attributes('type')).toBe('range')
    await slider.setValue('1.1')
    expect(wrapper.get('output').text()).toBe('110%')
    expect(wrapper.get('.flow-canvas').attributes('style')).toContain('scale(1.1)')
    await wrapper.get('.flow-scroll').trigger('wheel', { deltaY: -100 })
    const afterWheel = Math.round(1.1 * Math.exp(0.12) * 100)
    expect(wrapper.get('output').text()).toBe(`${afterWheel}%`)
    await wrapper.get('.flow-scroll').trigger('wheel', { shiftKey: true, deltaY: -100 })
    expect(wrapper.get('output').text()).toBe(`${afterWheel}%`)
    await wrapper.get('.flow-scroll').trigger('wheel', { ctrlKey: true, deltaY: -100 })
    const afterCtrlWheel = Math.round((afterWheel / 100) * Math.exp(0.12) * 100)
    expect(wrapper.get('output').text()).toBe(`${afterCtrlWheel}%`)
    await slider.setValue('1.8')
    await wrapper.get('.flow-scroll').trigger('wheel', { deltaY: -100 })
    expect(wrapper.get('output').text()).toBe('180%')
    await slider.setValue('0.5')
    await wrapper.get('.flow-scroll').trigger('wheel', { deltaY: 100 })
    expect(wrapper.get('output').text()).toBe('50%')
    wrapper.unmount()
  })

  it('preserves cards and layout across zoom changes', async () => {
    const layout = vi.spyOn(flowLayout, 'computeElkFlowLayout')
    const wrapper = render()
    try {
      const card = wrapper.get('[data-step="sta"]')
      const slider = wrapper.get('input[aria-label="Flow diagram zoom"]')
      const initialElement = card.element
      expect(card.classes()).toContain('is-zoom-standard')
      for (const [zoom, tier] of [
        ['0.5', 'standard'],
        ['0.85', 'standard'],
        ['0.9', 'detailed'],
      ]) {
        await slider.setValue(zoom)
        expect(card.classes()).toContain(`is-zoom-${tier}`)
        expect(wrapper.get('[data-step="sta"]').element).toBe(initialElement)
      }
      expect(layout).toHaveBeenCalledTimes(1)
    } finally {
      wrapper.unmount()
      layout.mockRestore()
    }
  })

  it('highlights hover lineage and restores selection lineage when the pointer leaves', async () => {
    const wrapper = render()
    const card = (id: string) => wrapper.get(`.flow-step-card[data-step="${id}"]`)
    const edge = (from: string, to: string) =>
      wrapper
        .findAll('.flow-edges > path')
        .find((path) => path.text() === `${from} → ${to}`)
    const sta = card('sta')
    await sta.trigger('mouseenter')
    expect(sta.classes()).toContain('is-lineage-focus')
    expect(card('synthesis').classes()).toContain('is-lineage-upstream')
    expect(card('Signoff').classes()).toContain('is-lineage-downstream')
    expect(card('power_analysis').classes()).toContain('is-lineage-dimmed')
    expect(edge('synthesis', 'filler')?.classes()).toContain('is-lineage-active')
    expect(edge('harden', 'Signoff')?.classes()).toContain('is-lineage-active')
    expect(edge('rcx', 'power_analysis')?.classes()).toContain('is-lineage-dimmed')

    await sta.get('.step-title').trigger('click')
    expect(wrapper.emitted('update:selectedStepId')).toEqual([['sta']])
    expect(wrapper.emitted('select-step')).toEqual([
      [expect.objectContaining({ id: 'sta' })],
    ])
    expect(sta.get('.step-title').attributes('aria-pressed')).toBe('true')
    expect(sta.classes()).toContain('is-selected')
    expect(wrapper.get('.minimap-node[data-minimap-step="sta"]').classes()).toContain(
      'is-selected',
    )
    await sta.trigger('mouseleave')
    await card('drc').trigger('mouseenter')
    expect(card('drc').classes()).toContain('is-lineage-focus')
    expect(sta.classes()).toContain('is-selected')
    await card('drc').trigger('mouseleave')
    expect(sta.classes()).toContain('is-lineage-focus')

    await card('lvs').get('button.step-checklist').trigger('click')
    expect(wrapper.emitted('inspect-step')).toEqual([
      [{ stepId: 'lvs', tab: 'checklist' }],
    ])
    expect(wrapper.emitted('update:selectedStepId')).toEqual([['sta'], ['lvs']])
    await wrapper.get('.flow-canvas').trigger('click')
    expect(wrapper.emitted('update:selectedStepId')).toEqual([['sta'], ['lvs'], [null]])
    expect(wrapper.find('.flow-edges > .is-lineage-dimmed').exists()).toBe(false)

    await wrapper.setProps({ selectedStepId: 'emir' })
    expect(card('emir').classes()).toContain('is-lineage-focus')
    expect(card('emir').classes()).toContain('is-selected')
    wrapper.unmount()
  })

  it('toggles the minimap and uses click and drag to center the viewport', async () => {
    state.loading.value = true
    const wrapper = render()
    const viewport = wrapper.get('.flow-scroll').element
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 300 },
      clientHeight: { configurable: true, value: 200 },
    })
    window.dispatchEvent(new Event('resize'))
    await nextTick()
    await nextTick()
    const toggle = wrapper.get('.minimap-toggle')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('.minimap-map').exists()).toBe(false)
    await toggle.trigger('click')
    const map = wrapper.get('.minimap-map')
    const svg = map.get('svg')
    expect(map.isVisible()).toBe(true)
    expect(svg.findAll('.minimap-node')).toHaveLength(12)
    expect(svg.get('.minimap-node').classes()).toContain('is-status-succeeded')
    expect(wrapper.findAll('[data-step="synthesis"]')).toHaveLength(1)

    const canvas = wrapper.get('.flow-canvas').element
    const graphWidth = Number.parseFloat((canvas as HTMLElement).style.width)
    const graphHeight = Number.parseFloat((canvas as HTMLElement).style.height)
    const mapWidth = 160
    const mapHeight = 64
    const scale = Math.min(mapWidth / graphWidth, mapHeight / graphHeight)
    const left = 10
    const top = 20
    vi.spyOn(svg.element, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(left, top, mapWidth, mapHeight),
    )
    const clientY = top + mapHeight / 2
    const clientX = (fraction: number) =>
      left + mapWidth / 2 + graphWidth * scale * (fraction - 0.5)
    await map.trigger('click', { detail: 1, clientX: clientX(0.75), clientY })
    expect(viewport.scrollLeft).toBeCloseTo(graphWidth * 0.75 * 0.75)
    expect(Number(svg.get('.minimap-viewport').attributes('width'))).toBeCloseTo(400)
    expect(Number(svg.get('.minimap-viewport').attributes('x'))).toBeCloseTo(
      (viewport.scrollLeft - 150) / 0.75,
    )
    await map.trigger('pointerdown', { button: 0, pointerId: 1, isPrimary: true })
    await map.trigger('pointermove', { pointerId: 1, clientX: clientX(0.25), clientY })
    expect(viewport.scrollLeft).toBeCloseTo(graphWidth * 0.25 * 0.75)
    await map.trigger('pointercancel', { pointerId: 1 })
    await map.trigger('pointermove', { pointerId: 1, clientX: clientX(0.75), clientY })
    expect(viewport.scrollLeft).toBeCloseTo(graphWidth * 0.25 * 0.75)
    expect(wrapper.emitted('update:selectedStepId')).toBeUndefined()
    wrapper.unmount()
  })

  it('resolves a legacy place selection to the placement card', async () => {
    state.steps.value = [{ stepId: 'placement', name: 'Placement', order: 0 }]
    const wrapper = render()
    await wrapper.setProps({ selectedStepId: 'place' })
    expect(wrapper.get('[data-step="placement"]').classes()).toContain('is-selected')
    expect(wrapper.get('[data-step="placement"]').classes()).toContain('is-lineage-focus')
    wrapper.unmount()
  })

  it('centers a clicked or route-selected step and follows the selection on resize', async () => {
    state.loading.value = true
    const wrapper = render()
    const viewport = wrapper.get<HTMLElement>('.flow-scroll').element
    let height = 240
    let zoom = 0.75
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 300 },
      clientHeight: { configurable: true, get: () => height },
      offsetHeight: { configurable: true, get: () => height },
    })
    window.dispatchEvent(new Event('resize'))
    await nextTick()

    const canvas = wrapper.get<HTMLElement>('.flow-canvas').element
    const step = (id: string) => wrapper.get<HTMLElement>(`[data-step="${id}"]`)
    function expectCentered(id: string) {
      const node = step(id).element
      const x =
        parseFloat(canvas.style.left) +
        (parseFloat(node.style.left) + FLOW_CARD.width / 2) * zoom
      const y =
        parseFloat(canvas.style.top) +
        (parseFloat(node.style.top) + FLOW_CARD.height / 2) * zoom
      expect(viewport.scrollLeft).toBeCloseTo(Math.max(0, x - viewport.clientWidth / 2))
      expect(viewport.scrollTop).toBeCloseTo(Math.max(0, y - viewport.clientHeight / 2))
    }
    try {
      await step('lvs').get('.step-title').trigger('click')
      expect(step('lvs').classes()).toContain('is-selected')
      await vi.waitFor(() => expectCentered('lvs'))
      await wrapper.setProps({ selectedStepId: 'emir' })
      await vi.waitFor(() => expectCentered('emir'))

      zoom = 1
      await wrapper.get('input[aria-label="Flow diagram zoom"]').setValue('1')
      height = 140
      window.dispatchEvent(new Event('resize'))
      await vi.waitFor(() => expectCentered('emir'))
    } finally {
      wrapper.unmount()
    }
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
    const expectedZoom = Math.round(0.75 * Math.exp(0.12) * 100) / 100
    expect(viewport.scrollLeft).toBeCloseTo((125 / 0.75) * expectedZoom - 25)
    expect(viewport.scrollTop).toBeCloseTo((250 / 0.75) * expectedZoom - 50)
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
    await wrapper.get('.flow-step-card').trigger('click')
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
    expect(wrapper.emitted('update:selectedStepId')).toEqual([['synthesis']])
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
      [wrapper.get('[data-step="lvs"] button.step-checklist'), 'mouse', 0],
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
    await wrapper.get('[data-step="lvs"] button.step-checklist').trigger('click')
    expect(wrapper.emitted('inspect-step')).toEqual([
      [{ stepId: 'lvs', tab: 'checklist' }],
    ])
    expect(wrapper.emitted('update:selectedStepId')).toEqual([['lvs']])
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
})
