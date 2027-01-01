// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useCopilotStore } from '@/stores/copilotStore'
import { buildStepAiDiagnosis } from './flow-insights/stepAiDiagnosis'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceStepDetail } from '@ecos-studio/shared'

const testState = vi.hoisted(() => ({
  projected: [] as WorkspaceStepDetail['step'][],
  dashboard: null as Record<string, unknown> | null,
  openReport: vi.fn(),
  chipViewerOpen: vi.fn(),
  beginChipViewerOpening: vi.fn(),
  openingStatusHandle: {
    complete: vi.fn(),
    finish: vi.fn(),
    update: vi.fn(),
  },
  showToast: vi.fn(),
}))

vi.mock('@/composables/useStepDashboardData', () => ({
  useStepDashboardData: () => testState.dashboard,
}))
vi.mock('@/composables/useStepReportDialog', () => ({
  useStepReportDialog: () => ({
    openReport: testState.openReport,
    reportDialog: ref({
      label: '',
      content: '',
      error: '',
      loading: false,
      visible: false,
    }),
  }),
}))
vi.mock('@/composables/useStepConfigInfo', () => ({
  useStepConfigInfo: () => ({
    loading: ref(false),
    stepConfigParsed: ref(null),
    stepConfigPathResolved: ref(null),
  }),
}))
vi.mock('@/composables/useBackendFlowStages', () => ({
  useBackendFlowStages: () => ({
    flowStages: ref([]),
    projectedSteps: ref(testState.projected),
  }),
}))
vi.mock('@/composables/useBackendWorkspaceQor', () => ({
  useBackendWorkspaceQor: () => ({ state: ref({ comparison: null }) }),
}))
vi.mock('./workbench-v2/useWorkbenchLogView', () => ({
  useWorkbenchLogView: () => ({
    flowLogView: ref({ segments: [] }),
    logText: () => 'PlaceOpt placement: legalization failed',
    loadFailedLog: vi.fn(),
  }),
}))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    currentProject: ref({ path: '/project/ws-a' }),
    showToast: testState.showToast,
  }),
}))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({ chipViewer: { open: testState.chipViewerOpen } }),
  getOptionalDesktopApi: () => null,
}))
vi.mock('@/composables/chipViewerOpeningStatus', () => ({
  beginChipViewerOpening: testState.beginChipViewerOpening,
}))

import StepDashboard from './StepDashboard.vue'
import dashboardSource from './StepDashboard.vue?raw'
import { snapshotStepDashboardData } from '@/composables/stepDashboardSnapshot'

function detail(): WorkspaceStepDetail {
  return {
    analysis: {
      metrics: [
        {
          id: 'core_area',
          display_name: 'Core Area',
          value: 6400,
          unit: 'um2',
          category: 'area_cost',
          direction: 'lower_is_better',
          scope: 'workspace',
          corner: null,
          analysis_group: 'place',
          rating: { gate: false, score: false, trend: true },
          project_role: 'trend',
          step_role: 'primary',
          confidence: 'high',
          source: {},
        },
      ],
      summary: null,
      hotspots: [],
      drc: { totalCount: null, hotspots: [], reportedCount: 0, truncated: false },
      sta: null,
      congestion: [],
      database: null,
      lvs: null,
      rcx: null,
    },
    artifacts: [
      {
        artifactId: 'layout-place',
        availability: 'missing',
        kind: 'layout_image',
        name: 'gcd_Place.png',
        stepId: 'Place',
      },
      {
        artifactId: 'report-place',
        availability: 'available',
        kind: 'report_text',
        name: 'MAX_125/RCworst/timing_max.rpt',
        stepId: 'Place',
      },
    ],
    checklist: { findings: [] },
    step: { stepId: 'Place', order: 0, name: 'Place', state: 'succeeded' },
    subflow: { status: 'available', steps: [] },
  }
}

describe('StepDashboard committed Snapshot rendering', () => {
  beforeEach(() => {
    testState.openReport.mockReset()
    testState.chipViewerOpen.mockReset()
    testState.chipViewerOpen.mockResolvedValue({})
    testState.beginChipViewerOpening.mockReset()
    testState.beginChipViewerOpening.mockReturnValue(testState.openingStatusHandle)
    testState.openingStatusHandle.complete.mockReset()
    testState.openingStatusHandle.finish.mockReset()
    testState.openingStatusHandle.update.mockReset()
    testState.showToast.mockReset()
    testState.projected = []
    testState.dashboard = {
      currentStep: ref('Place'),
      data: ref(snapshotStepDashboardData(detail())),
      error: ref(null),
      loadTimingCorner: vi.fn(),
      loading: ref(false),
      refresh: vi.fn(),
      timingDetailErrors: ref({}),
      timingDetailLoading: ref([]),
    }
  })

  it.each(['blocked', 'failed', 'warning'] as const)(
    'shows offline %s evidence and hands an editable prompt to the drawer',
    async (state) => {
      const pinia = createPinia()
      const store = useCopilotStore(pinia)
      store.setWorkspace('/project/ws-a')
      const step = { ...detail().step, state }
      testState.projected = [step]
      testState.dashboard!.data = ref(null)
      const wrapper = mount(StepDashboard, {
        global: { plugins: [pinia], stubs: { Dialog: true, StepConfigPanel: true } },
      })
      const card = wrapper.get(
        state === 'warning' ? '[aria-label="步骤诊断"]' : '[aria-label="失败诊断"]',
      )
      expect(card.get('[aria-label="已知案例"]').text()).toContain('标准单元密度过高')
      expect(card.text()).toContain('最终 DRC 总数')
      expect(card.text()).not.toContain('floorplan.core_util')
      await card
        .findAll('button')
        .find((b) => b.text().includes('问问 AI 排查'))!
        .trigger('click')
      expect(store.open).toBe(true)
      expect(store.draft).toContain('Place')
      if (state !== 'warning')
        expect(store.draft).toBe(
          buildStepAiDiagnosis({
            stepId: 'Place',
            state,
            step,
            logExcerpt: 'PlaceOpt placement: legalization failed',
          }).triage!.quickPrompt,
        )
      expect(store.turns).toHaveLength(0)
      expect(card.findAll('button').some((b) => b.text().includes('应用修复'))).toBe(
        false,
      )
      expect(store.draft).not.toContain('floorplan.core_util')
      wrapper.unmount()
      setActivePinia(undefined)
    },
  )

  it('preserves metrics, preview availability, and report interaction', async () => {
    const wrapper = mount(StepDashboard, {
      global: {
        stubs: {
          Dialog: { template: '<div><slot /></div>' },
          StatusPieChart: true,
          StepConfigPanel: true,
          TimingAnalysisDialog: true,
          TimingCornerTable: true,
          TimingKpis: true,
          StepDataSummaryDialog: true,
          StepSnapshotPanel: true,
        },
      },
    })

    expect(wrapper.findAll('.step-metrics')).toHaveLength(1)
    expect(wrapper.get('.step-metrics .metric-row').text()).toMatch(/Core area/i)
    expect(wrapper.get('.step-metrics .metric-row').text()).toContain('6,400 µm²')
    expect(wrapper.find('.data-highlights, .qor-step-list').exists()).toBe(false)
    expect(wrapper.text()).toContain('Layout preview is missing')
    expect(wrapper.text()).toContain('timing_max.rpt')
    expect(wrapper.text()).toContain('MAX_125 / RCworst')

    await wrapper.get('.report-list button').trigger('click')
    expect(testState.openReport).toHaveBeenCalledWith(
      expect.objectContaining({ artifactId: 'report-place' }),
    )
  })

  it('shows launch status while the native viewer startup request is pending', async () => {
    let resolveOpen: ((result: object) => void) | undefined
    testState.chipViewerOpen.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveOpen = resolve
        }),
    )
    const wrapper = mount(StepDashboard, {
      global: {
        stubs: {
          Dialog: { template: '<div><slot /></div>' },
          StatusPieChart: true,
          StepConfigPanel: true,
          TimingAnalysisDialog: true,
          TimingCornerTable: true,
          TimingKpis: true,
          StepDataSummaryDialog: true,
          StepSnapshotPanel: true,
        },
      },
    })

    await wrapper.get('[aria-label="Open Chip Viewer"]').trigger('click')

    expect(testState.beginChipViewerOpening).toHaveBeenCalledWith(
      'Opening saved Chip Viewer layout...',
      'place',
    )
    expect(testState.openingStatusHandle.finish).not.toHaveBeenCalled()
    resolveOpen?.({})
    await flushPromises()
    expect(testState.openingStatusHandle.complete).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it.each(['preFloorplan', 'macroPlacement'])(
    'opens the macro placement edit session from %s geometry',
    async (step) => {
      const layoutDetail = detail()
      layoutDetail.step = {
        stepId: step,
        order: 0,
        name: step,
        state: 'succeeded',
      }
      layoutDetail.artifacts.push({
        artifactId: `geometry-${step}`,
        availability: 'available',
        kind: 'layout_geometry',
        name: `gcd_${step}`,
        stepId: step,
      })
      testState.projected = []
      testState.dashboard = {
        currentStep: ref(step),
        data: ref(snapshotStepDashboardData(layoutDetail)),
        error: ref(null),
        loadTimingCorner: vi.fn(),
        loading: ref(false),
        refresh: vi.fn(),
        timingDetailErrors: ref({}),
        timingDetailLoading: ref([]),
      }

      const wrapper = mount(StepDashboard, {
        global: {
          stubs: {
            Dialog: { template: '<div><slot /></div>' },
            StatusPieChart: true,
            StepConfigPanel: true,
            TimingAnalysisDialog: true,
            TimingCornerTable: true,
            TimingKpis: true,
            StepDataSummaryDialog: true,
            StepSnapshotPanel: true,
          },
        },
      })

      const viewerButton = wrapper.get('[aria-label="Open Chip Viewer"]')
      await viewerButton.trigger('click')

      expect(testState.chipViewerOpen).toHaveBeenCalledWith(
        expect.objectContaining({ mode: 'view', projectPath: '/project/ws-a', step }),
      )
    },
  )

  it('warns when macro staging falls back to move-only mode', async () => {
    const preFloorplanDetail = detail()
    preFloorplanDetail.step = {
      stepId: 'preFloorplan',
      order: 0,
      name: 'preFloorplan',
      state: 'succeeded',
    }
    preFloorplanDetail.artifacts.push({
      artifactId: 'geometry-prefloorplan',
      availability: 'available',
      kind: 'layout_geometry',
      name: 'gcd_preFloorplan',
      stepId: 'preFloorplan',
    })
    testState.projected = []
    testState.dashboard = {
      currentStep: ref('preFloorplan'),
      data: ref(snapshotStepDashboardData(preFloorplanDetail)),
      error: ref(null),
      loadTimingCorner: vi.fn(),
      loading: ref(false),
      refresh: vi.fn(),
      timingDetailErrors: ref({}),
      timingDetailLoading: ref([]),
    }
    testState.chipViewerOpen.mockResolvedValue({
      macroStaging: {
        enabled: false,
        warning: 'DEF parsing failed; move-only mode is active.',
      },
    })

    const wrapper = mount(StepDashboard, {
      global: {
        stubs: {
          Dialog: { template: '<div><slot /></div>' },
          StatusPieChart: true,
          StepConfigPanel: true,
          TimingAnalysisDialog: true,
          TimingCornerTable: true,
          TimingKpis: true,
          StepDataSummaryDialog: true,
          StepSnapshotPanel: true,
        },
      },
    })

    await wrapper.get('[aria-label="Open Chip Viewer"]').trigger('click')

    expect(testState.showToast).toHaveBeenCalledWith({
      severity: 'warn',
      summary: 'Macro placement staging unavailable',
      detail: 'DEF parsing failed; move-only mode is active.',
      life: 8000,
    })
  })

  it('keeps STA report rows from overlapping long names and paths', () => {
    expect(dashboardSource).toMatch(
      /\.reports-card\.is-sta-report-card \.report-copy strong\s*{[^}]*-webkit-line-clamp:\s*2/s,
    )
    expect(dashboardSource).toMatch(
      /\.reports-card\.is-sta-report-card \.report-copy small\s*{[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/s,
    )
  })

  it('enables Chip Viewer and recognizes persisted ECC step names like placement, routing, and post_route_lec', async () => {
    const placementDetail = detail()
    placementDetail.step = {
      stepId: 'placement',
      order: 4,
      name: 'placement',
      state: 'succeeded',
      toolId: 'placeopt',
    }
    placementDetail.artifacts.push({
      artifactId: 'geometry-placement',
      availability: 'available',
      kind: 'layout_geometry',
      name: 'gcd_placement',
      stepId: 'placement',
    })
    testState.projected = []
    testState.dashboard = {
      currentStep: ref('placement'),
      data: ref(snapshotStepDashboardData(placementDetail)),
      error: ref(null),
      loadTimingCorner: vi.fn(),
      loading: ref(false),
      refresh: vi.fn(),
      timingDetailErrors: ref({}),
      timingDetailLoading: ref([]),
    }

    const wrapper = mount(StepDashboard, {
      global: {
        stubs: {
          Dialog: { template: '<div><slot /></div>' },
          StatusPieChart: true,
          StepConfigPanel: true,
          TimingAnalysisDialog: true,
          TimingCornerTable: true,
          TimingKpis: true,
          StepDataSummaryDialog: true,
          StepSnapshotPanel: true,
        },
      },
    })

    const openBtn = wrapper.get('[aria-label="Open Chip Viewer"]')
    expect(openBtn.attributes('disabled')).toBeUndefined()
    wrapper.unmount()

    const lecDetail = detail()
    lecDetail.step = {
      stepId: 'post_route_lec',
      order: 11,
      name: 'post_route_lec',
      state: 'succeeded',
      toolId: 'kepler_formal',
    }
    lecDetail.analysis.lec = {
      status: 'proven',
      golden_verilog: '01_synthesis_yosys/output/gcd_synthesis.v.gz',
      gate_verilog: '07_routing_placeopt/output/gcd_routing.v.gz',
      golden_sha256: 'a'.repeat(64),
      gate_sha256: 'b'.repeat(64),
      golden_size_bytes: 1024,
      gate_size_bytes: 2048,
    } as never
    testState.dashboard = {
      currentStep: ref('post_route_lec'),
      data: ref(snapshotStepDashboardData(lecDetail)),
      error: ref(null),
      loadTimingCorner: vi.fn(),
      loading: ref(false),
      refresh: vi.fn(),
      timingDetailErrors: ref({}),
      timingDetailLoading: ref([]),
    }
    const lecWrapper = mount(StepDashboard, {
      global: {
        stubs: {
          Dialog: { template: '<div><slot /></div>' },
          StatusPieChart: true,
          StepConfigPanel: true,
          TimingAnalysisDialog: true,
          TimingCornerTable: true,
          TimingKpis: true,
          StepDataSummaryDialog: true,
          StepSnapshotPanel: true,
        },
      },
    })
    expect(lecWrapper.text()).toContain('Equivalence proven')
    lecWrapper.unmount()
  })
})
