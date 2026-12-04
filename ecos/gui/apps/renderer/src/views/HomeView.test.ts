// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, expect, it, vi } from 'vitest'
import type {
  DesignRuntimeEvent,
  FlowStepSummary,
  WorkspaceOverviewCore,
} from '@ecos-studio/shared'
import { resetSharedFlowLogWorkspaceState } from '@/composables/useBackendFlowLogs'
import BackendLiveLogDock from '@/components/workbench/BackendLiveLogDock.vue'
import HomeView from './HomeView.vue'
import { studioMetaApi } from '@/api/studioMeta'
import { createEmptyStudioMeta } from '@ecos-studio/shared'

const workspacePath = '/projects/demo/ws_0001'
const workspaceHandle = 'handle-demo'
const events = ref<DesignRuntimeEvent[]>([])
const resolution = ref<{ projectRoot: string } | null>(null)
const overview = ref<Partial<WorkspaceOverviewCore>>()
const projectedSteps = ref<FlowStepSummary[]>([])
const sta = ref<{ worstSetup: { wns: number }; corners: [] } | null>(null)
vi.mock('@/utils/projectManifestRegistration', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/projectManifestRegistration')>()),
  resolveProjectRouteContextForWorkspace: async () => resolution.value,
}))
vi.mock('@/api/studioMeta', () => ({ studioMetaApi: { read: vi.fn(), update: vi.fn() } }))

vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    backendRuntimeEvents: events,
    currentProject: ref({ path: workspacePath }),
    showToast: vi.fn(),
    workspaceSession: ref({ sessionId: 'session-demo', workspaceId: workspaceHandle }),
  }),
}))
vi.mock('@/stores/backendWorkspaceSession', () => ({
  useBackendWorkspaceSession: () => ({
    workspaceContextId: 'demo',
    projection: {
      get data() {
        return overview.value
      },
    },
  }),
}))
vi.mock('@/stores/backgroundOperationStore', () => ({
  useBackgroundOperationStore: () => ({ operations: [] }),
}))
vi.mock('@/composables/useFlowRunner', () => ({
  isFlowExecutionActiveForWorkspace: () => true,
  useFlowRunner: () => ({ isRunning: ref(false), runFlow: vi.fn(), runAllFlow: vi.fn() }),
}))
vi.mock('@/api/workspaceResources', () => ({
  readWorkspaceParametersResourceApi: async () => null,
  getWorkspaceResourceIndexApi: async () => ({ flow: { steps: [] } }),
}))
vi.mock('@/composables/useBackendFlowStages', () => ({
  useBackendFlowStages: () => ({ isLoading: ref(false), projectedSteps }),
}))
vi.mock('@/composables/useFlowInsights', () => ({
  useFlowInsights: () => ({
    stepResources: ref(null),
    dbTrends: ref(null),
    instanceComposition: ref(null),
    drc: ref(null),
    drcRelated: ref(null),
    sta,
    timingArtifacts: ref([]),
    staCriticalPaths: ref(null),
    timingIssuesArtifact: ref(null),
    loading: ref(false),
  }),
}))
vi.mock('@/composables/usePowerSummary', () => {
  const model = () => ({ summary: ref(null), loading: ref(false), error: ref(null) })
  return { usePowerSummary: model }
})
vi.mock('@/composables/useStepDetails', () => {
  const model = () => ({ summary: ref(null), loading: ref(false), error: ref(null) })
  return { useLvsSummary: model, useAntennaSummary: model }
})
vi.mock('@/composables/useBackendWorkspaceQor', () => ({
  useBackendWorkspaceQor: () => ({ state: ref({ comparison: null }) }),
}))
vi.mock('@/composables/useChecklistEvidence', () => ({
  checklistEvidenceLabel: vi.fn(),
  useChecklistEvidence: () => ({
    expandedFindingId: ref(null),
    evidenceState: vi.fn(),
    toggleFinding: vi.fn(),
  }),
}))

beforeEach(() => {
  resetSharedFlowLogWorkspaceState()
  events.value = []
  resolution.value = null
  overview.value = undefined
  projectedSteps.value = []
  sta.value = null
  vi.mocked(studioMetaApi.read).mockReset()
  vi.mocked(studioMetaApi.update).mockReset()
})

async function render(query = '?keep=1') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/workspace', component: HomeView },
      { path: '/workspace/projects', component: { template: '<div />' } },
    ],
  })
  await router.push('/workspace' + query)
  const wrapper = mount(HomeView, {
    global: {
      plugins: [router, createPinia()],
      stubs: {
        WorkspaceWorkbench: { template: '<div><slot name="left" /></div>' },
        WorkspaceFlowDashboard: {
          emits: ['toggle-log'],
          template:
            '<div><slot name="overview" /><button @click="$emit(\'toggle-log\')">Live Log</button></div>',
        },
        Dialog: {
          props: ['visible', 'header'],
          template:
            '<section v-if="visible" role="dialog" :aria-label="header"><h2>{{ header }}</h2><slot /></section>',
        },
        FlowLogCodeViewer: { props: ['content'], template: '<pre>{{ content }}</pre>' },
      },
    },
  })
  await flushPromises()
  return { wrapper, router }
}

it.each(['Setup WNS', 'Hold WNS'])('opens inline Timing from %s', async (label) => {
  const { wrapper, router } = await render()
  try {
    expect(wrapper.find('[role="dialog"][aria-label="Timing"]').exists()).toBe(false)
    await wrapper
      .findAll('.flow-kpi')
      .find((item) => item.text().startsWith(label))!
      .trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({
      keep: '1',
      tab: 'analysis',
      analysisTab: 'timing',
    })
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(
      wrapper.findAll('h3').some((item) => item.text() === 'STA Timing Analysis'),
    ).toBe(true)
  } finally {
    wrapper.unmount()
  }
})

it('canonicalizes a legacy insight without losing workspace or step context', async () => {
  const { wrapper, router } = await render('?keep=1&insight=lvs&step=drc')
  try {
    expect(router.currentRoute.value.query).toEqual({
      keep: '1',
      tab: 'analysis',
      analysisTab: 'drc',
      step: 'drc',
    })
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  } finally {
    wrapper.unmount()
  }
})

function emitStepEvent(
  kind: string,
  step: string,
  details: Record<string, unknown> = {},
) {
  const sequence = events.value.length + 1
  events.value.push({
    type: 'runtime.protocol',
    designTool: 'backend',
    workspaceHandle,
    workspaceDirectory: workspacePath,
    event: {
      eventId: `event-${sequence}`,
      type: 'execution.progress',
      kind: 'flow',
      operationId: 'operation-demo',
      origin: 'gui',
      workspaceId: 'ws_0001',
      sequence,
      timestamp: sequence,
      payload: { sourceType: kind, step, tool: 'ecc', ...details },
    },
  })
}

it('opens the live dock mid-run, appends one cursorless chunk and preserves loaded step content', async () => {
  const { wrapper } = await render()
  try {
    emitStepEvent('step.completed', 'Synthesis', { finalLog: 'synthesis finished\n' })
    emitStepEvent('step.log', 'place', { chunk: 'placement started\n' })
    await flushPromises()
    expect(wrapper.find('.backend-live-log-dock').exists()).toBe(false)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Live Log')!
      .trigger('click')
    await flushPromises()
    expect(wrapper.get('.backend-live-log-dock pre').text()).toBe('placement started')
    emitStepEvent('step.log', 'place', { chunk: 'placement progress\n' })
    await nextTick()
    expect(wrapper.get('.backend-live-log-dock pre').text()).toBe(
      'placement started\nplacement progress',
    )
    const dock = wrapper.getComponent(BackendLiveLogDock)
    expect(dock.props('contentByKey')['Synthesis\u001fecc']).toBe('synthesis finished\n')
  } finally {
    wrapper.unmount()
  }
})

it('opens a failing spec criterion inline and compares the managed workspace with its baseline', async () => {
  resolution.value = { projectRoot: '/projects/demo' }
  overview.value = {
    identity: {
      workspaceName: 'Experiment',
      workspaceId: 'ws_0001',
      baselineWorkspaceId: 'baseline',
    },
  }
  sta.value = { worstSetup: { wns: -0.2 }, corners: [] }
  vi.mocked(studioMetaApi.read).mockResolvedValue({
    ...createEmptyStudioMeta(),
    specTargets: { minSetupWnsNs: 0 },
  })
  const { wrapper, router } = await render()
  try {
    const spec = wrapper.get('.spec-summary')
    expect(spec.get('.spec-target').text()).toBe('Setup ≥ 0 ns')
    expect(spec.get('.spec-metric').text()).toContain('(-0.2 ns)')
    expect(wrapper.find('.hub-table').exists()).toBe(false)
    await spec
      .findAll('button')
      .find((button) => button.text() === 'Expand')!
      .trigger('click')
    expect(wrapper.get('.hub-table').text()).toContain('Setup WNS')
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Collapse')!
      .trigger('click')
    expect(wrapper.find('.hub-table').exists()).toBe(false)
    await wrapper
      .findAll('button')
      .find((item) => item.text() === 'Inspect timing')!
      .trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({
      tab: 'analysis',
      analysisTab: 'timing',
    })
    await wrapper
      .findAll('button')
      .find((item) => item.text() === 'Compare vs Baseline')!
      .trigger('click')
    await flushPromises()
    expect(router.currentRoute.value).toMatchObject({
      path: '/workspace/projects',
      query: {
        projectRoot: '/projects/demo',
        workspaceId: 'ws_0001',
        compareA: 'baseline',
        compareB: 'ws_0001',
        hubTab: 'analysis',
        analysisView: 'compare',
        returnWs: 'ws_0001',
        returnWsPath: workspacePath,
      },
    })
  } finally {
    wrapper.unmount()
  }
})

it('persists a workspace pin through studio metadata', async () => {
  resolution.value = { projectRoot: '/projects/demo' }
  vi.mocked(studioMetaApi.read).mockResolvedValue(createEmptyStudioMeta())
  vi.mocked(studioMetaApi.update).mockImplementation(async (_, patch) => ({
    ...createEmptyStudioMeta(),
    ...patch,
  }))
  const { wrapper } = await render()
  try {
    const pin = wrapper
      .findAll('button')
      .find((item) => item.text() === 'Pin & lock workspace')!
    await pin.trigger('click')
    await flushPromises()
    expect(studioMetaApi.update).toHaveBeenCalledWith('/projects/demo', {
      workspaceAnnotations: { ws_0001: expect.objectContaining({ pinned: true }) },
    })
    expect(pin.attributes('aria-pressed')).toBe('true')
  } finally {
    wrapper.unmount()
  }
})

it('keeps workspace annotation edits in a draft until Save', async () => {
  resolution.value = { projectRoot: '/projects/demo' }
  vi.mocked(studioMetaApi.read).mockResolvedValue(createEmptyStudioMeta())
  vi.mocked(studioMetaApi.update).mockImplementation(async (_, patch) => ({
    ...createEmptyStudioMeta(),
    ...patch,
  }))
  const { wrapper } = await render()
  try {
    const annotation = wrapper.get('.annotation-compact')
    const action = (label: string) =>
      annotation.findAll('button').find((button) => button.text() === label)!
    expect(annotation.text()).toContain('Add workspace note…')
    expect(annotation.find('textarea').exists()).toBe(false)
    await action('Edit').trigger('click')
    await annotation.get('textarea').setValue('Discard this')
    await annotation.get('input').setValue('temporary')
    await annotation.get('form').trigger('submit')
    await action('Cancel').trigger('click')
    expect(studioMetaApi.update).not.toHaveBeenCalled()
    expect(annotation.find('textarea').exists()).toBe(false)

    await action('Edit').trigger('click')
    await annotation.get('input').setValue('baseline')
    await annotation.get('textarea').setValue('Initial run')
    await action('Save').trigger('click')
    await flushPromises()
    expect(studioMetaApi.update).toHaveBeenCalledWith('/projects/demo', {
      workspaceAnnotations: {
        ws_0001: expect.objectContaining({ tags: ['baseline'], note: 'Initial run' }),
      },
    })
    expect(annotation.get('.annotation-preview').text()).toBe('Initial run')
    expect(annotation.find('textarea').exists()).toBe(false)
  } finally {
    wrapper.unmount()
  }
})

it('opens the step drawer from a flow-step deep link as soon as projection data arrives', async () => {
  const { wrapper } = await render('?tab=flow&step=CTS')
  try {
    expect(wrapper.find('.drawer').exists()).toBe(false)
    projectedSteps.value = [
      { stepId: 'CTS', name: 'Clock Tree Synthesis', state: 'not-started', order: 1 },
    ]
    await flushPromises()
    expect(wrapper.get('.drawer').attributes('aria-label')).toBe('CTS')
  } finally {
    wrapper.unmount()
  }
})
