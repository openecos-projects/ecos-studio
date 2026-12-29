// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useI18n } from '@/i18n'
import { createPinia } from 'pinia'
import { reactive, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import FrontendExperimentalBanner from '@/components/frontend/FrontendExperimentalBanner.vue'
import FrontendWorkspaceView from './FrontendWorkspaceView.vue'
import FrontendReviewSetup from '@/components/frontend/FrontendReviewSetup.vue'
const runStep = vi.hoisted(() => vi.fn())
const toast = vi.hoisted(() => vi.fn())
vi.mock('@/api/flow', () => ({ runStepApi: runStep }))

const loadResourceIndex = vi.hoisted(() => vi.fn())
const readReview = vi.hoisted(() => vi.fn())
const loadDetail = vi.hoisted(() => vi.fn())
const frontendConfig = reactive({ designKind: 'cpu', simProgramNames: [] })
const flowSteps = [
  { name: 'prepare', tool: 'frontend', state: 'Success', runtime: '1.2 s' },
  { name: 'lint', tool: 'verilator', state: 'Unstart', runtime: '' },
  { name: 'sim', tool: 'verilator', state: 'Unstart', runtime: '' },
]
const query = { workspace: 'demo' }

vi.mock('@/api/workspaceResources', () => ({
  getWorkspaceResourceIndexApi: loadResourceIndex,
  resolveWorkspaceStepInfoApi: readReview,
}))
vi.mock('@/api/frontendDetail', () => ({
  loadFrontendStepDetailApi: loadDetail,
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
    showToast: toast,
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
  runStep.mockReset()
  toast.mockReset()
  loadDetail.mockReset().mockResolvedValue(null)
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
      plugins: [router, createPinia()],
      stubs: {
        FrontendSourceEditor: true,
        MonacoLogViewer: true,
        FrontendReviewSetup: true,
      },
    },
  })
  await flushPromises()
  return { wrapper, router }
}

describe('FrontendWorkspaceView compact workbench', () => {
  it('requests reuse by default and forces only an explicit ReRun', async () => {
    const { wrapper } = await mountWorkbench('/workspace/prepare')
    runStep.mockResolvedValueOnce({
      data: { state: 'Success', reused: true },
      message: [],
    })
    await wrapper.get('.header-actions .run-btn').trigger('click')
    await flushPromises()
    expect(runStep.mock.calls[0][0].data).toMatchObject({ step: 'prepare', rerun: false })
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ summary: 'Reused saved result' }),
    )
    runStep.mockResolvedValueOnce({ data: { state: 'Success' }, message: [] })
    await wrapper.get('.rerun-step').trigger('click')
    await flushPromises()
    expect(runStep.mock.calls[1][0].data).toMatchObject({ step: 'prepare', rerun: true })
    expect(toast).toHaveBeenLastCalledWith(
      expect.objectContaining({ summary: 'Step Completed' }),
    )
  })

  it('labels a previous success as historical when the current attempt failed', async () => {
    loadDetail.mockResolvedValue({
      step: 'prepare',
      state: 'Incomplete',
      info: { previous_success_at: '2026-01-01T00:00:00Z' },
      summary: {},
      logs: [],
      reports: [],
      artifacts: [],
    })
    const { wrapper } = await mountWorkbench('/workspace/prepare')
    expect(wrapper.get('.step-stale-banner').text()).toContain('Last successful run')
    expect(wrapper.get('.step-compact-meta').text()).toContain('Incomplete')
  })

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

describe('simulation results', () => {
  function savedSim(mode: string, names: string[]) {
    loadDetail.mockResolvedValue({
      step: 'sim',
      tool: 'verilator',
      state: 'Success',
      logs: [],
      reports: [],
      artifacts: [],
      summary: {
        suite_id: 'cpu_tests',
        cpu_test_mode: mode,
        available_cpu_tests: ['add', 'sub', 'mul'],
        default_cpu_tests: ['add'],
      },
      cases: names.map((name) => ({ name, ok: name !== 'sub.soc' })),
    })
  }

  it('opens an all-case run without a stale warning and preserves manual selection on refresh', async () => {
    savedSim('all', ['add.soc', 'sub.soc', 'mul.soc'])
    const { wrapper } = await mountWorkbench('/workspace/sim')
    const mode = wrapper.get<HTMLSelectElement>('.sim-select-field.compact select')
    expect(mode.element.value).toBe('all')
    expect(wrapper.text()).toContain('Matches current selection')
    await mode.setValue('selected')
    await wrapper.get('.refresh-btn').trigger('click')
    await flushPromises()
    expect(mode.element.value).toBe('selected')
    expect(wrapper.text()).toContain('Results out of date')
  })

  it('restores selected catalog names and keeps result filters separate from the next run', async () => {
    savedSim('selected', ['mul.soc', 'sub.soc'])
    const { wrapper } = await mountWorkbench('/workspace/sim')
    expect(wrapper.text()).toContain('CPU Tests · mul, sub')
    const rows = () =>
      wrapper.findAll('.cases-table tbody tr').map((row) => row.get('strong').text())
    await wrapper.get('[aria-label="Failures first"]').trigger('click')
    expect(rows()).toEqual(['sub.soc', 'mul.soc'])
    await wrapper.get('[aria-label="Filter results"]').setValue('passed')
    expect(rows()).toEqual(['mul.soc'])
    await wrapper.get('[aria-label="Search results"]').setValue('SUB')
    expect(wrapper.text()).toContain('No matching cases')
    await wrapper.get('[aria-label="Filter results"]').setValue('all')
    expect(rows()).toEqual(['sub.soc'])
    expect(wrapper.text()).toContain('Matches current selection')
  })

  it('keeps the mismatch visible when a saved case is missing from the catalog', async () => {
    savedSim('selected', ['removed.soc'])
    const { wrapper } = await mountWorkbench('/workspace/sim')
    expect(wrapper.get('.sim-run-context').text()).toContain('CPU Tests · add')
    expect(wrapper.text()).toContain('Results out of date')
  })
})

describe('RTL Review coverage', () => {
  it.each([
    { freshness: 'fresh', stale: false, label: 'Checks' },
    { freshness: 'unknown', stale: false, label: 'Recorded checks' },
    { freshness: 'stale', stale: true, label: '' },
  ])(
    'distinguishes $freshness reports from the execution status',
    async ({ freshness, stale, label }) => {
      const review = { name: 'review', tool: 'fe', state: 'Success', runtime: '1 s' }
      loadResourceIndex.mockResolvedValue({
        status: 'available',
        flow: { steps: [review] },
      })
      loadDetail.mockResolvedValue({
        ...review,
        step: 'review',
        summary: { report: { issues: [] } },
        logs: [],
        reports: [],
        artifacts: [],
      })
      const scope = {
        checks: {
          yosys_precheck: { status: 'success' },
          clockcross: { status: 'completed' },
        },
        outcomes: { yosys_precheck: 'passed', clockcross: 'passed' },
      }
      readReview.mockResolvedValue({
        response: 'available',
        info: { scope, freshness, stale },
      })
      const { wrapper } = await mountWorkbench('/workspace/review')
      if (stale) expect(wrapper.find('.review-count').exists()).toBe(false)
      else {
        expect(wrapper.get('.review-count span').text()).toBe(label)
        expect(wrapper.get('.review-count strong').text()).toBe('2/7 passed')
      }
      if (freshness === 'unknown')
        expect(wrapper.text()).toContain('Run freshness unknown')
    },
  )
})

it('leaves the single-check route before starting a full Review so resource confirmations survive', async () => {
  const review = { name: 'review', tool: 'fe', state: 'Unstart', runtime: '' }
  loadResourceIndex.mockResolvedValue({ status: 'available', flow: { steps: [review] } })
  loadDetail.mockResolvedValue({
    ...review,
    step: 'review',
    summary: {},
    logs: [],
    reports: [],
    artifacts: [],
  })
  const { wrapper, router } = await mountWorkbench('/workspace/review')
  await router.replace({
    path: '/workspace/review',
    query: { ...query, feSection: 'timing' },
  })
  await flushPromises()
  expect(wrapper.get('.run-btn').text()).toBe('Run Timing')
  expect(wrapper.find('.rerun-step').exists()).toBe(false)
  const { setLocale } = useI18n()
  try {
    setLocale('zh-CN')
    await flushPromises()
    expect(wrapper.get('.run-btn').text()).toBe('运行 时序')
    expect(router.currentRoute.value.query.feSection).toBe('timing')
  } finally {
    setLocale('en')
    await flushPromises()
  }
  expect(wrapper.get('.run-btn').text()).toBe('Run Timing')
  let routeAtRun
  runStep.mockImplementationOnce(async () => {
    routeAtRun = router.currentRoute.value.query
    return { data: { state: 'Success' }, message: [] }
  })
  await wrapper.get('.all-checks').trigger('click')
  const setup = wrapper.getComponent(FrontendReviewSetup)
  expect(setup.props('initialFocus')).toBe('all')
  setup.vm.$emit('saved', true)
  await flushPromises()
  expect(runStep).toHaveBeenCalledOnce()
  expect(runStep.mock.calls[0][0].data).toMatchObject({ step: 'review', rerun: false })
  expect(routeAtRun).toEqual(query)
})

it('keeps full Review accessible when the runtime lacks single checks', async () => {
  const review = { name: 'review', tool: 'fe', state: 'Unstart', runtime: '' }
  loadResourceIndex.mockResolvedValue({ status: 'available', flow: { steps: [review] } })
  loadDetail.mockResolvedValue({
    ...review,
    step: 'review',
    summary: {},
    logs: [],
    reports: [],
    artifacts: [],
  })
  readReview.mockResolvedValue({
    response: 'available',
    info: { root: '/work/demo', supported: false, history: [] },
  })
  const { wrapper, router } = await mountWorkbench('/workspace/review')
  await router.replace({
    path: '/workspace/review',
    query: { ...query, feSection: 'timing' },
  })
  await flushPromises()
  expect(wrapper.get('.run-btn').attributes('disabled')).toBeDefined()
  expect(wrapper.text()).toContain('Update ECC-FE')
  await router.replace({ path: '/workspace/review', query })
  await flushPromises()
  expect(wrapper.get('.run-btn').attributes('disabled')).toBeUndefined()
})
