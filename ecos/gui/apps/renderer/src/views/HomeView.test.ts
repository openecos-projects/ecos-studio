// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { beforeEach, expect, it, vi } from 'vitest'
import type { DesignRuntimeEvent } from '@ecos-studio/shared'
import { resetSharedFlowLogWorkspaceState } from '@/composables/useBackendFlowLogs'
import BackendLiveLogDock from '@/components/workbench/BackendLiveLogDock.vue'
import HomeView from './HomeView.vue'

const workspacePath = '/projects/demo/ws_0001'
const workspaceHandle = 'handle-demo'
const events = ref<DesignRuntimeEvent[]>([])

vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    backendRuntimeEvents: events,
    currentProject: ref({ path: workspacePath }),
    showToast: vi.fn(),
    workspaceSession: ref({ sessionId: 'session-demo', workspaceId: workspaceHandle }),
  }),
}))
vi.mock('@/stores/backendWorkspaceSession', () => ({
  useBackendWorkspaceSession: () => ({ workspaceContextId: 'demo', projection: {} }),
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
  useBackendFlowStages: () => ({ isLoading: ref(false) }),
}))
vi.mock('@/composables/useFlowInsights', () => ({
  useFlowInsights: () => ({
    stepResources: ref(null),
    dbTrends: ref(null),
    instanceComposition: ref(null),
    drc: ref(null),
    drcRelated: ref(null),
    sta: ref(null),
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
})

async function render(query = '?keep=1') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/workspace', component: HomeView }],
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
