// @vitest-environment happy-dom
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia } from 'pinia'
import PrimeVue from 'primevue/config'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BackendWorkspaceStepDetailResult,
  WorkspaceArtifactDescriptor,
} from '@ecos-studio/shared'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { clearAcknowledgement } from './advisoryAcknowledgements'
import type { DashboardFlowStep } from './flowDashboardData'
import StepInspectorDock from './StepInspectorDock.vue'

const backendWorkspace = vi.hoisted(() => ({
  getStepDetail: vi.fn(),
  getArtifact: vi.fn(),
  getChecklistEvidence: vi.fn(),
}))
vi.mock('@/platform/desktop', () => ({ getDesktopApi: () => ({ backendWorkspace }) }))

const scope = { workspaceContextId: 'context-a', workspaceRevision: 3 }
const workspacePath = '/work/demo'
const finding = {
  id: 'place.advisory',
  step: 'place',
  category: 'timing',
  title: 'Placement slack',
  state: 'attention',
  summary: 'Review placement slack.',
  blocked: false,
}
const blockedFinding = { ...finding, id: 'place.blocking', state: 'fail', blocked: true }
const step: DashboardFlowStep = {
  id: 'place',
  path: 'placement',
  label: 'Placement',
  status: 'failed',
  runtime: '00:00:14',
  peakMemoryMb: 125,
  checklist: [finding, blockedFinding],
  checkState: 'blocked',
  isLayoutStep: true,
  thumbnail: {
    id: 'layout',
    step: 'place',
    kind: 'layout',
    label: 'Layout',
    url: 'blob:layout',
    hasGeometry: true,
    availability: 'available',
    reason: null,
  },
  macroPlacementSource: null,
}
const artifact = (
  artifactId: string,
  kind: string,
  name: string,
): WorkspaceArtifactDescriptor => ({ artifactId, name, kind, availability: 'available' })

function detailFor(
  stepId: string,
  failureMessage: string,
): BackendWorkspaceStepDetailResult {
  return {
    ...scope,
    generation: 1,
    detail: {
      status: 'ready',
      issues: [],
      data: {
        analysis: {
          metrics: [
            {
              id: 'area',
              display_name: 'Cell area',
              value: 21,
              unit: 'µm²',
              category: 'area_cost',
              scope: 'design',
              direction: 'lower_is_better',
              corner: null,
              analysis_group: 'place_metrics',
              rating: { gate: false, score: true, trend: true },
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
          artifact('input', 'input_netlist', 'input.v'),
          artifact('output', 'layout_image', 'layout.png'),
          artifact('report-1', 'report_text', 'place.rpt'),
          artifact('report-2', 'report_text', 'timing.rpt'),
          artifact('log-1', 'step_log', 'place.log'),
        ],
        checklist: { findings: [finding, blockedFinding] },
        step: { stepId, name: stepId, order: 0, state: 'failed', failureMessage },
        subflow: { status: 'missing', steps: [] },
      },
    },
  }
}

function button(wrapper: VueWrapper, label: string) {
  const result = wrapper
    .findAll('button')
    .find(
      (element) => element.text() === label || element.attributes('aria-label') === label,
    )
  if (!result) throw new Error(`Button missing: ${label}`)
  return result
}

const wrappers: VueWrapper[] = []
function render(activeTab?: 'overview' | 'checklist' | 'reports' | 'log') {
  const pinia = createPinia()
  const session = useBackendWorkspaceSession(pinia)
  session.workspaceContextId = scope.workspaceContextId
  session.generation = 1
  const wrapper = mount(StepInspectorDock, {
    props: {
      step,
      workspacePath,
      workspaceRevision: scope.workspaceRevision,
      activeTab,
      canCancel: true,
    },
    global: {
      plugins: [pinia, PrimeVue],
      stubs: {
        FlowLogCodeViewer: { props: ['content'], template: '<pre>{{ content }}</pre>' },
        StepFlowLog: { template: '<div>Workspace log fallback</div>' },
      },
    },
  })
  wrappers.push(wrapper)
  return wrapper
}

describe('step inspector dock', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    clearAcknowledgement({
      workspacePath,
      workspaceRevision: scope.workspaceRevision,
      stepId: step.id,
      itemId: finding.id,
    })
    backendWorkspace.getStepDetail.mockResolvedValue(
      detailFor('place', 'Placement failed.'),
    )
    backendWorkspace.getChecklistEvidence.mockResolvedValue({
      ...scope,
      evidence: {
        status: 'ready',
        data: { findingId: finding.id, item: { source: 'placement.json' } },
      },
    })
    backendWorkspace.getArtifact.mockImplementation(async ({ artifactId }) => ({
      ...scope,
      artifact: {
        status: 'ready',
        issues: [],
        data: { artifactId, text: `Content for ${artifactId}` },
      },
    }))
  })

  afterEach(() => {
    for (const wrapper of wrappers.splice(0)) wrapper.unmount()
  })

  it('shows status and emits the header actions for the selected step', async () => {
    const wrapper = render()
    expect(wrapper.get('h2').text()).toBe('Placement')
    expect(wrapper.get('.step-status').text()).toBe('Failed')
    expect(wrapper.get('dl').text()).toContain('00:00:14')
    expect(wrapper.get('dl').text()).toContain('125 MB')

    for (const label of [
      'Run',
      'Run from here',
      'Chip Viewer',
      'Ask Agent',
      'Close step inspector',
    ]) {
      await button(wrapper, label).trigger('click')
    }
    expect(wrapper.emitted('run-step')).toEqual([[step]])
    expect(wrapper.emitted('run-from-step')).toEqual([[step]])
    expect(wrapper.emitted('open-layout')).toEqual([[step]])
    expect(wrapper.emitted('ask-agent')).toEqual([
      [{ step, failedChecklistItems: ['place.advisory', 'place.blocking'] }],
    ])
    expect(wrapper.emitted('close')).toEqual([[]])

    await wrapper.setProps({ step: { ...step, status: 'running' } })
    expect(button(wrapper, 'Run').attributes()).toHaveProperty('disabled')
    await button(wrapper, 'Cancel').trigger('click')
    expect(wrapper.emitted('cancel-run')).toEqual([[]])
    await wrapper.setProps({ cancelling: true })
    expect(button(wrapper, 'Cancelling…').attributes()).toHaveProperty('disabled')
  })

  it('loads details and artifact text when their tabs are activated and evidence on expand', async () => {
    const wrapper = render('checklist')
    expect(backendWorkspace.getStepDetail).not.toHaveBeenCalled()
    expect(backendWorkspace.getChecklistEvidence).not.toHaveBeenCalled()
    expect(backendWorkspace.getArtifact).not.toHaveBeenCalled()

    await button(wrapper, 'View evidence').trigger('click')
    await flushPromises()
    expect(backendWorkspace.getChecklistEvidence).toHaveBeenCalledWith({
      ...scope,
      findingId: finding.id,
    })
    expect(wrapper.text()).toContain('placement.json')
    await button(wrapper, 'Retry step').trigger('click')
    await button(wrapper, 'Resume from here').trigger('click')
    expect(wrapper.emitted('run-step')).toEqual([[step]])
    expect(wrapper.emitted('run-from-step')).toEqual([[step]])

    await button(wrapper, 'Overview & Artifacts').trigger('click')
    await flushPromises()
    expect(backendWorkspace.getStepDetail).toHaveBeenCalledWith({
      ...scope,
      stepId: 'place',
    })
    for (const text of ['Placement failed.', 'Cell area', 'input.v', 'layout.png']) {
      expect(wrapper.text()).toContain(text)
    }
    expect(backendWorkspace.getArtifact).not.toHaveBeenCalled()

    await button(wrapper, 'Reports').trigger('click')
    await flushPromises()
    expect(backendWorkspace.getArtifact).toHaveBeenLastCalledWith({
      ...scope,
      artifactId: 'report-1',
    })
    expect(wrapper.text()).toContain('Content for report-1')
    await wrapper.get('select').setValue('report-2')
    await flushPromises()
    expect(wrapper.text()).toContain('Content for report-2')

    await button(wrapper, 'Log').trigger('click')
    await flushPromises()
    expect(backendWorkspace.getArtifact).toHaveBeenLastCalledWith({
      ...scope,
      artifactId: 'log-1',
    })
    expect(wrapper.text()).toContain('Content for log-1')
    expect(backendWorkspace.getStepDetail).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('update:activeTab')).toEqual([
      ['overview'],
      ['reports'],
      ['log'],
    ])
  })

  it('loads reports directly and a running step uses the live log viewer', async () => {
    const wrapper = render('reports')
    await flushPromises()
    expect(backendWorkspace.getStepDetail).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain('Content for report-1')

    await wrapper.setProps({
      step: { ...step, id: 'route', status: 'running' },
      activeTab: 'log',
    })
    backendWorkspace.getStepDetail.mockResolvedValue(detailFor('route', ''))
    await flushPromises()
    expect(backendWorkspace.getStepDetail).toHaveBeenLastCalledWith({
      ...scope,
      stepId: 'route',
    })
    expect(wrapper.text()).toContain('Workspace log fallback')
    expect(backendWorkspace.getArtifact).toHaveBeenCalledTimes(1)
  })

  it('ignores an older step response that completes after the selection changes', async () => {
    let resolveOld!: (detail: BackendWorkspaceStepDetailResult) => void
    backendWorkspace.getStepDetail.mockReturnValueOnce(
      new Promise<BackendWorkspaceStepDetailResult>((resolve) => {
        resolveOld = resolve
      }),
    )
    const wrapper = render()
    backendWorkspace.getStepDetail.mockResolvedValue(
      detailFor('route', 'Routing failed.'),
    )
    await wrapper.setProps({ step: { ...step, id: 'route', label: 'Routing' } })
    await flushPromises()
    resolveOld(detailFor('place', 'Placement failed.'))
    await flushPromises()
    expect(wrapper.text()).toContain('Routing failed.')
    expect(wrapper.text()).not.toContain('Placement failed.')
  })

  it('persists a reason across remounts and can undo the acknowledgement', async () => {
    const wrapper = render('checklist')
    expect(wrapper.findAll('form')).toHaveLength(1)
    await wrapper.get('input').setValue('Reviewed timing paths')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.text()).toContain('Reviewed timing paths')
    expect(wrapper.text()).toContain('1 acknowledged')

    wrapper.unmount()
    wrappers.pop()
    const remounted = render('checklist')
    expect(remounted.text()).toContain('Acknowledged locally · Reviewed timing paths')
    await button(remounted, 'Undo acknowledgement').trigger('click')
    expect(remounted.text()).not.toContain('Reviewed timing paths')
    expect(remounted.find('form').exists()).toBe(true)
  })
})
