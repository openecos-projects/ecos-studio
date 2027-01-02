// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { computed, nextTick, ref } from 'vue'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { invalidateProjectDiscovery } from '@/utils/projectManagementRead'
import { beforeEach, expect, it, vi } from 'vitest'
import type {
  DesignRuntimeEvent,
  EccBackgroundOperationOutcome,
  FlowStepSummary,
  ProjectManifest,
  WorkspaceOverviewCore,
} from '@ecos-studio/shared'
import { resetSharedFlowLogWorkspaceState } from '@/composables/useBackendFlowLogs'
import BackendLiveLogDock from '@/components/workbench/BackendLiveLogDock.vue'
import WorkspaceFlowDashboard from '@/components/workspace-dashboard/WorkspaceFlowDashboard.vue'
import StepDetailDrawer from '@/components/workbench-v2/StepDetailDrawer.vue'
import type { DbTrendModel } from '@/components/flow-insights/flowInsightsData'
import type { HomeLayoutThumbnail } from '@/composables/useHomeSnapshots'
import { fixture as analysisFixture } from '@/components/workbench-v2/analysis/analysisFixtures'
import EngineeringAnalysisHub from '@/components/workbench-v2/EngineeringAnalysisHub.vue'
import WorkbenchParameters from '@/components/workbench-v2/WorkbenchParameters.vue'
import InlineSignoffPanel from '@/components/workbench-v2/InlineSignoffPanel.vue'
import HomeView from './HomeView.vue'
import WorkbenchLogsTab from '@/components/workbench-v2/WorkbenchLogsTab.vue'
import WorkspaceWorkbenchHeader from '@/components/workbench-v2/WorkspaceWorkbenchHeader.vue'
import JobFailureCard from '@/components/workbench-v2/JobFailureCard.vue'
import { studioMetaApi } from '@/api/studioMeta'
import {
  getWorkspaceResourceIndexApi,
  readWorkspaceParametersResourceApi,
} from '@/api/workspaceResources'
import { createEmptyStudioMeta } from '@ecos-studio/shared'
import { consumeWorkspaceWizardRequest } from '@/utils/workspaceNavigation'

const runnerSessions = ref<
  {
    kind: string
    projectRoot: string
    workspaceId: string
    status: string
    sessionId: string
  }[]
>([])
const workspacePath = '/projects/demo/ws_0001'
const workspaceHandle = 'handle-demo'
const projectRoot = '/projects/demo'
const currentProject = ref({ path: workspacePath })
const workspaceSession = ref({
  sessionId: 'session-demo',
  workspaceId: workspaceHandle,
  workspaceRevision: 1,
})
const openProject = vi.fn()
const refresh = vi.fn()
const sessionStart = vi.fn()
const sessionStatus = ref<
  'idle' | 'loading' | 'refreshing' | 'ready' | 'stale' | 'error' | undefined
>(undefined)
const runFlow = vi.fn()
const runAllFlow = vi.fn()
const running = ref(false)
const manifest = ref<ProjectManifest | null>(null)
const mutate = vi.fn()
const readConstraint = vi.fn()
const readProjectText = vi.fn()
const chipViewerFocus = vi.fn()
const chipViewerOpen = vi.fn()
const chipViewerIsOpen = vi.fn()
let viewerStateListener: ((event: Record<string, unknown>) => void) | undefined
let viewerResumeFlowListener: ((event: Record<string, unknown>) => void) | undefined
const shellCreateSession = vi.fn()
const shellWrite = vi.fn()
const shellKill = vi.fn()
const showToast = vi.fn()
const layoutThumbnails = ref<HomeLayoutThumbnail[]>([])
const listSources = vi.fn()
const readSource = vi.fn()
const writeSource = vi.fn()
const outcomes: EccBackgroundOperationOutcome[] = []
const forkSnapshotMock = vi.fn()
const completedRun: EccBackgroundOperationOutcome = {
  operationId: 'operation-demo',
  workspaceHandle,
  workspaceDirectory: workspacePath,
  workspaceId: 'ws_0001',
  kind: 'flow',
  origin: 'gui',
  state: 'succeeded',
  createdAt: 100,
  updatedAt: 200,
  currentStep: 'sta',
  currentTool: '',
  error: null,
  result: null,
  rerun: false,
  step: '',
}
const desktop = {
  diagnostics: { checkWorkspaceReadiness: vi.fn() },
  ecc: { runtime: { operationProjection: async () => ({ outcomes }) } },
  projectManagement: {
    discoverProject: async () => manifest.value,
    listProjectEntries: async () => [],
  },
  projectManifest: { mutate },
  workspace: {
    readOptionalProjectTextFile: readConstraint,
    readProjectTextFile: readProjectText,
  },
  chipViewer: {
    focusTarget: chipViewerFocus,
    open: chipViewerOpen,
    isOpen: chipViewerIsOpen,
    onStateChanged: (listener: (event: Record<string, unknown>) => void) => {
      viewerStateListener = listener
      return () => {
        if (viewerStateListener === listener) viewerStateListener = undefined
      }
    },
    onSelectionChanged: () => () => undefined,
    onResumeFlow: (listener: (event: Record<string, unknown>) => void) => {
      viewerResumeFlowListener = listener
      return () => {
        if (viewerResumeFlowListener === listener) viewerResumeFlowListener = undefined
      }
    },
  },
  shell: {
    createSession: shellCreateSession,
    write: shellWrite,
    kill: shellKill,
    onData: () => () => undefined,
    onExit: () => () => undefined,
  },
  studioSources: { listFiles: listSources, readFile: readSource, writeFile: writeSource },
  runtime: { workspace: { stepOutputs: async () => ({ sdc: null }) } },
}
const events = ref<DesignRuntimeEvent[]>([])
const resolution = ref<{ projectRoot: string } | null>(null)
const overview = ref<Partial<WorkspaceOverviewCore>>()
const projectedSteps = ref<FlowStepSummary[]>([])
const sta = ref<{ worstSetup: { wns: number }; corners: [] } | null>(null)
const dbTrends = ref<DbTrendModel | null>(null)
vi.mock('@/utils/projectManifestRegistration', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/projectManifestRegistration')>()),
  resolveProjectRouteContextForWorkspace: async () => resolution.value,
}))
vi.mock('@/api/studioMeta', () => ({ studioMetaApi: { read: vi.fn(), update: vi.fn() } }))

vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    backendRuntimeEvents: events,
    backendRuntimeEventVersion: computed(() => events.value.length),
    currentProject,
    openProject,
    showToast,
    workspaceSession,
  }),
}))
vi.mock('@/composables/useHomeSnapshots', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/composables/useHomeSnapshots')>()),
  useHomeSnapshots: () => ({ layoutThumbnails }),
}))
vi.mock('@/stores/backendWorkspaceSession', () => ({
  useBackendWorkspaceSession: () => ({
    workspaceContextId: 'demo',
    refresh,
    start: sessionStart,
    projection: {
      get status() {
        return sessionStatus.value
      },
      get data() {
        return overview.value
      },
    },
  }),
}))
vi.mock('@/stores/backgroundOperationStore', () => ({
  useBackgroundOperationStore: () => ({
    operations: [],
    runnerSessions: runnerSessions.value,
  }),
}))
vi.mock('@/composables/useFlowRunner', () => ({
  isFlowExecutionActiveForWorkspace: () => running.value,
  useFlowRunner: () => ({ isRunning: running, runFlow, runAllFlow }),
}))
vi.mock('@/api/workspaceResources', () => ({
  readWorkspaceParametersResourceApi: vi.fn(),
  getWorkspaceRuntimeSnapshotApi: async () => null,
  getWorkspaceResourceIndexApi: vi.fn(async () => ({ flow: { steps: [] } })),
}))
vi.mock('@/composables/useBackendFlowStages', () => ({
  useBackendFlowStages: () => ({
    isLoading: ref(false),
    projectedSteps,
    dynamicFlowStages: computed(() => []),
  }),
}))
vi.mock('@/composables/useFlowInsights', () => ({
  useFlowInsights: () => ({
    stepResources: ref(null),
    dbTrends,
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

vi.mock('@/components/workbench-v2/useWorkbenchExperiments', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@/components/workbench-v2/useWorkbenchExperiments')
    >()
  return {
    ...actual,
    useWorkbenchExperiments: (
      options: Parameters<typeof actual.useWorkbenchExperiments>[0],
    ) => {
      const api = actual.useWorkbenchExperiments(options)
      return {
        ...api,
        forkSnapshot: (snapshot: Parameters<typeof api.forkSnapshot>[0]) =>
          forkSnapshotMock.getMockImplementation()
            ? forkSnapshotMock(snapshot)
            : api.forkSnapshot(snapshot),
      }
    },
  }
})

beforeEach(() => {
  invalidateProjectDiscovery()
  resetSharedFlowLogWorkspaceState()
  vi.unstubAllGlobals()
  manifest.value = null
  runnerSessions.value = []
  outcomes.length = 0
  desktop.diagnostics.checkWorkspaceReadiness.mockReset()
  currentProject.value = { path: workspacePath }
  running.value = false
  openProject.mockReset()
  refresh.mockReset()
  sessionStart.mockReset()
  sessionStatus.value = undefined
  runFlow.mockReset()
  workspaceSession.value.workspaceRevision = 1
  runAllFlow.mockReset()
  vi.mocked(readWorkspaceParametersResourceApi).mockReset().mockResolvedValue(null)
  vi.mocked(getWorkspaceResourceIndexApi)
    .mockReset()
    .mockResolvedValue({ root: workspacePath, flow: { steps: [] } } as never)
  mutate.mockReset()
  readConstraint.mockReset().mockResolvedValue(null)
  readProjectText.mockReset().mockResolvedValue('')
  chipViewerFocus.mockReset().mockResolvedValue(undefined)
  chipViewerOpen.mockReset().mockResolvedValue({
    spawned: true,
    geometryManifestPath: `${workspacePath}/preFloorplan/output/geometry/geometry.manifest`,
    workspaceStepDirectory: `${workspacePath}/preFloorplan`,
  })
  chipViewerIsOpen.mockReset().mockResolvedValue({ open: false, workspacePath })
  viewerStateListener = undefined
  viewerResumeFlowListener = undefined
  shellCreateSession
    .mockReset()
    .mockResolvedValue({ sessionId: 'term-1', shell: '/bin/bash' })
  shellWrite.mockReset().mockResolvedValue(undefined)
  shellKill.mockReset().mockResolvedValue(undefined)
  showToast.mockClear()
  layoutThumbnails.value = []
  listSources.mockReset().mockResolvedValue({ files: [], truncated: false })
  readSource.mockReset()
  writeSource.mockReset()
  consumeWorkspaceWizardRequest()
  events.value = []
  resolution.value = null
  overview.value = undefined
  projectedSteps.value = []
  sta.value = null
  dbTrends.value = null
  vi.mocked(studioMetaApi.read).mockReset()
  vi.mocked(studioMetaApi.update).mockReset()
  forkSnapshotMock.mockReset()
})

async function render(query = '?keep=1', withFlowCards = false) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/workspace', component: HomeView },
      { path: '/workspace/projects', component: { template: '<div />' } },
      { path: '/workspace/ai-tools', component: { template: '<div />' } },
    ],
  })
  await router.push('/workspace' + query)
  const wrapper = mount(HomeView, {
    attachTo: withFlowCards ? document.body : undefined,
    global: {
      plugins: [router, createPinia()],
      stubs: {
        WorkspaceWorkbench: { template: '<div><slot name="left" /></div>' },
        WorkspaceFlowDashboard: !withFlowCards,
        Dialog: {
          props: ['visible', 'header'],
          template:
            '<section v-if="visible" role="dialog" :aria-label="header"><h2>{{ header }}</h2><slot /></section>',
        },
        FlowLogCodeViewer: { props: ['content'], template: '<pre>{{ content }}</pre>' },
        ReplayControl: { render: () => null },
        WorkbenchParameters: true,
      },
    },
  })
  await flushPromises()
  return { wrapper, router }
}

it.each([false, true])(
  'opens dedicated AI tools from Flow with active tuning %s',
  async (active) => {
    managedProject()
    if (active)
      runnerSessions.value = [
        {
          kind: 'tuning',
          projectRoot: '/different',
          workspaceId: 'ws_0001',
          status: 'running',
          sessionId: 'other-project',
        },
        {
          kind: 'tuning',
          projectRoot,
          workspaceId: 'elsewhere',
          status: 'running',
          sessionId: 'other-workspace',
        },
        {
          kind: 'tuning',
          projectRoot,
          workspaceId: 'ws_0001',
          status: 'cancelled',
          sessionId: 'finished',
        },
        {
          kind: 'tuning',
          projectRoot,
          workspaceId: 'ws_0001',
          status: 'awaiting_approval',
          sessionId: 'tune-42',
        },
      ]
    const { wrapper, router } = await render('?tab=flow')
    try {
      expect(wrapper.find('.tools-disclosure').exists()).toBe(false)
      expect(wrapper.findComponent({ name: 'DesktopAutoTuningSection' }).exists()).toBe(
        false,
      )
      expect(wrapper.findComponent({ name: 'DesktopAutoClosureSection' }).exists()).toBe(
        false,
      )
      expect(wrapper.findComponent(WorkspaceFlowDashboard).exists()).toBe(true)
      const button = wrapper.get('.ai-tools-entry')
      expect(button.text()).toContain('AI tuning and convergence')
      expect(button.text().includes('Pending approval')).toBe(active)
      await button.trigger('click')
      await flushPromises()
      expect(router.currentRoute.value).toMatchObject({
        path: '/workspace/ai-tools',
        query: active ? { tuning: 'tune-42' } : {},
      })
      expect(runAllFlow).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  },
)

function layoutThumbnail(step: string): HomeLayoutThumbnail {
  return {
    id: step,
    step,
    label: step,
    kind: 'layout',
    availability: 'available',
    hasGeometry: true,
    reason: null,
    url: null,
  }
}

it('opens a matching failed step from the header without inserting a diagnosis above the flow', async () => {
  projectedSteps.value = [{ stepId: 'rcx', name: 'RCX', state: 'failed', order: 1 }]
  const { wrapper } = await render('?tab=flow')
  try {
    expect(wrapper.get('.workspace-tabs').element.previousElementSibling).toBe(
      wrapper.get('.workbench-header').element,
    )
    expect(wrapper.findComponent(JobFailureCard).exists()).toBe(false)
    expect(wrapper.get('.run-status').text()).toContain('Run failed · RCX')
    await wrapper.get('.run-status').trigger('click')
    await flushPromises()
    expect(wrapper.getComponent(StepDetailDrawer).props('step').id).toBe('rcx')
  } finally {
    wrapper.unmount()
  }
})

it('opens a workspace failure in a modal if the reported step is absent', async () => {
  vi.stubGlobal('ecosDesktop', desktop)
  outcomes.push({ ...completedRun, state: 'failed', currentStep: 'unknown' })
  const { wrapper } = await render('?tab=flow')
  try {
    expect(wrapper.findComponent(JobFailureCard).exists()).toBe(false)
    await wrapper.get('.run-status').trigger('click')
    expect(wrapper.get('[role="dialog"]').text()).toContain('Run diagnosis')
    expect(wrapper.findComponent(JobFailureCard).exists()).toBe(true)
    expect(wrapper.findComponent(StepDetailDrawer).exists()).toBe(false)
  } finally {
    wrapper.unmount()
  }
})

it('keeps readiness in the header and allows deep checks from its modal', async () => {
  managedProject()
  const check = desktop.diagnostics.checkWorkspaceReadiness.mockResolvedValue({
    availability: 'checked',
    status: 'blocked',
    diagnostics: [],
    checks: [
      { id: 'pdk', category: 'pdk', status: 'blocker', summary: 'Missing GDS layer map' },
    ],
  })
  vi.useFakeTimers()
  const { wrapper } = await render('?tab=flow')
  try {
    await vi.advanceTimersByTimeAsync(250)
    expect(wrapper.get('.readiness-status').text()).toBe('1 blocker')
    expect(wrapper.find('.readiness').exists()).toBe(false)
    await wrapper.get('.readiness-status').trigger('click')
    expect(wrapper.get('[role="dialog"] .readiness').text()).toContain(
      'Missing GDS layer map',
    )
    await wrapper
      .findAll('.readiness button')
      .find((button) => button.text() === 'Deep Check')!
      .trigger('click')
    expect(check).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'deep' }))
  } finally {
    wrapper.unmount()
    vi.useRealTimers()
  }
})

it('opens the inspector from a card, switches steps in place, and dismisses on outside click', async () => {
  projectedSteps.value = [
    { stepId: 'place', name: 'Place', state: 'succeeded', order: 1, peakMemoryMb: 128 },
    { stepId: 'sta', name: 'STA', state: 'failed', order: 2 },
  ]
  const { wrapper, router } = await render('?tab=flow', true)
  try {
    const place = wrapper.get('.flow-step-card[data-step="place"]')
    const sta = wrapper.get('.flow-step-card[data-step="sta"]')
    await place.get('header').trigger('click')
    await flushPromises()
    const drawer = wrapper.getComponent(StepDetailDrawer)
    expect(drawer.props('step')).toMatchObject({
      id: 'place',
      status: 'succeeded',
      peakMemoryMb: 128,
    })
    expect(drawer.text()).toContain('128 MB')
    expect(place.classes()).toContain('is-selected')

    await drawer.get('h2').trigger('click')
    expect(router.currentRoute.value.query.step).toBe('place')
    await sta.trigger('click')
    await flushPromises()
    expect(drawer.props('step')).toMatchObject({ id: 'sta', status: 'failed' })
    expect(sta.classes()).toContain('is-selected')
    expect(place.classes()).not.toContain('is-selected')

    const outside = wrapper.get('.workbench-header h1')
    const pointer = { isPrimary: true, pointerId: 1, clientX: 10, clientY: 10 }
    await outside.trigger('pointerdown', pointer)
    await outside.trigger('pointermove', { ...pointer, clientX: 30 })
    await outside.trigger('pointerup', pointer)
    await outside.trigger('click', { detail: 1, clientX: 10, clientY: 10 })
    await flushPromises()
    expect(router.currentRoute.value.query.step).toBe('sta')

    await outside.trigger('pointerdown', pointer)
    await outside.trigger('pointerup', pointer)
    await outside.trigger('click', { detail: 1 })
    await flushPromises()
    expect(router.currentRoute.value.query.step).toBeUndefined()
    expect(wrapper.findComponent(StepDetailDrawer).exists()).toBe(false)
    expect(sta.classes()).not.toContain('is-selected')
  } finally {
    wrapper.unmount()
  }
})

it('keeps the inspector open for overlay interactions and closes on Escape elsewhere', async () => {
  projectedSteps.value = [{ stepId: 'sta', name: 'STA', state: 'failed', order: 1 }]
  const { wrapper, router } = await render('?tab=flow&step=sta', true)
  const overlay = document.createElement('div')
  overlay.setAttribute('role', 'dialog')
  document.body.append(overlay)
  try {
    const outside = wrapper.get('.workbench-header h1')
    overlay.click()
    await outside.trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(router.currentRoute.value.query.step).toBe('sta')
    overlay.remove()
    await outside.trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(wrapper.findComponent(StepDetailDrawer).exists()).toBe(false)
  } finally {
    overlay.remove()
    wrapper.unmount()
  }
})

it('opens a requested layout or the latest snapshot and routes analysis actions', async () => {
  vi.stubGlobal('ecosDesktop', desktop)
  layoutThumbnails.value = [layoutThumbnail('routing')]
  const { wrapper, router } = await render('?tab=analysis&analysisTab=drc')
  try {
    const hub = wrapper.getComponent(EngineeringAnalysisHub)
    expect(hub.props('tab')).toBe('verification')
    hub.vm.$emit('open-layout', 'sta')
    await flushPromises()
    expect(chipViewerOpen).toHaveBeenCalledWith(expect.objectContaining({ step: 'sta' }))
    hub.vm.$emit('open-layout')
    await flushPromises()
    expect(chipViewerOpen).toHaveBeenLastCalledWith(
      expect.objectContaining({ step: 'routing' }),
    )
    expect(chipViewerFocus).not.toHaveBeenCalled()
    hub.vm.$emit('open-params-step', 'placement')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ tab: 'params', step: 'placement' })
    expect(hub.element.parentElement?.style.display).toBe('none')
    await router.push('?tab=analysis&analysisTab=qor')
    await flushPromises()
    expect(hub.props('tab')).toBe('overview')
    hub.vm.$emit('go-flow')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ tab: 'flow' })
  } finally {
    wrapper.unmount()
  }
})

it('loads timing for direct Signoff links and shares measured DRV failures with Analysis', async () => {
  const { timing } = analysisFixture()
  timing.drv.maxTransitionViolations = 439
  timing.drv.maxCapacitanceViolations = 136
  const readEngineeringAnalysis = vi.fn().mockResolvedValue({ workspacePath, timing })
  vi.stubGlobal('ecosDesktop', {
    ...desktop,
    backendWorkspace: { readEngineeringAnalysis },
  })
  const { wrapper, router } = await render(
    '?workspaceId=demo&tab=analysis&analysisTab=checklist&step=sta#detail',
  )
  try {
    expect(router.currentRoute.value.query).toEqual({
      workspaceId: 'demo',
      tab: 'signoff',
      step: 'sta',
    })
    expect(router.currentRoute.value.hash).toBe('#detail')
    expect(readEngineeringAnalysis).toHaveBeenCalledExactlyOnceWith({
      workspacePath,
      domain: 'timing',
    })
    const drv = wrapper.findAll('.gate').find((el) => el.text().includes('DRV'))!
    expect(drv.classes()).toContain('wb-bad')
    expect(drv.get('strong').text()).toBe('Failed')
    await drv.trigger('click')
    await flushPromises()
    expect(
      wrapper.getComponent(EngineeringAnalysisHub).props('snapshot')?.timing?.drv,
    ).toEqual(timing.drv)
    expect(readEngineeringAnalysis).toHaveBeenCalledTimes(1)
    await router.push('?keep=1&tab=iterations&step=cts')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({
      keep: '1',
      tab: 'params',
      step: 'cts',
    })
  } finally {
    wrapper.unmount()
  }
})

it('pauses hidden analysis reads and retries the active domain after a report error', async () => {
  const readEngineeringAnalysis = vi
    .fn()
    .mockRejectedValueOnce(new Error('Report unavailable'))
    .mockResolvedValue(analysisFixture())
  vi.stubGlobal('ecosDesktop', {
    ...desktop,
    backendWorkspace: { readEngineeringAnalysis },
  })
  const { wrapper, router } = await render('?tab=analysis&analysisTab=convergence')
  try {
    await router.push('?tab=flow')
    await flushPromises()
    expect(readEngineeringAnalysis).not.toHaveBeenCalled()
    await router.push('?tab=analysis&analysisTab=overview')
    await flushPromises()
    expect(readEngineeringAnalysis).toHaveBeenCalledExactlyOnceWith({
      workspacePath,
      domain: 'all',
    })
    const hub = wrapper.getComponent(EngineeringAnalysisHub)
    expect(hub.get('[role=alert]').text()).toContain('Report unavailable')
    await hub.get('[role=alert] button').trigger('click')
    await flushPromises()
    expect(readEngineeringAnalysis).toHaveBeenCalledTimes(2)
    expect(hub.find('[role=alert]').exists()).toBe(false)
  } finally {
    wrapper.unmount()
  }
})

it('redirects checklist bookmarks to the signoff gates and audit', async () => {
  vi.stubGlobal('ecosDesktop', desktop)
  const findings = [
    { id: 'qor.sta.drv_clean', step: 'sta', blocked: false, state: 'fail' },
    { id: 'drv.advisory', step: 'sta', blocked: false, state: 'warning' },
    { id: 'drc', step: 'drc', blocked: true, state: 'failed' },
    { id: 'ir', step: 'emir', blocked: false, state: 'attention' },
  ].map((item) => ({ ...item, category: 'quality', title: item.id, summary: '' }))
  projectedSteps.value = [
    {
      stepId: 'post_route_lec',
      order: 1,
      name: 'LEC',
      state: 'succeeded',
      checklistStatus: 'passed',
    },
  ]
  overview.value = {
    identity: {
      workspaceName: 'ws_0001',
      displayPath: workspacePath,
      workspaceId: 'ws_0001',
    },
    checklist: { status: 'ready', issues: [], data: { findings } },
    flow: { status: 'ready', issues: [], data: { steps: projectedSteps.value } },
  }
  const { wrapper, router } = await render('?keep=1&insight=checklist')
  try {
    expect(router.currentRoute.value.query).toEqual({ keep: '1', tab: 'signoff' })
    const panel = wrapper.getComponent(InlineSignoffPanel)
    expect(panel.props()).toMatchObject({
      workspacePath,
      findings,
      steps: [{ id: 'post_route_lec' }],
    })
    expect(
      panel.props('gates').map((gate) => [gate.caption, gate.tab, gate.state]),
    ).toEqual([
      ['Timing', 'timing', '—'],
      ['DRV', 'timing', 'failed'],
      ['DRC', 'verification', 'failed'],
      ['LVS', 'verification', '—'],
      ['Antenna', 'verification', '—'],
      ['LEC', 'verification', 'pass'],
      ['EMIR', 'power', 'warning'],
    ])
    panel.vm.$emit('open-layout', 'drc')
    await flushPromises()
    expect(chipViewerOpen).toHaveBeenCalledWith(expect.objectContaining({ step: 'drc' }))
    await panel.findAll('.gate')[5].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({
      keep: '1',
      tab: 'analysis',
      analysisTab: 'verification',
    })
    await router.push('?tab=analysis&analysisTab=checklist')
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ tab: 'signoff' })
    expect(wrapper.get('.workspace-tabs [aria-current]').text()).toBe('Signoff')
  } finally {
    wrapper.unmount()
  }
})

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
    expect(wrapper.getComponent(EngineeringAnalysisHub).props('tab')).toBe('timing')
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
      analysisTab: 'verification',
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
  running.value = true
  const { wrapper } = await render()
  try {
    emitStepEvent('step.completed', 'Synthesis', { finalLog: 'synthesis finished\n' })
    emitStepEvent('step.log', 'place', { chunk: 'placement started\n' })
    await flushPromises()
    expect(wrapper.find('.backend-live-log-dock').exists()).toBe(false)
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Logs')!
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

function managedProject() {
  resolution.value = { projectRoot }
  overview.value = {
    identity: { workspaceName: 'Experiment', workspaceId: 'ws_0001' },
    configuration: {
      status: 'ready',
      issues: [],
      data: {
        pdk: 'ics55',
        topModule: 'gcd',
        design: 'gcd',
        clock: 'clk',
        frequencyMaxMhz: 100,
        dieArea: null,
        coreUtilization: null,
        maxFanout: null,
        mpcDisplayName: null,
        mpcConstraints: null,
      },
    },
  }
  const entry = (id: string, name: string): ProjectManifest['workspaces'][number] => ({
    workspace_id: id,
    name,
    workspace_path: projectRoot + '/' + id,
    source_workspace_id: null,
    branch_from: null,
    start_step: 'Synthesis',
    end_step: 'harden',
    status: 'not_started',
    created_at: '',
    updated_at: '',
    parameter_patch: {},
  })
  const project: ProjectManifest = {
    schema_version: 1,
    project_type: 'backend',
    project_id: 'demo',
    name: 'Demo',
    design_name: 'gcd',
    description: '',
    root_path: projectRoot,
    created_at: '',
    updated_at: '',
    base_design: { sdc: 'constraints/design.sdc' },
    objectives: { primary: '', directions: {} },
    mpc: null,
    best_workspace: null,
    qor_baseline: { workspace_id: 'ws_0002', reason: '' },
    workspaces: [entry('ws_0001', 'Experiment'), entry('ws_0002', 'Control')],
  }
  manifest.value = project
  vi.stubGlobal('ecosDesktop', desktop)
  vi.mocked(studioMetaApi.read).mockResolvedValue(createEmptyStudioMeta())
  return project
}

it('switches to a registered sibling directly and keeps the project route context', async () => {
  const project = managedProject()
  project.workspaces[1]!.name = project.design_name
  vi.mocked(studioMetaApi.read).mockResolvedValue({
    ...createEmptyStudioMeta(),
    workspaceAnnotations: { ws_0002: { tags: [], note: '', pinned: true } },
  })
  openProject.mockImplementation(async (target, options) => {
    expect(options.shouldActivate()).toBe(true)
    currentProject.value = target
    return true
  })
  const { wrapper, router } = await render(
    '?keep=1&tab=flow&step=CTS&workspaceId=ws_0001',
  )
  try {
    expect(wrapper.get('.workspace-switcher option[value="ws_0001"]').text()).toBe(
      'ws_0001 · Experiment',
    )
    expect(wrapper.get('.workspace-switcher option[value="ws_0002"]').text()).toBe(
      'ws_0002 ★ [Locked]',
    )
    await wrapper.get('.workspace-switcher').setValue('ws_0002')
    await flushPromises()
    expect(openProject).toHaveBeenCalledWith(
      expect.objectContaining({
        name: project.design_name,
        path: '/projects/demo/ws_0002',
      }),
      expect.objectContaining({
        designTool: 'backend',
        projectContext: { projectRoot, projectName: 'Demo' },
      }),
    )
    expect(router.currentRoute.value.query).toEqual({
      keep: '1',
      projectRoot,
      projectName: 'Demo',
      workspaceId: 'ws_0002',
      tab: 'flow',
    })
  } finally {
    wrapper.unmount()
  }
})

it.each([
  [3237, null, 'Pass', '3237.0 µm²'],
  [0, 3237, 'Pass', '3237.0 µm²'],
  [0, 0, 'Pending', '—'],
] as const)(
  'scores the same die area shown in the ribbon (%s overview, %s flow)',
  async (configuredArea, trendArea, status, shownArea) => {
    managedProject()
    const configuration = overview.value?.configuration
    if (configuration?.status !== 'ready') throw new Error('Expected ready configuration')
    configuration.data.dieArea = configuredArea
    configuration.data.coreUtilization = 0.4
    dbTrends.value = {
      steps: [],
      rows: [
        {
          id: 'die_area',
          label: 'Die Area',
          group: 'Area',
          unit: 'um^2',
          polarity: 'lower_is_better',
          values: [trendArea],
          deltas: [],
          deltaStates: [],
        },
      ],
    }
    vi.mocked(studioMetaApi.read).mockResolvedValue({
      ...createEmptyStudioMeta(),
      specTargets: { maxDieAreaUm2: 20000 },
    })
    const { wrapper } = await render()
    try {
      expect(wrapper.find('#workspace-spec-panel').exists()).toBe(false)
      await wrapper.get('.workbench-spec-toggle').trigger('click')
      const specTable = wrapper.get('#workspace-spec-panel .hub-table')
      expect(specTable.text()).toContain('Die area')
      expect(specTable.text()).toContain('≤ 20000 µm²')
      expect(specTable.text()).toContain(status)
      expect(wrapper.text()).toContain(`Die Area / Util${shownArea} / 40.0%`)
    } finally {
      wrapper.unmount()
    }
  },
)

it.each(['sources', 'params', 'sweep'] as const)(
  'opens the clock inspector and takes the %s action',
  async (action) => {
    managedProject()
    readSource.mockResolvedValue({ content: 'create_clock -period 12.5 [get_ports clk]' })
    const { wrapper, router } = await render()
    try {
      await wrapper
        .get('[title="Inspect clock & SDC timing constraint"]')
        .trigger('click')
      await flushPromises()
      expect(readSource).toHaveBeenCalledExactlyOnceWith(
        projectRoot,
        'constraints/design.sdc',
      )
      const dialog = wrapper.get('[aria-label="Clock & SDC Quick Inspector"]')
      expect(dialog.text()).toContain('12.5 ns · 80 MHz')
      const name = {
        sources: 'Open SDC in Project Sources',
        params: 'Open Parameters & Recipes',
        sweep: 'Fork Frequency Experiment',
      }[action]
      await dialog
        .findAll('button')
        .find((button) => button.text() === name)!
        .trigger('click')
      await flushPromises()
      if (action === 'sources') {
        expect(router.currentRoute.value).toMatchObject({
          path: '/workspace/projects',
          query: {
            projectRoot,
            hubTab: 'sources',
            file: 'constraints/design.sdc',
            returnWs: 'ws_0001',
            returnWsPath: workspacePath,
          },
        })
      } else if (action === 'params') {
        expect(router.currentRoute.value.query).toMatchObject({
          tab: 'params',
          step: 'Synthesis',
        })
        expect(wrapper.find('.design-fields').exists()).toBe(true)
      } else {
        const mode = wrapper.get('select:has(option[value="frequency"])')
          .element as HTMLSelectElement
        expect(mode.value).toBe('frequency')
      }
    } finally {
      wrapper.unmount()
    }
  },
)

it.each([
  ['design.sdc', ['timing_constraints_template.tcl', 'alternate.sdc', 'design.sdc']],
  ['alternate.sdc', ['timing_constraints_template.tcl', 'alternate.sdc']],
  [
    'timing_constraints_template.tcl',
    ['physical.xdc', 'timing_constraints_template.tcl'],
  ],
  ['physical.xdc', ['physical.xdc']],
] as const)('opens the preferred project timing source %s', async (file, files) => {
  managedProject().base_design.sdc = ''
  listSources.mockResolvedValue({
    files: files.map((name) => ({ name, relativePath: name, category: 'constraints' })),
    truncated: false,
  })
  readSource.mockResolvedValue({ content: 'create_clock -period 10 [get_ports clk]' })
  const { wrapper, router } = await render()
  try {
    await wrapper.get('[title="Inspect clock & SDC timing constraint"]').trigger('click')
    await flushPromises()
    expect(listSources).toHaveBeenCalledExactlyOnceWith(projectRoot)
    expect(readSource).toHaveBeenCalledExactlyOnceWith(projectRoot, file)
    const dialog = wrapper.get('[aria-label="Clock & SDC Quick Inspector"]')
    expect(dialog.get('code').text()).toBe(file)
    expect(dialog.text()).toContain('10 ns · 100 MHz')
    await dialog.get('.wb-primary').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({ hubTab: 'sources', file })
  } finally {
    wrapper.unmount()
  }
})

it('passes the project root and registered baseline workspace to Live Logs', async () => {
  managedProject()
  const { wrapper } = await render('?tab=logs')
  try {
    await vi.waitFor(() => {
      expect(wrapper.getComponent(WorkbenchLogsTab).props()).toMatchObject({
        projectRoot,
        baselineWorkspaceId: 'ws_0002',
        baselineWorkspacePath: projectRoot + '/ws_0002',
      })
    })
  } finally {
    wrapper.unmount()
  }
})

it('removes the Floorplan & Layout tab and falls back legacy ?tab=layout to Flow DAG', async () => {
  const { wrapper } = await render('?tab=layout')
  try {
    const tabLabels = wrapper.findAll('.workspace-tabs button').map((btn) => btn.text())
    expect(tabLabels).not.toContain('Floorplan & Layout')
    expect(wrapper.get('.workspace-tabs button[aria-current="page"]').text()).toBe(
      'Flow DAG',
    )
  } finally {
    wrapper.unmount()
  }
})

it('auto-opens Chip Viewer once on running -> awaiting_manual_macros and not on historical paused workspaces', async () => {
  vi.stubGlobal('ecosDesktop', desktop)
  vi.mocked(readWorkspaceParametersResourceApi).mockResolvedValue({
    ...gcdParameters,
    manual_macro_placement: true,
  })
  projectedSteps.value = [
    ...completedPreFloorplanSteps,
    {
      stepId: 'macro_placement',
      name: 'Macro placement',
      state: 'not-started',
      order: 3,
    },
  ]
  // Opening an already-paused historical workspace must NOT auto-open Chip Viewer.
  const first = await render('?tab=flow')
  try {
    await flushPromises()
    expect(chipViewerOpen).not.toHaveBeenCalled()
  } finally {
    first.wrapper.unmount()
  }

  // Active run -> pause transition opens Chip Viewer exactly once.
  running.value = true
  const second = await render('?tab=flow')
  try {
    await flushPromises()
    expect(chipViewerOpen).not.toHaveBeenCalled()
    running.value = false
    await flushPromises()
    expect(chipViewerOpen).toHaveBeenCalledOnce()
    expect(chipViewerOpen.mock.calls[0]?.[0]).toMatchObject({
      projectPath: workspacePath,
      step: 'pre_floorplan',
      mode: 'view',
    })
    expect(second.wrapper.get('.run-status').attributes('title')).toContain(
      'Chip Viewer opened',
    )
  } finally {
    second.wrapper.unmount()
  }
})

it('skips auto-opening Chip Viewer when preFloorplan reports 0 hard macros', async () => {
  vi.stubGlobal('ecosDesktop', desktop)
  vi.mocked(readWorkspaceParametersResourceApi).mockResolvedValue({
    ...gcdParameters,
    manual_macro_placement: true,
  })
  vi.mocked(getWorkspaceResourceIndexApi).mockResolvedValue({
    root: workspacePath,
    flow: {
      steps: [
        {
          name: 'preFloorplan',
          resources: {
            feature: {
              db: {
                exists: true,
                path: `${workspacePath}/02_pre_floorplan_ecc/feature/pre_floorplan.db.json`,
              },
            },
          },
        },
      ],
    },
  } as never)
  readProjectText.mockResolvedValue(JSON.stringify({ Instances: { macros: { num: 0 } } }))
  projectedSteps.value = [
    ...completedPreFloorplanSteps,
    {
      stepId: 'macro_placement',
      name: 'Macro placement',
      state: 'not-started',
      order: 3,
    },
  ]
  running.value = true
  const { wrapper } = await render('?tab=flow')
  try {
    running.value = false
    await flushPromises()
    expect(chipViewerOpen).not.toHaveBeenCalled()
    expect(wrapper.get('.run-status').attributes('title')).toContain(
      'No hard macros detected',
    )
  } finally {
    wrapper.unmount()
  }
})

it('keeps the macro action available when auto-opening Chip Viewer fails', async () => {
  vi.stubGlobal('ecosDesktop', desktop)
  vi.mocked(readWorkspaceParametersResourceApi).mockResolvedValue({
    ...gcdParameters,
    manual_macro_placement: true,
  })
  chipViewerOpen.mockRejectedValueOnce(new Error('DISPLAY not set'))
  projectedSteps.value = [
    ...completedPreFloorplanSteps,
    {
      stepId: 'macro_placement',
      name: 'Macro placement',
      state: 'not-started',
      order: 3,
    },
  ]
  running.value = true
  const { wrapper } = await render('?tab=flow')
  try {
    running.value = false
    await flushPromises()
    expect(chipViewerOpen).toHaveBeenCalledOnce()
    expect(showToast).not.toHaveBeenCalled()
    expect(wrapper.get('.run-status').attributes('title')).toContain(
      'Could not auto-open Chip Viewer',
    )
    await wrapper.get('.run-status').trigger('click')
    await flushPromises()
    expect(chipViewerOpen).toHaveBeenCalledTimes(2)
  } finally {
    wrapper.unmount()
  }
})

it.each(['macro_placement', 'post_floorplan', 'routing', 'filler'])(
  'resumes downstream flow for %s once the viewer saves',
  async (step) => {
    vi.stubGlobal('ecosDesktop', desktop)
    resolution.value = { projectRoot }
    vi.mocked(studioMetaApi.update).mockResolvedValue(createEmptyStudioMeta())
    const { wrapper } = await render('?tab=flow')
    try {
      viewerStateListener?.({
        workspacePath,
        step,
        mode: 'edit',
        theme: 'dark',
        open: true,
        editOpen: true,
        saving: false,
        busy: false,
        dirty: true,
        snapshotUpdating: false,
        snapshotEpoch: 1,
      })
      await flushPromises()
      viewerResumeFlowListener?.({ workspacePath, step })
      await flushPromises()
      // Still waiting for the save before starting --resume.
      expect(runAllFlow).not.toHaveBeenCalled()
      refresh.mockImplementationOnce(async () => {
        overview.value = {
          identity: { workspaceName: 'Demo' },
          ...overview.value,
          revision: {
            status: 'ready',
            issues: [],
            data: { workspaceId: workspaceHandle, workspaceRevision: 8 },
          },
        }
      })

      viewerStateListener?.({
        workspacePath,
        step,
        mode: 'edit',
        theme: 'dark',
        open: true,
        editOpen: true,
        saving: false,
        busy: false,
        dirty: false,
        snapshotUpdating: false,
        snapshotEpoch: 1,
      })
      await flushPromises()
      expect(refresh).toHaveBeenCalled()
      expect(runAllFlow).toHaveBeenCalledExactlyOnceWith({ resume: true })
      expect(workspaceSession.value.workspaceRevision).toBe(8)
      expect(shellCreateSession).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  },
)

it('detects nested params.toml macro.manual_placement and ECC Incomplete macro_placement gate, showing banner and auto-opening Chip Viewer', async () => {
  vi.stubGlobal('ecosDesktop', desktop)
  vi.mocked(readWorkspaceParametersResourceApi).mockResolvedValue({
    ...gcdParameters,
    macro: { manual_placement: true },
  })
  outcomes.push({
    ...completedRun,
    operationId: 'op-macro-incomplete',
    state: 'interrupted',
    currentStep: 'macro_placement',
    flowBlock: {
      step: 'macro_placement',
      failedItems: ['manual.macro.placement.required'],
    },
  })
  overview.value = {
    identity: { workspaceName: 'ws_0001' } as never,
    checklist: {
      status: 'ready',
      issues: [],
      data: {
        findings: [
          {
            id: 'manual.macro.placement.required',
            step: 'macro_placement',
            category: 'gate',
            state: 'failed',
            blocked: true,
            title: 'Manual macro placement',
            summary: 'macro.manual_placement is enabled',
          },
        ],
      },
    },
  }
  projectedSteps.value = [
    ...completedPreFloorplanSteps,
    {
      stepId: 'macro_placement',
      name: 'Macro placement',
      state: 'failed',
      order: 3,
    },
  ]

  running.value = true
  const { wrapper } = await render('?tab=flow')
  try {
    running.value = false
    await flushPromises()
    expect(wrapper.get('.run-status').text()).toBe('Awaiting Macros')
    expect(chipViewerOpen).toHaveBeenCalledOnce()
    expect(chipViewerOpen.mock.calls[0]?.[0]).toMatchObject({
      projectPath: workspacePath,
      step: 'pre_floorplan',
      mode: 'view',
    })
  } finally {
    wrapper.unmount()
  }
})

const completedPreFloorplanSteps: FlowStepSummary[] = [
  { stepId: 'synthesis', name: 'Synthesis', state: 'succeeded', order: 1 },
  { stepId: 'pre_floorplan', name: 'Pre-floorplan', state: 'succeeded', order: 2 },
]
const gcdParameters = {
  pdk: 'ics55',
  pdk_resolved: true,
  top_module: 'gcd',
  rtl_list: ['rtl/gcd.v'],
}

it.each([undefined, false])(
  'reviews the full flow after pre-floorplan with manual macro placement set to %s',
  async (manualMacroPlacement) => {
    vi.stubGlobal('ecosDesktop', desktop)
    vi.mocked(readWorkspaceParametersResourceApi).mockResolvedValue({
      ...gcdParameters,
      ...(manualMacroPlacement === false ? { manual_macro_placement: false } : {}),
    })
    projectedSteps.value = [
      ...completedPreFloorplanSteps,
      {
        stepId: 'macro_placement',
        name: 'Macro placement',
        state: 'not-started',
        order: 3,
      },
    ]
    const { wrapper } = await render('?tab=flow')
    try {
      await wrapper.get('.flow-run-start-button').trigger('click')
      await flushPromises()
      expect.soft(wrapper.text()).not.toContain('Awaiting manual macro placement')
      expect(runAllFlow).not.toHaveBeenCalled()
      await wrapper
        .get('[aria-label="Preflight Check"] button.wb-primary')
        .trigger('click')
      expect(runAllFlow).toHaveBeenCalledExactlyOnceWith({})
    } finally {
      wrapper.unmount()
    }
  },
)

it.each(['not-started', 'blocked'] as const)(
  'shows the configured manual macro gate after pre-floorplan when macro placement is %s',
  async (state) => {
    vi.stubGlobal('ecosDesktop', desktop)
    vi.mocked(readWorkspaceParametersResourceApi).mockResolvedValue({
      ...gcdParameters,
      manual_macro_placement: true,
    })
    projectedSteps.value = [
      ...completedPreFloorplanSteps,
      { stepId: 'macro_placement', name: 'Macro placement', state, order: 3 },
    ]
    const { wrapper } = await render('?tab=flow')
    try {
      const header = wrapper.getComponent(WorkspaceWorkbenchHeader)
      expect(header.props('journey')).toMatchObject({
        state: 'awaiting_manual_macros',
        awaitingMacros: true,
      })
      expect(header.text()).toContain('Awaiting Macros')
    } finally {
      wrapper.unmount()
    }
  },
)

it('sets the passing workspace as the project baseline in one click', async () => {
  const project = managedProject()
  projectedSteps.value = [{ stepId: 'sta', name: 'STA', state: 'succeeded', order: 1 }]
  sta.value = { worstSetup: { wns: 0.2 }, corners: [] }
  vi.mocked(studioMetaApi.read).mockResolvedValue({
    ...createEmptyStudioMeta(),
    specTargets: { minSetupWnsNs: 0 },
  })
  mutate.mockResolvedValue({
    manifest: { ...project, qor_baseline: { workspace_id: 'ws_0001', reason: '' } },
  })
  const { wrapper } = await render()
  try {
    expect(wrapper.text()).not.toContain('Flow complete')
    expect(wrapper.findAll('.workspace-flow-dashboard')).toHaveLength(1)
    expect(wrapper.get('.flow-run-start-button').text()).toBe('Run Full Flow')
    expect(wrapper.findAll('.workbench-command-actions > button')).toHaveLength(2)

    outcomes.push(completedRun)
    emitStepEvent('flow.completed', 'sta')
    await flushPromises()
    expect(wrapper.text()).not.toContain('Flow complete')
    expect(wrapper.text()).not.toContain('Go to Signoff')
    const menu = wrapper.get('details.workbench-more')
    await menu.get('summary').trigger('click')
    const baseline = () =>
      menu.findAll('button').find((item) => item.text() === 'Set as QoR Baseline')
    await baseline()!.trigger('click')
    await flushPromises()
    expect(mutate).toHaveBeenCalledOnce()
    expect(mutate).toHaveBeenCalledWith({
      projectRoot,
      mutation: { type: 'select-qor-baseline', workspaceId: 'ws_0001' },
    })
    expect(refresh).toHaveBeenCalledOnce()
    expect(baseline()).toBeUndefined()
  } finally {
    wrapper.unmount()
  }
})

it('jumps directly to Timing from a completed run with a setup spec gap', async () => {
  managedProject()
  outcomes.push(completedRun)
  projectedSteps.value = [{ stepId: 'sta', name: 'STA', state: 'succeeded', order: 1 }]
  sta.value = { worstSetup: { wns: -0.2 }, corners: [] }
  vi.mocked(studioMetaApi.read).mockResolvedValue({
    ...createEmptyStudioMeta(),
    specTargets: { minSetupWnsNs: 0 },
  })
  const { wrapper, router } = await render()
  try {
    expect(wrapper.text()).not.toContain('Flow complete')
    const spec = wrapper.get('.workbench-spec-toggle')
    expect(spec.text()).toBe('Spec 0/1')
    expect(spec.classes()).toContain('wb-warn')
    await spec.trigger('click')
    await wrapper
      .get('#workspace-spec-panel')
      .findAll('button')
      .find((item) => item.text() === 'Inspect timing')!
      .trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({
      tab: 'analysis',
      analysisTab: 'timing',
    })
    expect(wrapper.find('#workspace-spec-panel').exists()).toBe(false)
  } finally {
    wrapper.unmount()
  }
})

it.each(['failure', 'live log'] as const)(
  'opens the %s source at its exact project line',
  async (entry) => {
    managedProject()
    if (entry === 'failure')
      projectedSteps.value = [
        { stepId: 'Synthesis', name: 'Synthesis', state: 'failed', order: 1 },
      ]
    const { wrapper, router } = await render(entry === 'live log' ? '?tab=logs' : '')
    try {
      emitStepEvent('step.log', 'Synthesis', {
        chunk: 'WARNING design.sdc:4: review constraint\nERROR line 42 of rtl/gcd.v\n',
      })
      await flushPromises()
      if (entry === 'live log') {
        await wrapper.get('.full-logs select').setValue('Synthesis')
        await flushPromises()
        expect(router.currentRoute.value.query.step).toBe('Synthesis')
        await wrapper
          .findAll('.full-logs button')
          .find((item) => item.text() === 'Errors 1')!
          .trigger('click')
        expect(wrapper.get('.backend-live-log-dock pre').text()).toBe(
          'ERROR line 42 of rtl/gcd.v',
        )
        expect(wrapper.get('.source-links').text()).not.toContain('design.sdc')
      } else {
        await wrapper
          .findAll('.workbench-more button')
          .find((button) => button.text() === 'Run diagnosis')!
          .trigger('click')
      }
      await wrapper
        .findAll('button')
        .find(
          (item) =>
            item.text() ===
            (entry === 'failure'
              ? 'Open rtl/gcd.v:42 in Sources'
              : 'rtl/gcd.v:42 → Jump to Source'),
        )!
        .trigger('click')
      await flushPromises()
      expect(router.currentRoute.value).toMatchObject({
        path: '/workspace/projects',
        query: {
          projectRoot,
          hubTab: 'sources',
          file: 'rtl/gcd.v',
          line: '42',
          returnWs: 'ws_0001',
          returnWsPath: workspacePath,
        },
      })
    } finally {
      wrapper.unmount()
    }
  },
)

it('opens the read-only spec drawer on the right, auto-retracts on outside interaction, and opens parameter comparison vs baseline', async () => {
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
    expect(wrapper.get('.workbench-spec-toggle').text()).toBe('Spec 0/1')
    expect(wrapper.get('.workbench-spec-toggle').classes()).toContain('wb-warn')
    const more = wrapper.get('details.workbench-more')
    expect(more.text()).not.toContain('Spec & Notes')
    await wrapper.get('.workbench-spec-toggle').trigger('click')
    expect(wrapper.get('.workbench-spec-toggle').attributes('aria-expanded')).toBe('true')
    const drawer = wrapper.get('aside#workspace-spec-panel.workspace-spec-drawer')
    expect(drawer.get('.hub-table').text()).toContain('Setup WNS')
    expect(drawer.text()).toContain('-0.2 ns')
    expect(
      drawer.findAll('.spec-controls button').map((button) => button.text()),
    ).toEqual([])
    expect(drawer.find('.hub-form').exists()).toBe(false)

    // Moving focus/pointer outside the drawer automatically retracts it
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('#workspace-spec-panel').exists()).toBe(false)

    await wrapper.get('.workbench-spec-toggle').trigger('click')
    await wrapper
      .get('#workspace-spec-panel')
      .findAll('button')
      .find((item) => item.text() === 'Inspect timing')!
      .trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query).toMatchObject({
      tab: 'analysis',
      analysisTab: 'timing',
    })
    expect(wrapper.find('#workspace-spec-panel').exists()).toBe(false)
    more.element.setAttribute('open', '')
    await more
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
        hubTab: 'overview',
        returnWs: 'ws_0001',
        returnWsPath: workspacePath,
      },
    })
  } finally {
    wrapper.unmount()
  }
})

async function openSpecFromMore(wrapper: Awaited<ReturnType<typeof render>>['wrapper']) {
  expect(wrapper.find('.workbench-spec-toggle').exists()).toBe(false)
  const more = wrapper.get('details.workbench-more')
  await more.get('summary').trigger('click')
  await more
    .findAll('button')
    .find((button) => button.text() === 'Spec & Notes')!
    .trigger('click')
  expect(more.attributes('open')).toBeUndefined()
  return wrapper.get('#workspace-spec-panel')
}

it('persists a workspace pin through studio metadata', async () => {
  resolution.value = { projectRoot: '/projects/demo' }
  vi.mocked(studioMetaApi.read).mockResolvedValue(createEmptyStudioMeta())
  vi.mocked(studioMetaApi.update).mockImplementation(async (_, patch) => ({
    ...createEmptyStudioMeta(),
    ...patch,
  }))
  const { wrapper } = await render()
  try {
    await openSpecFromMore(wrapper)
    const pin = wrapper
      .findAll('button')
      .find((item) => item.text() === 'Pin & lock workspace')!
    await pin.trigger('click')
    await flushPromises()
    expect(studioMetaApi.update).toHaveBeenCalledWith('/projects/demo', {
      workspaceAnnotations: { ws_0001: expect.objectContaining({ pinned: true }) },
    })
    expect(pin.attributes('aria-pressed')).toBe('true')
    await wrapper.get('#workspace-spec-panel .spec-panel-close').trigger('click')
    expect(wrapper.find('#workspace-spec-panel').exists()).toBe(false)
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
    await openSpecFromMore(wrapper)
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

it('keeps design spec read-only in the workspace drawer and routes editing to Project Spec & Config', async () => {
  managedProject()
  const { wrapper, router } = await render()
  try {
    const drawer = await openSpecFromMore(wrapper)
    expect(
      drawer.findAll('.spec-controls button').map((button) => button.text()),
    ).toEqual([])
    expect(drawer.find('.hub-form').exists()).toBe(false)
    await drawer
      .findAll('button')
      .find((button) => button.text() === 'Edit in Spec & Config')!
      .trigger('click')
    await flushPromises()
    expect(studioMetaApi.update).not.toHaveBeenCalled()
    expect(router.currentRoute.value).toMatchObject({
      path: '/workspace/projects',
      query: expect.objectContaining({
        projectRoot,
        hubTab: 'config',
      }),
    })
  } finally {
    wrapper.unmount()
  }
})

it('offers Resume for a cancelled workspace loaded from disk', async () => {
  projectedSteps.value = [{ stepId: 'sta', name: 'STA', state: 'cancelled', order: 1 }]
  const { wrapper } = await render()
  try {
    expect(
      wrapper
        .findAll('.workbench-command-actions > button')
        .map((button) => button.text()),
    ).toEqual(['AI tuning and convergence', 'Run Full Flow', 'Resume'])
    expect(wrapper.get('.run-status').text()).toContain('Cancelled')
    expect(wrapper.get('.run-status').attributes('title')).toContain('STA')
    await wrapper.get('.run-status').trigger('click')
    await flushPromises()
    expect(wrapper.getComponent(StepDetailDrawer).props('step').id).toBe('sta')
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

it.each(['Open in Sources', 'Fork Verification Branch'])(
  'previews and saves the SDC, then opens %s',
  async (action) => {
    managedProject()
    const file = 'constraints/design.sdc'
    const original = '# keep comment\ncreate_clock -period 12.5 [get_ports clk]\n'
    const updated = original.replace('12.5', '8')
    readSource.mockResolvedValue({ content: original, mtimeMs: 40, readonly: false })
    writeSource.mockImplementation(async () => {
      readSource.mockResolvedValue({ content: updated, mtimeMs: 41, readonly: false })
      return { relativePath: file, sizeBytes: updated.length, mtimeMs: 41 }
    })
    const { wrapper, router } = await render()
    try {
      await wrapper
        .get('[title="Inspect clock & SDC timing constraint"]')
        .trigger('click')
      await flushPromises()
      const dialog = wrapper.get('[aria-label="Clock & SDC Quick Inspector"]')
      expect(dialog.text()).not.toContain('Save to SDC')
      await dialog.get('input[type="number"]').setValue('125')
      expect(dialog.get('.clock-diff').text()).toBe(
        '- create_clock -period 12.5 [get_ports clk]\n+ create_clock -period 8 [get_ports clk]',
      )
      await dialog
        .findAll('button')
        .find((item) => item.text() === 'Save to SDC')!
        .trigger('click')
      await flushPromises()
      expect(writeSource).toHaveBeenCalledExactlyOnceWith(projectRoot, file, updated, 40)
      expect(readSource).toHaveBeenCalledTimes(3)
      expect(dialog.text()).toContain('8 ns · 125 MHz')
      expect(dialog.text()).toContain('Saved ' + file)
      await dialog
        .findAll('button')
        .find((item) => item.text() === action)!
        .trigger('click')
      await flushPromises()
      if (action === 'Open in Sources') {
        expect(router.currentRoute.value.query).toMatchObject({
          file,
          line: '2',
          hubTab: 'sources',
        })
      } else {
        expect(consumeWorkspaceWizardRequest()).toMatchObject({
          initialConfig: {
            managedWorkspaceRoot: projectRoot,
            parameters: {
              design: 'gcd',
              description: 'Verify updated project sources against ws_0001',
            },
          },
        })
      }
    } finally {
      wrapper.unmount()
    }
  },
)

it.each(['before save', 'during save', 'during save via contextBridge'])(
  'refreshes the clock preview when the SDC changes %s',
  async (when) => {
    managedProject()
    readSource.mockResolvedValue({
      content: 'create_clock -period 10',
      mtimeMs: 40,
      readonly: false,
    })
    const { wrapper } = await render()
    try {
      await wrapper
        .get('[title="Inspect clock & SDC timing constraint"]')
        .trigger('click')
      await flushPromises()
      const dialog = wrapper.get('[aria-label="Clock & SDC Quick Inspector"]')
      await dialog.findAll('input[type="number"]')[1]!.setValue('8')
      const changed = {
        content: 'create_clock -period 12',
        mtimeMs: 41,
        readonly: false,
      }
      if (when === 'before save') {
        readSource.mockResolvedValue(changed)
      } else {
        writeSource.mockImplementationOnce(async () => {
          readSource.mockResolvedValue(changed)
          const failure = {
            message: 'File changed on disk since it was loaded',
            code: 'STUDIO_SOURCE_WRITE_CONFLICT',
          }
          throw when === 'during save' ? Object.assign(new Error(), failure) : failure
        })
      }
      await dialog
        .findAll('button')
        .find((item) => item.text() === 'Save to SDC')!
        .trigger('click')
      await flushPromises()
      expect(writeSource).toHaveBeenCalledTimes(when === 'before save' ? 0 : 1)
      expect(dialog.get('[role="alert"]').text()).toContain('changed on disk')
      expect(dialog.get('.clock-diff').text()).toContain('- create_clock -period 12')
    } finally {
      wrapper.unmount()
    }
  },
)

it('retains five tabs and opens saved snapshots in Parameters for legacy iterations links', async () => {
  resolution.value = { projectRoot }
  const snapshot = {
    id: 's',
    workspaceId: 'ws_0001',
    createdAt: '2026-12-05T00:00:00Z',
    label: 'Tune',
    sets: ['place.target_density=0.6'],
  }
  vi.mocked(studioMetaApi.read).mockResolvedValue({
    ...createEmptyStudioMeta(),
    iterations: [snapshot],
  })
  const { wrapper, router } = await render('?tab=iterations')
  try {
    expect(router.currentRoute.value.query).toEqual({ tab: 'params' })
    expect(
      wrapper.findAll('.workspace-tabs button').map((button) => button.text()),
    ).toEqual([
      'Flow DAG',
      'Live Logs',
      'Engineering Analysis',
      'Parameters & Recipes',
      'Signoff',
    ])
    expect(wrapper.get('.workspace-tabs [aria-current]').text()).toBe(
      'Parameters & Recipes',
    )
    const params = wrapper.getComponent(WorkbenchParameters)
    expect(params.props('snapshots')).toEqual([snapshot])
    params.vm.$emit('apply-snapshot', snapshot)
    await flushPromises()
    expect(params.props('snapshot')).toEqual(snapshot)
  } finally {
    wrapper.unmount()
  }
})

it('dispatches the four managed run actions for the selected persisted step', async () => {
  projectedSteps.value = [
    { stepId: 'synthesis', name: 'Synthesis', state: 'not-started', order: 1 },
  ]
  vi.stubGlobal('ecosDesktop', desktop)
  vi.mocked(readWorkspaceParametersResourceApi).mockResolvedValue(gcdParameters)
  const { wrapper } = await render('?tab=flow&step=synthesis')
  try {
    const drawer = wrapper.getComponent(StepDetailDrawer)
    await drawer.get('button[aria-label="Step actions"]').trigger('click')
    await drawer
      .findAll('button')
      .find((button) => button.text() === 'Run Step (--only)')!
      .trigger('click')
    expect(runFlow).toHaveBeenCalledExactlyOnceWith({ step: 'synthesis' })
    for (const label of [
      'Run From Here (--from)',
      'Run To Here (--to)',
      'Force Rerun (--force)',
    ]) {
      await drawer.get('button[aria-label="Step actions"]').trigger('click')
      await drawer
        .findAll('button')
        .find((button) => button.text() === label)!
        .trigger('click')
      if (label.startsWith('Run ')) {
        await flushPromises()
        await wrapper
          .get('[aria-label="Preflight Check"] button.wb-primary')
          .trigger('click')
        await flushPromises()
      }
    }
    expect(runAllFlow.mock.calls).toEqual([
      [{ fromStep: 'synthesis' }],
      [{ toStep: 'synthesis' }],
    ])
    expect(runFlow).toHaveBeenLastCalledWith({ step: 'synthesis', rerun: true })
  } finally {
    wrapper.unmount()
  }
})

it.each(['idle', 'error', 'stale'] as const)(
  'recovers a %s backend workspace session when HomeView mounts',
  async (status) => {
    sessionStatus.value = status
    const { wrapper } = await render('?tab=flow')
    try {
      expect(sessionStart).toHaveBeenCalledExactlyOnceWith(workspacePath, {
        forceRefresh: true,
      })
    } finally {
      wrapper.unmount()
    }
  },
)

it('refreshes a ready backend workspace session on mount when AI Autopilot is active', async () => {
  managedProject()
  sessionStatus.value = 'ready'
  runnerSessions.value = [
    {
      kind: 'autopilot',
      projectRoot,
      workspaceId: 'ws_0001',
      status: 'repairing',
      sessionId: 'ap-1',
    },
  ]
  const { wrapper } = await render('?tab=flow')
  try {
    expect(sessionStart).toHaveBeenCalledExactlyOnceWith(workspacePath, {
      forceRefresh: true,
    })
  } finally {
    wrapper.unmount()
  }
})

it('treats an actively running detached AI Autopilot as running and live-polls workspace progress', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    managedProject()
    sessionStatus.value = 'ready'
    overview.value = {
      identity: { workspaceName: 'NPC' },
      revision: {
        status: 'ready',
        data: { workspaceId: 'ws_0001', workspaceRevision: 55 },
        issues: [],
      },
      configuration: {
        status: 'ready',
        data: {
          pdk: 'ics55',
          design: 'NPC',
          topModule: 'NPC',
          clock: 'clock',
          frequencyMaxMhz: 85,
          dieArea: 32000,
          coreUtilization: 0.55,
          maxFanout: 12,
          mpcDisplayName: null,
          mpcConstraints: null,
        },
        issues: [],
      },
      flow: {
        status: 'ready',
        data: {
          steps: [
            { stepId: 'synthesis', name: 'Synthesis', state: 'succeeded', order: 0 },
            { stepId: 'placement', name: 'Placement', state: 'running', order: 1 },
            { stepId: 'sta', name: 'STA', state: 'not-started', order: 2 },
          ],
        },
        issues: [],
      },
    }
    projectedSteps.value = [
      { stepId: 'synthesis', name: 'Synthesis', state: 'succeeded', order: 0 },
      { stepId: 'placement', name: 'Placement', state: 'running', order: 1 },
      { stepId: 'sta', name: 'STA', state: 'not-started', order: 2 },
    ]
    outcomes.push({
      ...completedRun,
      state: 'failed',
      currentStep: 'sta',
      error: { code: 'flow_failed', message: 'Old STA failure', step: 'sta' },
    })
    runnerSessions.value = [
      {
        kind: 'autopilot',
        projectRoot,
        workspaceId: 'ws_0001',
        status: 'repairing',
        sessionId: 'ap-repair-2',
      },
    ]
    const { wrapper } = await render('?tab=flow')
    try {
      const header = wrapper.getComponent(WorkspaceWorkbenchHeader)
      expect(header.props('status')).toBe('running')
      expect(header.props('frequency')).toBe(85)
      expect(header.props('busy')).toBe(true)
      refresh.mockClear()
      await vi.advanceTimersByTimeAsync(3100)
      expect(refresh).toHaveBeenCalledWith({ silent: true })
    } finally {
      wrapper.unmount()
    }
  } finally {
    vi.useRealTimers()
  }
})

it('opens Project Hub Overview on the newly forked workspace after Parameter Snapshots fork', async () => {
  resolution.value = { projectRoot }
  forkSnapshotMock.mockResolvedValue('snapshot')
  const { wrapper, router } = await render('?tab=params')
  try {
    const paramsPanel = wrapper.getComponent(WorkbenchParameters)
    paramsPanel.vm.$emit('fork-snapshot', {
      id: 'iter-1',
      workspaceId: 'ws_0001',
      createdAt: '2027-01-01T00:00:00.000Z',
      title: 'Parameter edit',
      source: 'manual',
      sets: ['floorplan.core_util=0.55'],
    })
    await flushPromises()
    expect(forkSnapshotMock).toHaveBeenCalledOnce()
    expect(router.currentRoute.value).toMatchObject({
      path: '/workspace/projects',
      query: {
        projectRoot,
        hubTab: 'overview',
        workspaceId: 'snapshot',
      },
    })
  } finally {
    wrapper.unmount()
  }
})
