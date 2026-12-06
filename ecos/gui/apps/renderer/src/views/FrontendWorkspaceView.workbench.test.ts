// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import FrontendExperimentalBanner from '@/components/frontend/FrontendExperimentalBanner.vue'
import FrontendWorkspaceView from './FrontendWorkspaceView.vue'

const loadResourceIndex = vi.hoisted(() => vi.fn())
const frontendConfig = reactive({ designKind: 'cpu', simProgramNames: [] })
const flowSteps = [
  { name: 'prepare', tool: 'frontend', state: 'Success', runtime: '1.2 s' },
  { name: 'lint', tool: 'verilator', state: 'Unstart', runtime: '' },
  { name: 'sim', tool: 'verilator', state: 'Unstart', runtime: '' },
]
const query = { workspace: 'demo' }

vi.mock('@/api/workspaceResources', () => ({
  getWorkspaceResourceIndexApi: loadResourceIndex,
  resolveWorkspaceStepInfoApi: vi.fn(),
}))
vi.mock('@/api/frontendDetail', () => ({
  loadFrontendStepDetailApi: vi.fn(async () => null),
}))
vi.mock('@/composables/useFlowRunner', () => ({
  isFlowExecutionActiveForWorkspace: () => false,
}))
vi.mock('@/composables/useParameters', () => ({
  useParameters: () => ({
    config: { frontend: frontendConfig },
    isLoaded: ref(true),
    isLoading: ref(false),
  }),
}))
vi.mock('@/composables/useSubflow', () => ({
  useSubflow: () => ({ isLoading: ref(false), subflowSteps: ref([]) }),
}))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    currentProject: ref({ designTool: 'frontend', name: 'Demo RTL', path: '/work/demo' }),
    invalidateWorkspaceResources: vi.fn(),
    resourceVersions: ref({ all: 0, flow: 0, logs: 0, step: 0 }),
    runtimeEvents: ref([]),
    showToast: vi.fn(),
    workspaceSession: ref({
      sessionId: 'demo-session',
      state: 'active',
      workspaceId: 'demo',
    }),
  }),
}))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({ runtime: { events: { onEvent: () => () => {} } } }),
}))

enableAutoUnmount(afterEach)

beforeEach(() => {
  frontendConfig.designKind = 'cpu'
  loadResourceIndex.mockResolvedValue({ status: 'available', flow: { steps: flowSteps } })
})

async function mountWorkbench(path = '/workspace/home') {
  const placeholder = { template: '<div />' }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/workspace/:step', component: placeholder },
      { path: '/projects', component: placeholder },
    ],
  })
  await router.push({ path, query })
  const wrapper = mount(FrontendWorkspaceView, {
    attachTo: document.body,
    global: {
      plugins: [router],
      stubs: { FrontendSourceEditor: true, MonacoLogViewer: true },
    },
  })
  await flushPromises()
  return { wrapper, router }
}

describe('FrontendWorkspaceView compact workbench', () => {
  it('places the Experimental pill beside the title and starts the step panel with metadata', async () => {
    const { wrapper } = await mountWorkbench('/workspace/prepare')
    const title = wrapper.get('.frontend-header-title')
    expect(title.get('h1').text()).toBe('Prepare')
    expect(title.get('.frontend-context-pill').text()).toBe('frontend')
    const pill = title.get('.frontend-experimental-pill')
    expect(pill.text()).toBe('Experimental')
    expect(pill.attributes('title')).toBe(
      'Chip frontend design is under rapid iteration and may be unstable.',
    )
    expect(wrapper.findComponent(FrontendExperimentalBanner).exists()).toBe(false)
    expect(wrapper.find('.detail-panel .panel-header').exists()).toBe(false)
    expect(
      wrapper.get('.detail-panel .detail-content').element.firstElementChild?.classList,
    ).toContain('step-compact-meta')
  })

  it('shows progress and opens the selected pipeline step with the current workspace query', async () => {
    const { wrapper, router } = await mountWorkbench()
    const summary = wrapper.get('.home-summary-grid')
    expect(summary.text()).toContain('1/3')
    expect(summary.text()).toContain('Ready')
    const steps = wrapper.get('[aria-label="Frontend flow pipeline"]').findAll('button')
    expect(steps).toHaveLength(3)
    expect(steps[0]?.text()).toContain('1.2 s')
    expect(steps[0]?.get('[role="img"]').attributes('aria-label')).toBe('Success')
    expect(steps[1]?.text()).toContain('verilator')
    await steps[0]?.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value).toMatchObject({ path: '/workspace/prepare', query })
  })

  it.each([
    ['Continue: Lint', '/workspace/lint'],
    ['Lint', '/workspace/lint'],
    ['Sources', '/workspace/src'],
    ['Waveforms', '/workspace/wave'],
    ['Open RTL Sources', '/workspace/src'],
    ['Open Waveforms', '/workspace/wave'],
    ['Project Hub', '/projects'],
  ])('navigates from the %s overview action', async (label, path) => {
    const { wrapper, router } = await mountWorkbench()
    const actions = wrapper.findAll(
      '.header-actions button, .home-summary-grid button, .home-inspection-actions button',
    )
    const action = actions.find((button) => button.text() === label)
    expect(action).toBeDefined()
    await action?.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value).toMatchObject({
      path,
      query: path === '/projects' ? {} : query,
    })
  })

  it('keeps RTL inspection available and omits waveform actions for generic RTL', async () => {
    frontendConfig.designKind = 'generic_rtl'
    const { wrapper } = await mountWorkbench()
    expect(wrapper.get('.home-inspection-metrics').text()).toContain('General RTL')
    expect(wrapper.get('.header-actions').text()).toContain('Sources')
    expect(wrapper.get('.header-actions').text()).not.toContain('Waveforms')
    expect(wrapper.get('.home-inspection-actions').text()).not.toContain('Waveforms')
  })

  it('focuses the pipeline for review after all steps have completed', async () => {
    loadResourceIndex.mockResolvedValue({
      status: 'available',
      flow: { steps: flowSteps.map((step) => ({ ...step, state: 'Success' })) },
    })
    const { wrapper, router } = await mountWorkbench()
    const review = wrapper.get('.header-actions .run-btn')
    expect(review.text()).toBe('Review Flow')
    await review.trigger('click')
    expect(document.activeElement).toBe(
      wrapper.get('[aria-label="Frontend flow pipeline"]').element,
    )
    expect(router.currentRoute.value.path).toBe('/workspace/home')
  })

  it('keeps the editor and waveform panes free of banners in the split view', async () => {
    const { wrapper } = await mountWorkbench('/workspace/wave')
    await wrapper.get('.wave-workspace-clean button[aria-pressed]').trigger('click')
    const split = wrapper.get('.frontend-inspection--split')
    expect(split.get('.src-workspace-clean > .source-layout').isVisible()).toBe(true)
    expect(split.get('.wave-workspace-clean > .wave-workspace-layout').isVisible()).toBe(
      true,
    )
    expect(split.findComponent(FrontendExperimentalBanner).exists()).toBe(false)
  })
})
