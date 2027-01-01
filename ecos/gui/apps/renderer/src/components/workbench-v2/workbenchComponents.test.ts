// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import ToastService from 'primevue/toastservice'
import { expect, it, vi } from 'vitest'
import { computed, nextTick, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { localizeDiagnostic } from './diagnosticCopy'
import { useI18n } from '@/i18n'
import type { StepMeasurements } from '../step-dashboard/qorMetricPresentation'
import * as stepMetrics from './useWorkbenchStepMetrics'
import * as reportsBrowser from '@/composables/useStepReportsBrowser'
import * as checklistEvidence from '@/composables/useChecklistEvidence'
import type { DashboardFlowStep } from '@/components/workspace-dashboard/flowDashboardData'
import ReplayControl from '@/components/workbench/ReplayControl.vue'
import PreRunPreflightDialog from './PreRunPreflightDialog.vue'
import RunRangeDialog from './RunRangeDialog.vue'
import ClockOverrideDialog from './ClockOverrideDialog.vue'
import WorkspaceWorkbenchHeader from './WorkspaceWorkbenchHeader.vue'
import LayoutSelectionBar from './LayoutSelectionBar.vue'
import JobFailureCard from './JobFailureCard.vue'
import WorkbenchParameters from './WorkbenchParameters.vue'
import PpaRecipeBar from './PpaRecipeBar.vue'
import WorkbenchRunHistory from './WorkbenchRunHistory.vue'
import StepDetailDrawer from './StepDetailDrawer.vue'
import { diagnoseFailure } from './failureDiagnosis'
import { buildWorkspaceJourney } from './workspaceJourney'
import { workbenchSpecScorecard } from './workbenchSpecScorecard'
import { buildPreRunIssues } from './preRunChecks'
const stubs = {
  Dialog: {
    props: ['visible'],
    template: '<section v-if="visible" role="dialog"><slot /></section>',
  },
}
const headerGlobal = { stubs: { ReplayControl: true } }
const headerProps = {
  name: 'gcd',
  items: [],
  busy: false,
  rangeAvailable: true,
  resumable: false,
  viewerAvailable: false,
  score: workbenchSpecScorecard(null, {}),
  specPanelOpen: false,
}

it('dismisses one viewer selection and displays the next picked layout object', async () => {
  const selection = {
    workspacePath: '/workspace',
    step: 'place',
    mode: 'view' as const,
    shapeId: 1,
    layerId: 2,
    layerName: 'M2',
    masterName: 'BUF',
    ownerType: 'InstanceBBox',
    cellKind: 'Buffer',
    instanceName: 'U1',
    pinName: null,
    netName: 'clk',
    bbox: null,
  }
  const wrapper = mount(LayoutSelectionBar, { props: { selection } })
  expect(wrapper.text()).toContain('U1')
  for (const metadata of ['BUF', 'Buffer', 'InstanceBBox', 'M2', 'clk'])
    expect(wrapper.text()).toContain(metadata)
  await wrapper.findAll('button')[1]!.trigger('click')
  expect(wrapper.find('aside').exists()).toBe(false)
  await wrapper.setProps({ selection: { ...selection, shapeId: 2, instanceName: 'U2' } })
  expect(wrapper.text()).toContain('U2')
  wrapper.unmount()
})

it('keeps recipes collapsed until requested and reopens them for another timing request', async () => {
  const wrapper = mount(PpaRecipeBar, {
    props: {
      parameters: [{ key: 'place.target_density', current: 0.7, step: 'place' }],
      metrics: { setupWns: -0.1 },
    },
  })
  try {
    const details = wrapper.get('details').element
    expect(details.open).toBe(false)
    await wrapper.setProps({ selected: 'timing', openRequest: 1 })
    expect(details.open).toBe(true)
    expect(wrapper.get('thead th').text()).toBe('Parameter')

    details.open = false
    await wrapper.setProps({ metrics: { setupWns: -0.2 } })
    expect(details.open).toBe(false)
    await wrapper.setProps({ openRequest: 2 })
    expect(details.open).toBe(true)
  } finally {
    wrapper.unmount()
  }
})

it('shows manual macro placement and resume actions in the header even when interrupted', async () => {
  const journey = buildWorkspaceJourney(
    [
      { id: 'preFloorplan', state: 'succeeded' },
      { id: 'macroPlacement', state: 'failed' },
    ],
    { configured: true, manualMacros: true, manualMacroBlocked: true },
  )
  const wrapper = mount(WorkspaceWorkbenchHeader, {
    global: headerGlobal,
    props: {
      ...headerProps,
      status: 'awaiting_manual_macros',
      resumable: true,
      journey,
      operation: {
        operationId: 'op-macro',
        workspaceId: 'ws_0001',
        kind: 'flow',
        origin: 'gui',
        state: 'interrupted',
        createdAt: 1,
        updatedAt: 2,
        currentStep: 'macro_placement',
        currentTool: 'dreamplace',
        error: null,
        result: null,
        rerun: false,
        step: '',
      },
      tail: '',
      stoppable: false,
      busy: false,
      statusDetail:
        'Chip Viewer opened. Save the macro placements, close the viewer, then select Resume here.',
    },
  })
  try {
    expect(wrapper.text()).toContain('Awaiting Macros')
    expect(wrapper.text()).not.toContain('Run stopped')
    expect(wrapper.get('.run-status').attributes('title')).toContain(
      'Chip Viewer opened. Save the macro placements, close the viewer, then select Resume here.',
    )
    await wrapper.get('.run-status').trigger('click')
    await wrapper.get('.flow-run-start-button + button').trigger('click')
    expect(wrapper.emitted('inspectStatus')).toEqual([[]])
    expect(wrapper.emitted('action')).toEqual([['resume']])
  } finally {
    wrapper.unmount()
  }
})

it('opens saved snapshots from Parameters and forwards both drawer actions', async () => {
  const snapshot = {
    id: 'snapshot',
    workspaceId: 'gcd',
    createdAt: '2026-12-05T00:00:00Z',
    label: 'Placement tuning',
    sets: ['place.target_density=0.7'],
  }
  const wrapper = mount(WorkbenchParameters, {
    props: {
      steps: [],
      metrics: {},
      busy: false,
      applyRequest: 0,
      snapshots: [snapshot],
    },
    global: {
      stubs: {
        WorkspaceStepConfigDialog: {
          template: '<div><slot name="toolbar" :locked="false" /></div>',
        },
      },
    },
  })
  try {
    for (const action of ['apply', 'fork']) {
      await wrapper.get('.snapshot-trigger').trigger('click')
      const drawer = wrapper.get('dialog')
      expect(drawer.text()).toContain('Placement tuning')
      await drawer
        .findAll('button')
        .find((button) => button.text().toLowerCase() === action)!
        .trigger('click')
      expect(wrapper.emitted(action + '-snapshot')).toEqual([[snapshot]])
      expect(wrapper.find('dialog').exists()).toBe(false)
    }
  } finally {
    wrapper.unmount()
  }
})

it.each([
  ['seconds', 1797915746.599, 1797915759.801],
  ['milliseconds', 1797915746599, 1797915759801],
] as const)(
  'replaces empty run history and displays epoch %s correctly',
  async (_, createdAt, updatedAt) => {
    const wrapper = mount(WorkbenchRunHistory, { props: { runs: [] } })
    try {
      expect(wrapper.get('.wb-muted').text()).toBe('No results available.')
      await wrapper.setProps({
        runs: [
          {
            operationId: 'run',
            kind: 'flow',
            origin: 'gui',
            state: 'succeeded',
            createdAt,
            updatedAt,
            currentStep: 'sta',
            currentTool: '',
            error: null,
            result: null,
            rerun: false,
            step: '',
            workspaceId: 'gcd',
          },
        ],
      })
      const cells = wrapper.get('tbody tr').findAll('td')
      expect(cells[0].text()).toBe(new Date(1797915746599).toLocaleString())
      expect(cells[1].text()).toBe('STA')
      expect(cells[4].text()).toBe('13.2 s')
    } finally {
      wrapper.unmount()
    }
  },
)

it('puts the sibling selector in the title row and shows baseline and lock markers', async () => {
  const { locale, setLocale } = useI18n()
  const originalLocale = locale.value
  setLocale('en')
  const wrapper = mount(WorkspaceWorkbenchHeader, {
    global: headerGlobal,
    props: {
      name: 'Experiment',
      frequency: 100,
      items: [],
      workspaceId: 'exp',
      busy: false,
      rangeAvailable: false,
      resumable: false,
      specPanelOpen: false,
      score: workbenchSpecScorecard(null, {}),
      viewerAvailable: false,
      workspaces: [
        { id: 'exp', name: 'Experiment', baseline: false, locked: false },
        { id: 'base', name: 'Baseline run', baseline: true, locked: true },
      ],
    },
  })
  try {
    const selector = wrapper.get('.identity select')
    expect(selector.get('[value="base"]').text()).toBe('base · Baseline run ★ [Locked]')
    await selector.setValue('base')
    expect(wrapper.emitted('switchWorkspace')).toEqual([['base']])
    const clock = wrapper.get('[title="Inspect clock & SDC timing constraint"]')
    expect(clock.text()).toBe('100 MHz')
    await wrapper.setProps({ frequency: 72 })
    expect(clock.text()).toBe('72 MHz')
    await wrapper.setProps({ frequency: 72.00460829493088 })
    expect(clock.text()).toBe('72.005 MHz')
    expect(clock.get('span').attributes('title')).toBe('72.00460829493088 MHz')
    await clock.trigger('click')
    expect(wrapper.emitted('tune')).toEqual([[]])
    setLocale('zh-CN')
    await nextTick()
    expect(selector.get('[value="base"]').text()).toBe('base · Baseline run ★ [锁定]')
    await wrapper.setProps({
      workspaces: [{ id: 'exp', name: 'Experiment', baseline: false, locked: false }],
    })
    expect(wrapper.find('select').exists()).toBe(false)
  } finally {
    wrapper.unmount()
    setLocale(originalLocale)
  }
})

it('keeps primary commands and metric links in two compact rows', async () => {
  const wrapper = mount(WorkspaceWorkbenchHeader, {
    global: headerGlobal,
    props: {
      name: 'Experiment',
      pdk: 'ICS55',
      frequency: 100,
      items: [
        {
          id: 'setup',
          label: null,
          caption: 'Setup WNS',
          target: 'timing',
          tone: 'green',
          value: '0.1 ns',
          delta: { state: 'neutral', value: 0 },
        },
        {
          id: 'power',
          label: null,
          caption: 'Power',
          target: 'power',
          tone: 'unrated',
          value: '1 mW',
          delta: { state: 'regression', value: 0.5 },
        },
        {
          id: 'checklist',
          label: 'flowKpiChecklist',
          target: 'checklist',
          tone: 'green',
          value: '2/2',
        },
      ],
      busy: false,
      rangeAvailable: true,
      resumable: false,
      viewerAvailable: true,
      baselineAvailable: true,
      projectAvailable: true,
      score: workbenchSpecScorecard({ minSetupWnsNs: 0 }, { setupWnsNs: 0.1 }),
      specPanelOpen: false,
    },
  })
  try {
    const actions = wrapper.get('.workbench-command-actions')
    expect(actions.findAll(':scope > button').map((button) => button.text())).toEqual([
      'AI tuning and convergence',
      'Run Full Flow',
      'Open Chip Viewer',
    ])
    expect(wrapper.get('.identity').text()).not.toContain('Flow complete')
    await actions.get('.flow-run-start-button').trigger('click')
    expect(wrapper.emitted('action')).toEqual([['run']])
    expect(actions.get('details').text()).toContain('Resume (--resume)')
    await wrapper.setProps({ resumable: true, status: 'stopped' })
    await actions.get('.flow-run-start-button + button').trigger('click')
    expect(wrapper.emitted('action')).toEqual([['run'], ['resume']])
    expect(wrapper.get('.identity').text()).toContain('Run stopped')

    const menu = actions.get('details')
    expect(menu.findAll('button').map((button) => button.text())).toEqual([
      'Run Range',
      'Fork',
      'Compare vs Baseline',
      'Preflight Check',
      'Refresh',
      'Reset Flow',
    ])
    await menu.get('summary').trigger('click')
    await menu.get('button').trigger('click')
    expect(wrapper.emitted('action')).toEqual([['run'], ['resume'], ['range']])
    expect(menu.attributes('open')).toBeUndefined()
    expect(menu.text()).not.toContain('Edit Project Config')
    const baseline = () =>
      menu
        .findAll('.surface-popover button')
        .find((item) => item.text() === 'Set as QoR Baseline')
    await wrapper.setProps({ canSetBaseline: true, settingBaseline: true })
    expect(baseline()!.attributes('disabled')).toBeDefined()
    await wrapper.setProps({ settingBaseline: false })
    await baseline()!.trigger('click')
    expect(wrapper.emitted('setBaseline')).toEqual([[]])
    await wrapper.setProps({ isBaseline: true })
    expect(baseline()).toBeUndefined()

    const [setup, power, checklist] = wrapper.findAll('.flow-kpi')
    expect(setup!.text()).not.toContain('Δ')
    expect(power!.text()).toContain('Δ +0.5')
    await setup!.trigger('click')
    await power!.trigger('click')
    await checklist!.trigger('click')
    expect(wrapper.emitted('navigate')).toEqual([
      ['analysis', 'timing'],
      ['analysis', 'power'],
      ['signoff'],
    ])

    const spec = wrapper.get('.workbench-metrics .workbench-spec-toggle')
    expect(spec.text()).toBe('Spec 1/1')
    expect(spec.classes()).toContain('wb-good')
    expect(spec.attributes('aria-expanded')).toBe('false')
    await spec.trigger('click')
    expect(wrapper.emitted('toggleSpec')).toEqual([[]])
  } finally {
    wrapper.unmount()
  }
})

it.each([
  [true, false, true],
  [false, false, false],
  [false, true, false],
] as const)(
  'places Spec for projectAvailable=%s with targets=%s',
  (projectAvailable, hasTargets, menuEntry) => {
    const wrapper = mount(WorkspaceWorkbenchHeader, {
      global: headerGlobal,
      props: {
        name: 'Experiment',
        items: [],
        busy: false,
        resumable: false,
        rangeAvailable: false,
        viewerAvailable: false,
        projectAvailable,
        score: workbenchSpecScorecard(hasTargets ? { minSetupWnsNs: 0 } : null, {}),
        specPanelOpen: false,
      },
    })
    expect(wrapper.find('.workbench-spec-toggle').exists()).toBe(false)
    expect(
      wrapper
        .get('details')
        .findAll('button')
        .some((button) => button.text() === 'Spec & Notes'),
    ).toBe(menuEntry)
    wrapper.unmount()
  },
)

it('places Replay directly between Open Chip Viewer and the More menu', () => {
  const wrapper = mount(WorkspaceWorkbenchHeader, {
    global: headerGlobal,
    props: {
      name: 'Experiment',
      items: [],
      busy: false,
      resumable: false,
      rangeAvailable: false,
      viewerAvailable: true,
      score: workbenchSpecScorecard(null, {}),
      specPanelOpen: false,
    },
  })
  try {
    const actions = wrapper.get('.workbench-command-actions')
    const replay = actions.getComponent(ReplayControl).element
    const viewer = actions.get(':scope > button:last-of-type')
    expect(viewer.text()).toBe('Open Chip Viewer')
    expect(viewer.element.nextElementSibling).toBe(replay)
    expect(replay.nextElementSibling).toBe(
      actions.get(':scope > .workbench-more').element,
    )
  } finally {
    wrapper.unmount()
  }
})

it('previews frequency and period in both directions and opens the detected constraint', async () => {
  const wrapper = mount(ClockOverrideDialog, {
    props: {
      frequency: 100,
      constraint: { file: 'design.sdc', periodNs: 12.5 },
      loading: false,
      sourcesAvailable: true,
      sweepAvailable: true,
    },
    global: { stubs },
  })
  try {
    expect(wrapper.text()).toContain('12.5 ns · 80 MHz')
    expect(wrapper.text()).toContain('create_clock -period')
    const [frequency, period] = wrapper.findAll('input')
    expect(period.element.value).toBe('10')
    await frequency.setValue('125')
    expect(period.element.value).toBe('8')
    await period.setValue('20')
    expect(frequency.element.value).toBe('50')
    await wrapper.get('.wb-primary').trigger('click')
    expect(wrapper.emitted('source')).toEqual([['design.sdc']])
  } finally {
    wrapper.unmount()
  }
})

it('omits the completion banner for a succeeded operation', () => {
  const wrapper = mount(WorkspaceWorkbenchHeader, {
    global: headerGlobal,
    props: {
      ...headerProps,
      journey: buildWorkspaceJourney([{ id: 'sta', state: 'succeeded' }]),
      tail: '',
      stoppable: false,
      operation: {
        operationId: 'recent',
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
        workspaceId: 'demo',
      },
    },
  })
  try {
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Flow complete')
    expect(wrapper.text()).not.toContain('Open Chip Viewer')
    expect(wrapper.text()).not.toContain('Go to Signoff')
  } finally {
    wrapper.unmount()
  }
})

it('shows run progress, tail, and controls in one line before a stale warning', async () => {
  const wrapper = mount(WorkspaceWorkbenchHeader, {
    global: headerGlobal,
    props: {
      ...headerProps,
      status: 'running',
      journey: buildWorkspaceJourney([
        { id: 'synthesis', state: 'succeeded' },
        { id: 'sta', label: 'STA', state: 'running' },
      ]),
      tail: 'first line\nlast line\n',
      stoppable: true,
    },
  })
  try {
    const status = wrapper.get('[role="status"]')
    expect(status.text()).toMatch(/Running STA\s+· 1\/2/)
    expect(status.get('progress').attributes()).toMatchObject({ value: '1', max: '2' })
    expect(status.attributes('title')).toContain('last line')
    const [logs, stop] = wrapper.findAll('.workbench-command-actions > button')
    expect([logs!.text(), stop!.text()]).toEqual(['Logs', 'Stop'])
    await logs!.trigger('click')
    await stop!.trigger('click')
    expect(wrapper.emitted('navigate')).toEqual([['logs']])
    expect(wrapper.emitted('stop')).toEqual([[]])
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-08T00:01:01Z'))
      await wrapper.setProps({ status: undefined })
      await wrapper.setProps({
        status: 'running',
        journey: buildWorkspaceJourney([{ id: 'lvs', state: 'running' }]),
        operation: {
          operationId: 'checks',
          kind: 'flow',
          origin: 'cli',
          state: 'running',
          createdAt: Date.now() / 1000 - 61,
          updatedAt: Date.now() / 1000,
          currentStep: 'drc',
          currentTool: 'ecc',
          ongoingSteps: ['drc', 'lvs'],
          liveProgress: { step: 'place', message: 'iteration 5', metrics: { hpwl: 42 } },
          error: null,
          result: null,
          rerun: false,
          step: '',
          workspaceId: 'demo',
        },
      })
      expect(wrapper.text()).toContain('drc, lvs')
      expect(wrapper.text()).toContain('01:01')
      expect(wrapper.get('.run-progress').attributes('title')).toContain(
        'iteration 5 · HPWL 42',
      )
      vi.advanceTimersByTime(1000)
      await nextTick()
      expect(wrapper.text()).toContain('01:02')
      await wrapper.setProps({ status: undefined })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
    await wrapper.setProps({ status: 'stale', statusDetail: 'Outdated results' })
    expect(wrapper.get('.run-status').text()).toBe('Stale results')
    expect(wrapper.get('.run-status').attributes('title')).toBe('Outdated results')
    await wrapper.get('.run-status').trigger('click')
    expect(wrapper.emitted('action')).toEqual([['refresh']])
  } finally {
    wrapper.unmount()
  }
})

it('opens the source line extracted from a failure diagnostic', async () => {
  const wrapper = mount(JobFailureCard, {
    props: { diagnosis: diagnoseFailure({ message: 'Error on line 42 of rtl/gcd.v' }) },
  })
  try {
    await wrapper.get('button.font-mono-tech').trigger('click')
    expect(wrapper.text()).toContain('Open rtl/gcd.v:42 in Sources')
    expect(wrapper.emitted('open-source')).toEqual([[{ file: 'rtl/gcd.v', line: 42 }]])
  } finally {
    wrapper.unmount()
  }
})

it('blocks preflight errors, emits the Fix target and permits a warning override', async () => {
  const errors = buildPreRunIssues({})
  const wrapper = mount(PreRunPreflightDialog, {
    props: { visible: true, canRun: true, issues: errors },
    global: { stubs },
  })
  try {
    expect(wrapper.get('button.wb-primary').attributes('disabled')).toBeDefined()
    await wrapper.findAll('button')[0].trigger('click')
    expect(wrapper.emitted('fix')?.[0]).toEqual([errors[0]])
    await wrapper.setProps({
      issues: buildPreRunIssues({
        pdk: 'ics55',
        topModule: 'gcd',
        rtlFilelist: 'gcd.f',
        freshness: 'stale',
      }),
    })
    await wrapper.get('button.wb-primary').trigger('click')
    expect(wrapper.emitted('run')).toEqual([[]])
  } finally {
    wrapper.unmount()
  }
})
it('keeps the inclusive end step at or after the start step', async () => {
  const steps = ['Synthesis', 'place', 'sta'].map((id) => ({ id, state: 'not-started' }))
  const wrapper = mount(RunRangeDialog, {
    props: { visible: false, steps },
    global: { stubs },
  })
  try {
    await wrapper.setProps({ visible: true, initial: 'place' })
    const [from, to] = wrapper.findAll('select')
    expect((from.element as HTMLSelectElement).value).toBe('place')
    expect(to.find('option[value="Synthesis"]').attributes('disabled')).toBeDefined()
    await to.setValue('place')
    await from.setValue('sta')
    await wrapper.get('.wb-primary').trigger('click')
    expect(wrapper.emitted('run')).toEqual([['sta', 'sta']])
  } finally {
    wrapper.unmount()
  }
})

function renderStepDrawer(
  overrides: Partial<DashboardFlowStep> = {},
  extraProps: Record<string, unknown> = {},
) {
  const ensureContent = vi.fn(async () => true)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { render: () => null } }],
  })
  const wrapper = mount(StepDetailDrawer, {
    global: { plugins: [createPinia(), router, ToastService] },
    props: {
      step: {
        id: 'place',
        path: 'place',
        label: 'Place',
        status: 'failed',
        runtime: '2 s',
        peakMemoryMb: 128,
        checklist: [],
        checkState: 'blocked',
        thumbnail: null,
        macroPlacementSource: null,
        ...overrides,
      },
      previous: 'preplace',
      next: 'CTS',
      busy: false,
      forkable: false,
      ...extraProps,
      log: {
        activeStepName: 'place',
        error: null,
        executionActive: false,
        loading: false,
        segments: [
          {
            stepName: 'place',
            tool: 'ecc',
            state: 'failed',
            failed: true,
            missing: false,
          },
        ],
        contentByKey: {
          'place\u001fecc': 'Started placement\nERROR invalid density\nERROR overflow\n',
        },
        ensureContent,
      },
    },
  })
  return { wrapper, ensureContent }
}

it('keeps step details non-modal and supports keyboard navigation and log filtering', async () => {
  const { wrapper, ensureContent } = renderStepDrawer()
  try {
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
    expect(ensureContent).toHaveBeenCalledOnce()
    await wrapper.get('aside').trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.emitted('select')).toEqual([['CTS']])
    await wrapper.get('select').setValue('true')
    expect(wrapper.get('pre').text()).not.toContain('Started placement')
    await wrapper.get('input').setValue('density')
    expect(wrapper.get('pre').text()).toBe('ERROR invalid density')
    await wrapper.get('aside').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('close')).toEqual([[]])
  } finally {
    wrapper.unmount()
  }
})

it('dismisses step actions on Escape or step change and preserves the inspector', async () => {
  const { wrapper } = renderStepDrawer({}, { busy: true, forkable: true })
  try {
    const trigger = wrapper.get('button[aria-label="Step actions"]')
    await trigger.trigger('click')
    expect(wrapper.get('.inspector-actions button').attributes('disabled')).toBeDefined()
    await trigger.trigger('keydown', { key: 'Escape' })
    expect(trigger.attributes('aria-expanded')).toBe('false')
    expect(wrapper.emitted('close')).toBeUndefined()
    await trigger.trigger('click')
    await wrapper.setProps({ step: { ...wrapper.props('step'), id: 'sta' } })
    expect(wrapper.find('.inspector-actions').exists()).toBe(false)
  } finally {
    wrapper.unmount()
  }
})

it('normalizes step log text before rendering and keyword filtering', async () => {
  const { wrapper } = renderStepDrawer()
  try {
    await wrapper.setProps({
      log: {
        ...wrapper.props('log'),
        contentByKey: {
          'place\u001fecc': '\u001b[1;34mInfo\u001b[0m started\r\nERROR overflow',
        },
      },
    })
    expect(wrapper.get('pre.wb-log').element.textContent).toBe(
      'Info started\nERROR overflow',
    )
    await wrapper.get('input').setValue('info started')
    expect(wrapper.get('pre.wb-log').element.textContent).toBe('Info started')
  } finally {
    wrapper.unmount()
  }
})

it('keeps saved values in Metrics and resets its search when switching nodes', async () => {
  const { locale, setLocale } = useI18n()
  const saved = locale.value
  const measurements: StepMeasurements = {
    metrics: ['runtime_seconds', 'peak_memory_mb'].map((id, index) => ({
      id,
      display_name: id,
      value: index ? 128 : 2,
      unit: index ? 'MB' : 's',
      analysis_group: 'runtime',
      category: 'runtime',
      confidence: 'high',
      corner: null,
      direction: 'lower_is_better',
      project_role: 'trend',
      rating: { gate: false, score: false, trend: true },
      scope: 'place_execution',
      step_role: 'secondary',
      source: {},
    })),
    tables: [],
    status: 'ready',
  }
  const mock = vi.spyOn(stepMetrics, 'useWorkbenchStepMetrics').mockReturnValue({
    measurements: ref(measurements),
    stale: computed(() => undefined),
    retry: vi.fn(),
    contextId: computed(() => 'a'),
  })
  const { wrapper } = renderStepDrawer()
  try {
    expect(wrapper.find('.snapshot-metrics').exists()).toBe(false)
    expect(wrapper.get('.inspector-header').text()).toContain('Duration')
    setLocale('zh-CN')
    await nextTick()
    const tab = wrapper.findAll('[role=tab]')[1]!
    expect(tab.text()).toContain('指标')
    expect(tab.text()).toContain('2')
    expect(mock.mock.calls[0]![0]()).toBeUndefined()
    await tab.trigger('click')
    expect(mock.mock.calls[0]![0]()).toBe('place')
    expect(wrapper.get('.inspector-header').text()).not.toContain('耗时')
    expect(wrapper.get('.step-metrics').text()).toContain('峰值内存')
    await wrapper.get('.step-metrics input').setValue('runtime')
    expect(wrapper.findAll('.step-metrics .metric-row')).toHaveLength(1)
    await wrapper.setProps({ step: { ...wrapper.props('step'), id: 'sta' } })
    expect(wrapper.findAll('.step-metrics .metric-row')).toHaveLength(2)
  } finally {
    wrapper.unmount()
    mock.mockRestore()
    setLocale(saved)
  }
})

it('switches inspector tabs and browses, filters and refreshes reports for the selected step', async () => {
  const selectedPath = ref('')
  const content = ref('')
  const refresh = vi.fn(async () => undefined)
  const selectReport = vi.fn(async (file: reportsBrowser.StepReportFile) => {
    selectedPath.value = file.path
    content.value = 'Placement report preview'
  })
  const reports = vi
    .spyOn(reportsBrowser, 'useStepReportsBrowser')
    .mockImplementation((id) => ({
      files: computed(() => [
        { label: `report/summary/${id.value}.rpt`, path: `/${id.value}.rpt` },
      ]),
      selectedPath,
      content,
      error: ref(''),
      contentError: ref(''),
      loading: ref(false),
      contentLoading: ref(false),
      truncated: ref(false),
      refresh,
      selectReport,
    }))
  const { wrapper } = renderStepDrawer()
  try {
    const [log, metricsTab, reportsTab, checklist] = wrapper.findAll('[role="tab"]')
    expect(log!.attributes('aria-selected')).toBe('true')
    expect(metricsTab!.text()).toBe('Metrics')
    expect(reports.mock.calls[0]![0].value).toBe('')
    expect(reportsTab!.text()).toBe('Reports')
    await reportsTab!.trigger('click')
    expect(reports.mock.calls[0]![0].value).toBe('place')
    expect(reportsTab!.text()).toContain('1')
    expect(reportsTab!.attributes('aria-selected')).toBe('true')
    expect(wrapper.find('.wb-log').exists()).toBe(false)
    await wrapper.get('button[aria-label="Refresh reports"]').trigger('click')
    expect(refresh).toHaveBeenCalledOnce()
    const search = wrapper.get('input[aria-label="Search reports"]')
    await search.setValue('absent')
    expect(wrapper.text()).toContain('No reports match the search.')
    await search.setValue('place')
    await wrapper.get('button[title="summary/place.rpt"]').trigger('click')
    expect(selectReport).toHaveBeenCalledWith({
      label: 'report/summary/place.rpt',
      path: '/place.rpt',
    })
    expect(wrapper.get('pre[aria-label="Report preview"]').text()).toBe(
      'Placement report preview',
    )
    expect(wrapper.text()).toContain('Copy path')
    await wrapper.setProps({
      step: { ...wrapper.props('step'), id: 'sta', label: 'STA' },
    })
    expect(reportsTab!.attributes('aria-selected')).toBe('true')
    await wrapper.get('input[aria-label="Search reports"]').setValue('sta')
    expect(wrapper.get('button[title="summary/sta.rpt"]').text()).toBe('sta.rpt')
    await checklist!.trigger('click')
    expect(wrapper.text()).toContain('No checklist detail is available for this step.')
    await log!.trigger('click')
    expect(wrapper.find('select').exists()).toBe(true)
  } finally {
    wrapper.unmount()
    reports.mockRestore()
  }
})

it('keeps the layout thumbnail visible with checklist findings and expandable evidence', async () => {
  const expandedFindingId = ref<string | null>(null)
  const evidence = vi.spyOn(checklistEvidence, 'useChecklistEvidence').mockReturnValue({
    expandedFindingId,
    evidenceState: () => ({ status: 'ready', text: '{"actual_density": 0.89}' }),
    toggleFinding: async (id) => {
      expandedFindingId.value = expandedFindingId.value === id ? null : id
    },
  })
  const { wrapper } = renderStepDrawer({
    thumbnail: {
      id: 'place-layout',
      step: 'place',
      label: 'Place',
      kind: 'layout',
      url: 'blob:place',
      hasGeometry: true,
      availability: 'available',
      reason: null,
    },
    checklist: [
      {
        id: 'density',
        step: 'place',
        category: 'Placement',
        state: 'fail',
        blocked: true,
        title: 'Density limit',
        summary: 'Placement exceeded the target density.',
      },
    ],
  })
  try {
    const thumbnail = wrapper.get('button[aria-label="Open Place layout"]')
    expect(thumbnail.get('img').attributes('src')).toBe('blob:place')
    await thumbnail.trigger('click')
    expect(wrapper.emitted('viewer')).toEqual([[]])
    const checklist = wrapper
      .findAll('[role="tab"]')
      .find((tab) => tab.text().startsWith('Checklist'))!
    expect(checklist.text()).toContain('Blocked · 1')
    await checklist.trigger('click')
    expect(wrapper.find('button[aria-label="Open Place layout"]').exists()).toBe(true)
    const finding = wrapper.get('.checklist-finding')
    expect(finding.text()).toContain('Density limit')
    expect(finding.text()).toContain('Placement exceeded the target density.')
    expect(finding.get('[data-tone="danger"]').text()).toBe('failed')
    const disclosure = finding.get('button')
    expect(disclosure.text()).toBe('View evidence')
    await disclosure.trigger('click')
    expect(disclosure.text()).toBe('Hide evidence')
    expect(finding.get('dl').text()).toMatch(/Actual density\s*0\.89/)
    await disclosure.trigger('click')
    expect(finding.find('dl').exists()).toBe(false)
  } finally {
    wrapper.unmount()
    evidence.mockRestore()
  }
})

it('opens the saved step layout in Chip Viewer and closes the actions menu', async () => {
  const { wrapper } = renderStepDrawer({
    thumbnail: {
      id: 'route-layout',
      step: 'route',
      label: 'Route',
      kind: 'layout',
      url: 'blob:route',
      hasGeometry: true,
      availability: 'available',
      reason: null,
    },
  })
  try {
    const trigger = wrapper.get('button[aria-label="Step actions"]')
    expect(wrapper.find('.inspector-actions').exists()).toBe(false)
    await trigger.trigger('click')
    const menu = wrapper.get('.inspector-actions')
    const viewer = menu
      .findAll('button')
      .find((button) => button.text() === 'Open Chip Viewer')
    await viewer!.trigger('click')
    expect(trigger.attributes('aria-expanded')).toBe('false')
    expect(wrapper.emitted('viewer')).toEqual([[]])
  } finally {
    wrapper.unmount()
  }
})

it.each([
  ['routing', 'Edit routes'],
  ['filler', 'Edit routes'],
  ['post_floorplan', 'Edit PDN'],
])('opens the saved %s layout for editing from the inspector', async (id, action) => {
  const { wrapper } = renderStepDrawer({
    id,
    status: 'succeeded',
    thumbnail: {
      id,
      step: id,
      label: id,
      kind: 'layout',
      url: null,
      hasGeometry: true,
      availability: 'available',
      reason: null,
    },
  })
  try {
    await wrapper.get('button[aria-label="Step actions"]').trigger('click')
    const button = wrapper
      .findAll('.inspector-actions button')
      .find((item) => item.text() === action)
    await button!.trigger('click')
    expect(wrapper.emitted('editRoutes')).toEqual([[id]])
    expect(wrapper.find('.inspector-actions').exists()).toBe(false)
  } finally {
    wrapper.unmount()
  }
})

it('opens the unified viewer for a macro placement source', async () => {
  const { wrapper } = renderStepDrawer({
    id: 'macro_placement',
    path: 'macroPlacement',
    label: 'Macro Placement',
    status: 'failed',
    macroPlacementSource: {
      id: 'pre-floorplan-layout',
      step: 'pre_floorplan',
      label: 'Pre-floorplan',
      kind: 'layout',
      url: null,
      hasGeometry: true,
      availability: 'available',
      reason: null,
    },
  })
  try {
    await wrapper.get('button[aria-label="Step actions"]').trigger('click')
    const editBtn = wrapper
      .findAll('.inspector-actions button')
      .filter((btn) => btn.text() === 'Open Chip Viewer')
    expect(editBtn).toHaveLength(1)
    await editBtn[0]!.trigger('click')
    expect(wrapper.emitted('viewer')).toEqual([[]])
  } finally {
    wrapper.unmount()
  }
})

it('shows an Open GDS button without a GDS thumbnail on the Harden drawer', async () => {
  const { wrapper } = renderStepDrawer(
    {
      id: 'harden',
      path: 'harden',
      label: 'Harden',
      status: 'succeeded',
      thumbnail: {
        id: 'harden-layout',
        step: 'harden',
        label: 'Harden',
        kind: 'layout',
        url: 'data:image/png;base64,abc',
        hasGeometry: true,
        availability: 'available',
        reason: null,
      },
    },
    { hardenGdsPath: '/proj/ws/21_harden_ecc/output/gcd_harden.gds' },
  )
  try {
    const gdsBtn = wrapper.get('button.gds-open-button')
    expect(gdsBtn.text()).toContain('Open GDS')
    expect(gdsBtn.find('img').exists()).toBe(false)
    expect(gdsBtn.attributes('disabled')).toBeUndefined()
    await gdsBtn.trigger('click')
    expect(wrapper.emitted('openGds')).toEqual([[]])
  } finally {
    wrapper.unmount()
  }
})

it('directs the manual placement gate back to Studio to resume after saving', () => {
  const copy = (lang: 0 | 1) =>
    localizeDiagnostic(
      'macro.manual_placement_required',
      undefined,
      undefined,
      undefined,
      (en, zh) => [en, zh][lang]!,
    ).suggestion
  expect(copy(0)).toContain('Save, close the viewer, then select Resume in Studio')
  expect(copy(1)).toContain('保存并关闭窗口后，回到 Studio 点击「继续运行」')
})

it('shows actionable structured context and routes the primary ECC action', async () => {
  const diagnosis = diagnoseFailure({
    persistedFailure: {
      kind: 'gate_blocked',
      code: 'macro.manual_placement_required',
      summary: 'Gate',
      message: 'Gate',
      substage: 'check',
      blocked_steps: ['placement'],
      actions: [
        {
          id: 'open_macro_editor',
          label_key: 'diagnostic.action.open_macro_editor',
          tier: 'guided',
          label_fallback: 'Place',
          ui_target: 'chip_viewer.macro_placement',
          cli_command: 'ecc chipview --step macro_placement',
        },
      ],
    },
  })
  const wrapper = mount(JobFailureCard, { props: { diagnosis } })
  expect(wrapper.text()).toContain('Confirmed')
  expect(wrapper.text()).toContain('Cause · Macro placement')
  expect(wrapper.text()).toContain('Affected steps · Placement')
  expect(wrapper.text()).toContain('Copy CLI command')
  await wrapper.get('button.wb-primary').trigger('click')
  expect(wrapper.emitted('fix')).toEqual([['open_macros']])
  wrapper.unmount()
})

it('exposes the fork preview, bundle export and agent handoff independently', async () => {
  const diagnosis = diagnoseFailure({ message: 'Placement failed', step: 'placement' })
  const action = {
    id: 'fork_candidate',
    tier: 'decision' as const,
    label_key: 'diagnostic.action.fork_candidate',
    label_fallback: 'Fork candidate',
    ui_target: 'agent',
    prefer_fork: true,
    params: { from_step: 'placement' },
  }
  const wrapper = mount(JobFailureCard, {
    props: { diagnosis: { ...diagnosis, confidence: 'confirmed', actions: [action] } },
  })
  try {
    await wrapper.get('button.wb-primary').trigger('click')
    expect(wrapper.emitted('jump')?.[0]?.[0]).toMatchObject({ step: 'placement', action })
    for (const [label, event] of [
      ['Export Bundle', 'bundle'],
      ['Ask Copilot', 'agent'],
    ] as const) {
      await wrapper
        .findAll('button')
        .find((button) => button.text() === label)!
        .trigger('click')
      expect(wrapper.emitted(event)).toHaveLength(1)
    }
    await wrapper.setProps({
      diagnosis: { ...diagnosis, confidence: 'confirmed', actions: [] },
    })
    expect(wrapper.text()).not.toContain('Ask Copilot')
  } finally {
    wrapper.unmount()
  }
})

it('shows accurate AI autopilot entry labels and tooltips for idle, resumable, running and active states', async () => {
  const wrapper = mount(WorkspaceWorkbenchHeader, {
    global: headerGlobal,
    props: { ...headerProps },
  })
  try {
    const controls = wrapper.get('.workbench-ai-controls')
    expect(controls.attributes('role')).toBe('group')
    expect(controls.attributes('aria-label')).toBe('AI Autopilot')
    expect(wrapper.get('.identity').text()).not.toContain('AI Autopilot')
    const entry = () => wrapper.get('.ai-autopilot-entry')
    expect(entry().text().trim()).toBe('AI Autopilot tapeout')
    expect(entry().attributes('title')).toBe(
      'Open AI Autopilot (estimate → implementation → repair → signoff)',
    )
    await entry().trigger('click')
    expect(wrapper.emitted('autopilot')).toEqual([[]])

    await wrapper.setProps({ resumable: true })
    expect(entry().text().trim()).toBe('AI Autopilot')
    expect(entry().attributes('title')).toBe(
      'Open AI Autopilot to resume or start a new session',
    )
    await wrapper.setProps({ resumable: false, status: 'failed' })
    expect(entry().text().trim()).toBe('AI Autopilot')

    await wrapper.setProps({ status: 'running' })
    expect(entry().text().trim()).toBe('Hand over to AI')
    expect(entry().attributes('title')).toBe(
      'Manual flow running. Open AI Autopilot to take over without interrupting or restarting it.',
    )
    expect(entry().classes()).toContain('wb-warn')

    await wrapper.setProps({
      status: 'running',
      activeAutopilot: { sessionId: 'ap-1', status: 'repairing' },
    })
    expect(entry().text()).toMatch(/AI Autopilot running\s+·\s+Repairing/)
    expect(entry().attributes('title')).toBe('View AI Autopilot progress')
    expect(entry().find('.ai-status-dot').exists()).toBe(true)
    expect(entry().classes()).toContain('wb-good')
  } finally {
    wrapper.unmount()
  }
})

it.each([true, false])(
  'places AI tools immediately before Run Full Flow in guided mode %s',
  async (guided) => {
    const wrapper = mount(WorkspaceWorkbenchHeader, {
      global: headerGlobal,
      props: {
        name: 'Demo',
        items: [],
        busy: false,
        guided,
        rangeAvailable: true,
        resumable: false,
        viewerAvailable: false,
        score: workbenchSpecScorecard(undefined, {}),
        specPanelOpen: false,
        closureRecommended: true,
      },
    })
    try {
      const entry = wrapper.get('.ai-tools-entry')
      expect(entry.isVisible()).toBe(true)
      expect(entry.element.nextElementSibling).toBe(
        wrapper.get('.flow-run-start-button').element,
      )
      expect(entry.text()).toMatch(/AI tuning and convergence\s+· Suggested convergence/)
      expect(wrapper.find('.ai-autopilot-entry').exists()).toBe(!guided)
      expect(wrapper.get('.workbench-more').text()).not.toContain('RTL 快速评估')
      await wrapper.setProps({
        activeTuning: { sessionId: 'tune-42', status: 'awaiting_approval' },
      })
      expect(entry.text()).toContain('Pending approval')
      await entry.trigger('click')
      expect(wrapper.emitted('aiTools')).toEqual([[]])
    } finally {
      wrapper.unmount()
    }
  },
)

it('shows partial GDS despite Filler success and explains the actual Harden gate', () => {
  const filler = renderStepDrawer({
    id: 'filler',
    path: 'filler',
    label: 'Filler',
    status: 'succeeded',
    checklist: [
      {
        id: 'quality.gds.macro_complete',
        step: 'filler',
        category: 'quality_gate',
        title: 'GDS',
        summary: 'SRAM_A × 2',
        state: 'failed',
        blocked: true,
      },
    ],
  }).wrapper
  expect(filler.get('[role=alert]').text()).toContain('Not foundry tapeout GDS')
  expect(filler.get('[role=alert]').text()).toContain('SRAM_A × 2')
  filler.unmount()
  const harden = renderStepDrawer(
    {
      id: 'harden',
      path: 'harden',
      label: 'Harden',
      status: 'queued',
      failure: {
        kind: 'gate_blocked',
        summary: 'blocked by the checklist of sta',
        message: 'setup',
        code: 'checklist.prerequisite_blocked',
        cause_step: 'sta',
      },
    },
    { blockedBy: { stepId: 'sta', label: 'STA' } },
  ).wrapper
  expect(harden.text()).toContain('Blocked by STA checklist')
  expect(harden.text()).not.toContain('did not complete')
  expect(harden.text()).not.toContain('Queued')
  harden.unmount()
})

it('shows main, secondary and generated clocks in the clock inspector', () => {
  const w = mount(ClockOverrideDialog, {
    global: { stubs },
    props: {
      constraint: { file: 'design.sdc', periodNs: 10 },
      loading: false,
      sourcesAvailable: true,
      sweepAvailable: false,
      rawContent:
        'create_clock -name core_clk -period 10\ncreate_clock -name jtag_tck -period 100\ncreate_generated_clock -name SPI_SCK -divide_by 2',
    },
  })
  for (const name of ['core_clk', 'jtag_tck', 'SPI_SCK', 'Generated'])
    expect(w.text()).toContain(name)
  w.unmount()
})
