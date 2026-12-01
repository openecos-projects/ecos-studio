// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import PrimeVue from 'primevue/config'
import Splitter from 'primevue/splitter'
import SplitterPanel from 'primevue/splitterpanel'
import ToastService from 'primevue/toastservice'
import { describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import WorkspaceFlowDashboard from '@/components/workspace-dashboard/WorkspaceFlowDashboard.vue'
import StepInspectorDock from '@/components/workspace-dashboard/StepInspectorDock.vue'
import { useAgentShellStore } from '@/stores/agentShellStore'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import HomeView from './HomeView.vue'

const path = '/workspace/home'
const inspectorSizesKey = 'ecos-studio.workspace.inspector-sizes'

async function renderHome() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/workspace/home', component: HomeView }],
  })
  const pinia = createPinia()
  const session = useBackendWorkspaceSession(pinia)
  session.projection = {
    status: 'ready',
    data: {
      identity: { workspaceName: 'Demo' },
      configuration: { status: 'unavailable', issues: [] },
      checklist: {
        status: 'ready',
        data: {
          findings: [
            {
              id: 'place.blocking',
              step: 'place',
              category: 'placement',
              state: 'fail',
              blocked: true,
              title: 'Placement output',
              summary: 'Required placement output is missing.',
            },
            {
              id: 'place.advisory',
              step: 'place',
              category: 'utilization',
              state: 'attention',
              blocked: false,
              title: 'Utilization',
              summary: 'Review placement utilization.',
            },
          ],
        },
        issues: [],
      },
      qor: { status: 'unavailable', issues: [] },
      keyMetrics: { status: 'unavailable', issues: [] },
      baselineComparison: { status: 'unavailable', issues: [] },
      flow: {
        status: 'ready',
        issues: [],
        data: {
          steps: ['place', 'sta', 'route'].map((stepId, order) => ({
            stepId,
            name: stepId,
            order,
            state: stepId === 'place' ? 'failed' : 'not-started',
            ...(stepId === 'place'
              ? { failureMessage: 'Placement failed during legalization.' }
              : {}),
          })),
        },
      },
    },
  }

  await router.push(`${path}?workspaceId=demo#flow`)
  const run = vi.fn()
  const runFrom = vi.fn()
  const cancel = vi.fn()
  const wrapper = mount(HomeView, {
    attachTo: document.body,
    global: {
      plugins: [router, pinia, PrimeVue, ToastService],
      stubs: {
        WorkspaceWorkbench: { template: '<div><slot name="left" /></div>' },
        FlowRunControl: {
          props: ['step', 'status'],
          setup: () => ({ run, runFrom, cancel }),
          template:
            '<slot :run="run" :run-from="runFrom" :cancel="cancel" :disabled="false"><button type="button" aria-label="Run flow" @click="run">Run</button></slot>',
        },
        FlowInsightsPanel: true,
        StatusPieChart: {
          props: ['label', 'slices', 'centerPrimary', 'centerSecondary'],
          template:
            '<div class="status-pie" role="img" :aria-label="label">{{ centerPrimary }} {{ centerSecondary }}</div>',
        },
        HomeQorComparisonDialog: {
          props: ['visible'],
          template: '<p v-if="visible">QoR comparison</p>',
        },
        MacroPlacementOpenDialog: true,
      },
    },
  })
  return { wrapper, router, pinia, run, runFrom, cancel }
}

async function pressKey(target: EventTarget, key: string) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  await flushPromises()
  return event.defaultPrevented
}

describe('Home flow selection', () => {
  it('opens the inspector from the route and clears only the step query when closed', async () => {
    const { wrapper, router, pinia, run, runFrom, cancel } = await renderHome()
    const dashboard = wrapper.getComponent(WorkspaceFlowDashboard)
    expect(wrapper.findComponent(StepInspectorDock).exists()).toBe(false)
    expect(wrapper.get('.home-flow-splitter').classes()).toContain(
      'is-inspector-collapsed',
    )

    await router.push(`${path}?workspaceId=demo&step=place#flow`)
    await flushPromises()
    expect(dashboard.props('selectedStepId')).toBe('place')
    expect(wrapper.getComponent(StepInspectorDock).props('step').id).toBe('place')
    expect(wrapper.get('.home-flow-splitter').attributes('data-p')).toContain('vertical')
    expect(wrapper.get('.home-flow-splitter').classes()).not.toContain(
      'is-inspector-collapsed',
    )

    await wrapper.get('[data-step="place"] .step-checklist').trigger('click')
    await flushPromises()
    expect(wrapper.getComponent(StepInspectorDock).props('activeTab')).toBe('checklist')
    expect(dashboard.props('selectedStepId')).toBe('place')

    const agentShell = useAgentShellStore(pinia)
    const askAgentButton = wrapper
      .getComponent(StepInspectorDock)
      .findAll('button')
      .find((button) => button.text() === 'Ask Agent')
    if (!askAgentButton) throw new Error('Ask Agent button missing')
    await askAgentButton.trigger('click')
    expect(agentShell.workspaceAgentOpen).toBe(true)
    expect(agentShell.pendingWorkspacePrompt).toMatchObject({
      prompt: [
        'Can you help me investigate this workspace flow step?',
        '',
        'Step: Place (place)',
        'State: failed',
        'Failure: Placement failed during legalization.',
        'Checklist items needing attention:',
        '- [fail] Placement output: Required placement output is missing.',
        '- [attention] Utilization: Review placement utilization.',
      ].join('\n'),
      stepId: 'place',
      autoSend: false,
    })

    const inspector = wrapper.getComponent(StepInspectorDock)
    inspector.vm.$emit('run-step', inspector.props('step'))
    inspector.vm.$emit('run-from-step', inspector.props('step'))
    inspector.vm.$emit('cancel-run')
    expect(run).toHaveBeenCalledOnce()
    expect(runFrom).toHaveBeenCalledOnce()
    expect(cancel).toHaveBeenCalledOnce()

    await wrapper.get('[data-step="sta"] .step-title').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(
      `${path}?workspaceId=demo&step=sta#flow`,
    )
    expect(wrapper.getComponent(StepInspectorDock).props('step').id).toBe('sta')
    expect(wrapper.getComponent(StepInspectorDock).props('activeTab')).toBe('checklist')

    wrapper.getComponent(StepInspectorDock).vm.$emit('close')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(`${path}?workspaceId=demo#flow`)
    expect(dashboard.props('selectedStepId')).toBeNull()
    expect(wrapper.findComponent(StepInspectorDock).exists()).toBe(false)
    expect(wrapper.get('.home-flow-splitter').classes()).toContain(
      'is-inspector-collapsed',
    )

    await router.push(`${path}?workspaceId=demo&step=route#flow`)
    expect(dashboard.props('selectedStepId')).toBe('route')
    wrapper.unmount()
  })

  it('navigates steps, switches tabs, closes the inspector, and fits from the keyboard', async () => {
    const { wrapper, router } = await renderHome()
    const viewport = wrapper.get<HTMLElement>('.flow-scroll').element
    Object.defineProperties(viewport, {
      clientWidth: { configurable: true, value: 600 },
      clientHeight: { configurable: true, value: 300 },
    })
    try {
      expect(await pressKey(viewport, 'ArrowRight')).toBe(true)
      expect(router.currentRoute.value.query.step).toBe('place')
      const inspector = () => wrapper.getComponent(StepInspectorDock)
      for (const [index, tab] of [
        'overview',
        'checklist',
        'config',
        'reports',
        'log',
      ].entries()) {
        expect(await pressKey(viewport, String(index + 1))).toBe(true)
        expect(inspector().props('activeTab')).toBe(tab)
        expect(
          inspector()
            .get(`[role="tab"][aria-keyshortcuts="${index + 1}"]`)
            .attributes('aria-selected'),
        ).toBe('true')
      }
      await pressKey(viewport, 'ArrowRight')
      expect(router.currentRoute.value.query.step).toBe('sta')
      expect(inspector().props('activeTab')).toBe('log')
      await pressKey(viewport, 'ArrowLeft')
      expect(router.currentRoute.value.query.step).toBe('place')
      expect(inspector().props('activeTab')).toBe('log')

      const slider = wrapper.get<HTMLInputElement>('input[type="range"]')
      await slider.setValue('1.5')
      slider.element.focus()
      for (const key of ['ArrowRight', 'Escape', '1', 'f', '0']) {
        expect(await pressKey(slider.element, key)).toBe(false)
      }
      expect(router.currentRoute.value.query.step).toBe('place')
      expect(inspector().props('activeTab')).toBe('log')
      expect(wrapper.get('output').text()).toBe('150%')

      viewport.focus()
      for (const key of ['f', '0']) {
        await slider.setValue('1.5')
        expect(await pressKey(viewport, key)).toBe(true)
        expect(wrapper.get('output').text()).not.toBe('150%')
      }
      expect(await pressKey(viewport, 'Escape')).toBe(true)
      expect(router.currentRoute.value.fullPath).toBe(`${path}?workspaceId=demo#flow`)
      expect(wrapper.findComponent(StepInspectorDock).exists()).toBe(false)
      expect(await pressKey(viewport, '2')).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('shows the original QoR and signoff cards over the flow canvas', async () => {
    const { wrapper, run } = await renderHome()
    try {
      const header = wrapper.get('.flow-header')
      const viewport = wrapper.get('.flow-viewport')
      const overview = viewport.get('.flow-overview')
      const qor = overview.get('.qor-card')
      const checklist = overview.get('.signoff-overview-card')
      expect(header.element.nextElementSibling).toBe(viewport.element)
      expect(header.get('h2').text()).toContain('Flow')
      expect(header.find('input[aria-label="Flow diagram zoom"]').exists()).toBe(true)
      expect(header.find('button[aria-label="Fit flow diagram"]').exists()).toBe(true)
      expect(header.find('button[aria-label="Run flow"]').exists()).toBe(true)
      expect(overview.element.parentElement).toBe(viewport.element)
      expect(qor.get('h2').text()).toBe('Quality of Results')
      expect(qor.get('.qor-score-hero').text()).toContain('QoR v3 score')
      expect(qor.get('.status-detail-link').text()).toContain('QoR details')
      expect(checklist.get('h2').text()).toBe('Signoff Checklist')
      expect(checklist.get('.status-pie').attributes('aria-label')).toBe(
        'Checklist status distribution',
      )
      expect(checklist.get('.status-count-list').text()).toContain('Blocked1/2')
      expect(checklist.get('.status-count-list').text()).toContain('Warning1/2')
      expect(checklist.get('.status-detail-link').text()).toContain('Sign-off details')
      await qor.get('.status-detail-link').trigger('click')
      expect(wrapper.text()).toContain('QoR comparison')
      await checklist.get('.status-detail-link').trigger('click')
      await flushPromises()
      const dialog = document.body.querySelector('[role="dialog"]')
      expect(dialog?.textContent).toContain('Checklist Details')
      const first = dialog?.querySelector('button')
      expect(first).toBeTruthy()
      expect(await pressKey(first!, 'ArrowRight')).toBe(false)
      expect(wrapper.findComponent(StepInspectorDock).exists()).toBe(false)
      await header.get('button[aria-label="Run flow"]').trigger('click')
      expect(run).toHaveBeenCalledOnce()
    } finally {
      wrapper.unmount()
    }
  })

  it('defaults to 58/42 and restores a saved panel ratio within the supported bounds', async () => {
    window.localStorage.removeItem(inspectorSizesKey)
    const first = await renderHome()
    try {
      const panels = first.wrapper.findAllComponents(SplitterPanel)
      expect(panels.map((panel) => panel.props('size'))).toEqual([58, 42])
      expect(panels.map((panel) => panel.props('minSize'))).toEqual([25, 25])
      first.wrapper.getComponent(Splitter).vm.$emit('resizeend', { sizes: [80, 20] })
      expect(window.localStorage.getItem(inspectorSizesKey)).toBe('[75,25]')
    } finally {
      first.wrapper.unmount()
    }
    const second = await renderHome()
    try {
      expect(
        second.wrapper
          .findAllComponents(SplitterPanel)
          .map((panel) => panel.props('size')),
      ).toEqual([75, 25])
    } finally {
      second.wrapper.unmount()
      window.localStorage.removeItem(inspectorSizesKey)
    }
  })
})
