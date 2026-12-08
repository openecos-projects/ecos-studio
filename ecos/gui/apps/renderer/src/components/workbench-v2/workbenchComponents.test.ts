// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import ToastService from 'primevue/toastservice'
import { expect, it, vi } from 'vitest'
import { computed, nextTick, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useI18n } from '@/i18n'
import * as reportsBrowser from '@/composables/useStepReportsBrowser'
import * as checklistEvidence from '@/composables/useChecklistEvidence'
import type { DashboardFlowStep } from '@/components/workspace-dashboard/flowDashboardData'
import ReplayControl from '@/components/workbench/ReplayControl.vue'
import PreRunPreflightDialog from './PreRunPreflightDialog.vue'
import RuleLayerMatrix from './RuleLayerMatrix.vue'
import RunRangeDialog from './RunRangeDialog.vue'
import ClockOverrideDialog from './ClockOverrideDialog.vue'
import WorkspaceWorkbenchHeader from './WorkspaceWorkbenchHeader.vue'
import LayoutSelectionBar from './LayoutSelectionBar.vue'
import WorkspaceStatusBanners from './WorkspaceStatusBanners.vue'
import JobFailureCard from './JobFailureCard.vue'
import LayoutFloorplanHub from './LayoutFloorplanHub.vue'
import PpaRecipeBar from './PpaRecipeBar.vue'
import WorkbenchRunHistory from './WorkbenchRunHistory.vue'
import StepDetailDrawer from './StepDetailDrawer.vue'
import { diagnoseFailure } from './failureDiagnosis'
import { buildWorkspaceJourney } from './workspaceJourney'
import { workbenchSpecScorecard } from './workbenchSpecScorecard'
import { buildPreRunIssues } from './preRunChecks'
import { buildCliRunCommand } from './useWorkbenchRuns'
const stubs = {
  Dialog: {
    props: ['visible'],
    template: '<section v-if="visible" role="dialog"><slot /></section>',
  },
}
const headerGlobal = { stubs: { ReplayControl: true } }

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

it('shows long thumbnail labels in tooltips and renders congestion rows only when available', async () => {
  const step = 'timing_optimization'
  const wrapper = mount(LayoutFloorplanHub, {
    props: {
      thumbnails: [
        {
          id: step,
          step,
          label: 'Timing Optimization',
          kind: 'layout',
          availability: 'available',
          hasGeometry: true,
          reason: null,
          url: null,
        },
      ],
      waiting: false,
      busy: false,
      projectBaseline: false,
      metrics: { overflow: 0 },
    },
  })
  try {
    expect(wrapper.get(`.thumb [title="${step}"]`).text()).toBe(step)
    expect(wrapper.text()).toContain('No congestion hotspots reported.')
    expect(wrapper.find('table').exists()).toBe(false)

    await wrapper.setProps({
      insights: {
        trends: [],
        composition: [],
        drc: { totalCount: null, hotspots: [], reportedCount: 0, truncated: false },
        sta: null,
        congestion: [
          {
            stepId: step,
            mapKind: 'egr',
            direction: 'union',
            max: 1,
            total: 2,
            hotspotCount: 1,
          },
        ],
      },
    })
    expect(wrapper.get('thead th').text()).toBe('Step')
    expect(wrapper.text()).not.toContain('No congestion hotspots reported.')
    await wrapper.get('tbody button').trigger('click')
    expect(wrapper.emitted('congestion')).toEqual([[step, 'egr', 'union']])
  } finally {
    wrapper.unmount()
  }
})

const floorplanDb = (width: number, macros = 0) =>
  JSON.stringify({
    'Design Layout': {
      die_bounding_width: width,
      die_bounding_height: 50,
      die_area: width * 50,
      core_bounding_width: width - 20,
      core_bounding_height: 40,
      core_usage: 0.35,
      design_dbu: 1000,
    },
    'Design Statis': {
      num_instances: 20,
      num_iopins: 4,
      num_nets: 12,
      num_layers_routing: 7,
      num_pdn: 2,
    },
    Instances: { macros: { num: macros } },
  })

function mountFloorplan() {
  return mount(LayoutFloorplanHub, {
    props: {
      workspacePath: '/workspace',
      thumbnails: [],
      waiting: false,
      busy: false,
      projectBaseline: false,
      metrics: {},
    },
  })
}

it('uses the post-floorplan report and draws proportional, actionable macro footprints', async () => {
  const readOptionalProjectTextFile = vi.fn(async (path: string) => {
    if (path.endsWith('post_floorplan.db.json')) return floorplanDb(100, 2)
    if (path.endsWith('macro_location.json'))
      return JSON.stringify([
        { name: 'ram0', x: 20, y: 10, width: 30, height: 15, orient: 'MY' },
        { name: 'ram1', x: 90, y: 30, orient: 'N' },
      ])
    return null
  })
  vi.stubGlobal('ecosDesktop', { workspace: { readOptionalProjectTextFile } })
  const wrapper = mountFloorplan()
  try {
    await flushPromises()
    expect(readOptionalProjectTextFile.mock.calls.map(([path]) => path)).toEqual([
      '/workspace/04_post_floorplan_ecc/feature/post_floorplan.db.json',
      '/workspace/config/macro_location.tcl',
      '/workspace/config/macro_location.json',
    ])
    expect(wrapper.get('.geometry-kpis').text()).toContain('100 × 50 µm')
    expect(wrapper.get('.geometry-kpis').text()).toContain('35%')
    expect(wrapper.get('.geometry-kpis').text()).toContain('20 / 4 / 12')
    const die = wrapper.get('.die-outline')
    const core = wrapper.get('.core-outline')
    expect(Number(die.attributes('width')) / Number(die.attributes('height'))).toBe(2)
    expect(Number(core.attributes('width')) / Number(die.attributes('width'))).toBe(0.8)
    const rect = wrapper.get('.macro-mark rect')
    expect(Number(rect.attributes('width')) / Number(die.attributes('width'))).toBe(0.3)
    expect(Number(rect.attributes('y'))).toBeCloseTo(
      Number(die.attributes('y')) + Number(die.attributes('height')) / 2,
    )
    expect(wrapper.get('tbody').text()).toContain('ram020 / 10MYLocate in Chip Viewer')
    expect(wrapper.findAll('tbody tr')).toHaveLength(2)
    await wrapper.setProps({
      thumbnails: [
        {
          id: 'place',
          step: 'place',
          label: 'Place',
          kind: 'layout',
          availability: 'available',
          hasGeometry: true,
          reason: null,
          url: null,
        },
      ],
    })
    await wrapper.findAll('.macro-mark')[0].trigger('keydown', { key: 'Enter' })
    await wrapper.findAll('tbody button')[1].trigger('click')
    expect(wrapper.emitted('locate-macro')).toEqual([
      [{ name: 'ram0', bbox: [20000, 10000, 50000, 25000] }],
      [{ name: 'ram1' }],
    ])

    await wrapper.setProps({ busy: true })
    expect(wrapper.get('tbody button').attributes('disabled')).toBeDefined()
    await wrapper.get('.macro-mark').trigger('click')
    expect(wrapper.emitted('locate-macro')).toHaveLength(2)
  } finally {
    wrapper.unmount()
    vi.unstubAllGlobals()
  }
})

it('falls back to pre-floorplan, then refreshes to an indexed post-floorplan report', async () => {
  const indexed = '/workspace/custom-post/feature/postFloorplan.db.json'
  const getIndex = vi
    .fn()
    .mockRejectedValueOnce(new Error('index unavailable'))
    .mockResolvedValue({
      root: '/workspace',
      flow: {
        steps: [
          {
            name: 'postFloorplan',
            resources: { feature: { db: { exists: true, path: indexed } } },
          },
        ],
      },
    })
  const readOptionalProjectTextFile = vi.fn(async (path: string) => {
    if (path.includes('04_post')) return '{incomplete'
    if (path.endsWith('pre_floorplan.db.json')) return floorplanDb(80)
    return path === indexed ? floorplanDb(100) : null
  })
  vi.stubGlobal('ecosDesktop', {
    workspace: { readOptionalProjectTextFile },
    workspaceResources: { getIndex },
  })
  const wrapper = mountFloorplan()
  try {
    await flushPromises()
    expect(wrapper.get('.geometry-kpis').text()).toContain('80 × 50 µm')
    expect(wrapper.get('.geometry-note').text()).toBe('0 macros · standard-cell design')
    expect(wrapper.find('table').exists()).toBe(false)
    await wrapper.setProps({ floorplanState: 'postFloorplan:succeeded' })
    await flushPromises()
    expect(wrapper.get('.geometry-kpis').text()).toContain('100 × 50 µm')
    expect(readOptionalProjectTextFile).toHaveBeenCalledWith(indexed)
  } finally {
    wrapper.unmount()
    vi.unstubAllGlobals()
  }
})

it('keeps the geometry note quiet and drops late reads after switching workspaces', async () => {
  let finish!: (text: string) => void
  const readOptionalProjectTextFile = vi.fn((path: string) =>
    path.startsWith('/workspace/')
      ? new Promise<string>((resolve) => {
          finish = resolve
        })
      : Promise.resolve(null),
  )
  vi.stubGlobal('ecosDesktop', { workspace: { readOptionalProjectTextFile } })
  const wrapper = mountFloorplan()
  try {
    expect(wrapper.get('.geometry-note').text()).toBe(
      'Geometry will appear after floorplanning.',
    )
    await wrapper.setProps({ workspacePath: '/other' })
    finish(floorplanDb(100))
    await flushPromises()
    expect(wrapper.find('.geometry-kpis').exists()).toBe(false)
    expect(wrapper.get('.geometry-note').text()).toBe(
      'Geometry will appear after floorplanning.',
    )
  } finally {
    wrapper.unmount()
    vi.unstubAllGlobals()
  }
})

it('compares against the baseline pre-floorplan report and overlays its die to scale', async () => {
  const readOptionalProjectTextFile = vi.fn(async (path: string) => {
    if (path.includes('/baseline/') && path.includes('04_post'))
      throw new Error('missing')
    if (path.startsWith('/baseline/') && path.endsWith('pre_floorplan.db.json'))
      return floorplanDb(80, 1)
        .replace('0.35', '0.33')
        .replace('"num_instances":20', '"num_instances":18')
    return path.endsWith('post_floorplan.db.json') && path.startsWith('/workspace/')
      ? floorplanDb(100, 2)
      : null
  })
  vi.stubGlobal('ecosDesktop', { workspace: { readOptionalProjectTextFile } })
  const wrapper = mountFloorplan()
  try {
    await wrapper.setProps({
      baselineWorkspacePath: '/baseline/./',
      baselineLabel: 'control',
    })
    await flushPromises()
    expect(wrapper.get('.baseline-pill').text()).toBe('vs control')
    expect(wrapper.get('[data-metric="die-area"]').text()).toMatch(
      /Die Area \+1.?000 µm² \(\+25%\)/,
    )
    expect(wrapper.get('[data-metric="core-util"]').text()).toBe('Core Util +2 pp')
    expect(wrapper.get('[data-metric="instances"]').text()).toBe('Instances +2')
    expect(wrapper.get('[data-metric="macros"]').text()).toBe('+1')
    const die = wrapper.get('.die-outline')
    const baseline = wrapper.get('.baseline-die-outline')
    expect(baseline.get('title').text()).toBe('Baseline Die outline')
    expect(Number(baseline.attributes('width')) / Number(die.attributes('width'))).toBe(
      0.8,
    )

    readOptionalProjectTextFile.mockClear()
    await wrapper.setProps({ baselineWorkspacePath: '/workspace/reports/..' })
    await flushPromises()
    expect(wrapper.find('.baseline-pill').exists()).toBe(false)
    expect(wrapper.find('.baseline-die-outline').exists()).toBe(false)
    expect(readOptionalProjectTextFile).not.toHaveBeenCalled()
  } finally {
    wrapper.unmount()
    vi.unstubAllGlobals()
  }
})

it('hydrates the macro editor, previews live edits, and saves through the workspace command', async () => {
  const stepConfiguration = vi.fn().mockResolvedValue({
    status: 'available',
    parameters: [
      {
        param: 'macro.placements',
        value: [{ instance: 'ram', x: 2, y: 3, orientation: 'MY' }],
      },
    ],
  })
  const execute = vi.fn().mockResolvedValue({ workspaceRevision: 10 })
  const readOptionalProjectTextFile = vi.fn(async (path: string) => {
    if (path.endsWith('post_floorplan.db.json')) return floorplanDb(100, 1)
    if (path.endsWith('macro_location.json')) {
      return JSON.stringify([
        { name: 'ram', x: 1, y: 1, width: 10, height: 5, orient: 'R0' },
      ])
    }
    return null
  })
  vi.stubGlobal('ecosDesktop', {
    workspace: { readOptionalProjectTextFile },
    runtime: { workspace: { stepConfiguration } },
    productCommands: { execute },
  })
  const wrapper = mountFloorplan()
  try {
    await wrapper.setProps({ workspaceHandle: 'handle', revision: 9, busy: true })
    await flushPromises()
    expect(stepConfiguration).toHaveBeenCalledWith({
      workspaceHandle: 'handle',
      step: 'macro_placement',
      designTool: 'backend',
    })
    expect(wrapper.get('.macro-toggle').attributes('disabled')).toBeDefined()
    await wrapper.setProps({ busy: false })
    expect(wrapper.get('.macro-toggle').text()).toBe('Edit Macros')
    await wrapper.get('.macro-toggle').trigger('click')
    expect(wrapper.get('.macro-preview').text()).toBe('placeInstance ram 2 3 MY')
    const rect = () => wrapper.get('.macro-mark rect')
    const initialX = Number(rect().attributes('x'))
    const initialY = Number(rect().attributes('y'))
    await wrapper.get('input[aria-label="X (µm) · 1"]').setValue('12.5')
    await wrapper.get('input[aria-label="Y (µm) · 1"]').setValue('6')
    await wrapper.get('select[aria-label="Orientation 1"]').setValue('R90')
    expect(Number(rect().attributes('x'))).toBeGreaterThan(initialX)
    expect(Number(rect().attributes('y'))).toBeLessThan(initialY)
    expect(wrapper.get('.macro-preview').text()).toBe('placeInstance ram 12.5 6 R90')

    await wrapper
      .findAll('.macro-editor button')
      .find((button) => button.text() === 'Add Macro')!
      .trigger('click')
    expect(
      wrapper.get('.macro-editor button[type="submit"]').attributes('disabled'),
    ).toBeDefined()
    expect(wrapper.get('.macro-messages').text()).toContain(
      'Row 2 requires an instance name.',
    )
    await wrapper.get('[aria-label="Remove 2"]').trigger('click')
    await wrapper.get('.macro-editor').trigger('submit')
    await flushPromises()
    expect(execute).toHaveBeenCalledExactlyOnceWith({
      command: 'workspace.updateStepConfiguration',
      payload: {
        commandId: expect.any(String),
        workspaceHandle: 'handle',
        expectedWorkspaceRevision: 9,
        stepId: 'macro_placement',
        parameters: {
          'macro.placements': [{ instance: 'ram', x: 12.5, y: 6, orientation: 'R90' }],
        },
      },
    })
    expect(wrapper.emitted('saved-macros')).toEqual([[1]])
    expect(wrapper.find('.macro-editor').exists()).toBe(false)
    expect(wrapper.get('tbody').text()).toContain('12.5 / 6')
  } finally {
    wrapper.unmount()
    vi.unstubAllGlobals()
  }
})

it('keeps a macro draft and displays a revision conflict after a failed save', async () => {
  const execute = vi.fn().mockRejectedValue(new Error('Workspace revision conflict'))
  vi.stubGlobal('ecosDesktop', {
    workspace: { readOptionalProjectTextFile: async () => floorplanDb(100) },
    productCommands: { execute },
  })
  const wrapper = mountFloorplan()
  try {
    await wrapper.setProps({ workspaceHandle: 'handle', revision: 1 })
    await flushPromises()
    await wrapper.get('.macro-toggle').trigger('click')
    await wrapper.get('.macro-editor button[type="button"]').trigger('click')
    await wrapper.get('input[aria-label="Instance 1"]').setValue('ram')
    await wrapper.get('input[aria-label="X (µm) · 1"]').setValue('110')
    await wrapper.get('input[aria-label="Y (µm) · 1"]').setValue('0')
    expect(wrapper.get('.macro-messages').text()).toContain('outside the die bounds')
    expect(
      wrapper.get('.macro-editor button[type="submit"]').attributes('disabled'),
    ).toBeUndefined()
    await wrapper.get('.macro-editor').trigger('submit')
    await flushPromises()
    expect(wrapper.get('.macro-editor [role="alert"]').text()).toBe(
      'Workspace revision conflict',
    )
    expect(wrapper.get('.macro-preview').text()).toBe('placeInstance ram 110 0 R0')
    expect(wrapper.emitted('saved-macros')).toBeUndefined()
  } finally {
    wrapper.unmount()
    vi.unstubAllGlobals()
  }
})

it('can hide empty run history while retaining snapshots and run rows', async () => {
  const wrapper = mount(WorkbenchRunHistory, { props: { runs: [] } })
  try {
    expect(wrapper.get('.wb-muted').text()).toBe('No results available.')
    await wrapper.setProps({ hideWhenEmpty: true, snapshots: [] })
    expect(wrapper.find('section').exists()).toBe(false)
    await wrapper.setProps({
      snapshots: [
        {
          id: 'snapshot',
          workspaceId: 'gcd',
          createdAt: '2026-12-05T00:00:00Z',
          label: 'Placement tuning',
          sets: ['place.target_density=0.7'],
        },
      ],
    })
    expect(wrapper.get('summary').text()).toContain('Placement tuning')

    await wrapper.setProps({
      snapshots: [],
      runs: [
        {
          operationId: 'run',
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
          workspaceId: 'gcd',
        },
      ],
    })
    expect(wrapper.get('tbody tr').text()).toContain('sta')
  } finally {
    wrapper.unmount()
  }
})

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
    await wrapper.get('[title="Inspect clock & SDC timing constraint"]').trigger('click')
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
      'Run Full Flow',
      'Open Chip Viewer',
    ])
    expect(wrapper.get('.identity').text()).not.toContain('Flow complete')
    await actions.get('.flow-run-start-button').trigger('click')
    expect(wrapper.emitted('action')).toEqual([['run']])
    expect(actions.get('details').text()).toContain('Resume (--resume)')
    await wrapper.setProps({ resumable: true, status: 'stopped' })
    await actions.findAll(':scope > button')[1]!.trigger('click')
    expect(wrapper.emitted('action')).toEqual([['run'], ['resume']])
    expect(wrapper.get('.identity').text()).toContain('Run stopped')

    const menu = actions.get('details')
    expect(menu.findAll('button').map((button) => button.text())).toEqual([
      'Run Range',
      'Fork',
      'Compare vs Baseline',
      'Edit Project Config',
      'Preflight Check',
      'Refresh',
      'Reset Flow',
    ])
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

    const [setup, power] = wrapper.findAll('.flow-kpi')
    expect(setup!.text()).not.toContain('Δ')
    expect(power!.text()).toContain('Δ +0.5')
    await setup!.trigger('click')
    expect(wrapper.emitted('navigate')).toEqual([['analysis', 'timing']])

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
  const wrapper = mount(WorkspaceStatusBanners, {
    props: {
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
  const wrapper = mount(WorkspaceStatusBanners, {
    props: {
      journey: buildWorkspaceJourney([
        { id: 'synthesis', state: 'succeeded' },
        { id: 'sta', label: 'STA', state: 'running' },
      ]),
      tail: 'first line\nlast line\n',
      stoppable: true,
      freshness: { message: 'Rerun the remaining steps.', detail: 'Outdated results' },
    },
  })
  try {
    const status = wrapper.get('[role="status"]')
    expect(status.get('strong').text()).toMatch(/Running STA\s+· 1\/2/)
    expect(status.get('progress').attributes()).toMatchObject({ value: '1', max: '2' })
    expect(status.get('.workbench-banner-tail').text()).toBe('last line')
    const [logs, stop] = status.findAll('button')
    expect([logs!.text(), stop!.text()]).toEqual(['Logs', 'Stop'])
    await logs!.trigger('click')
    await stop!.trigger('click')
    expect(wrapper.emitted('logs')).toEqual([[]])
    expect(wrapper.emitted('stop')).toEqual([[]])
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-08T00:01:01Z'))
      await wrapper.setProps({ journey: buildWorkspaceJourney([]) })
      await wrapper.setProps({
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
      expect(wrapper.text()).toContain('iteration 5 · HPWL 42')
      vi.advanceTimersByTime(1000)
      await nextTick()
      expect(wrapper.text()).toContain('01:02')
      await wrapper.setProps({ journey: buildWorkspaceJourney([]) })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
    await wrapper.setProps({ journey: buildWorkspaceJourney([]) })
    expect(wrapper.get('[role="status"]').text()).toBe('Rerun the remaining steps.')
    expect(wrapper.get('[role="status"]').attributes('title')).toBe('Outdated results')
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
it('cross-probes the rule and layer for the clicked heatmap cell', async () => {
  const wrapper = mount(RuleLayerMatrix, {
    props: {
      canLocate: true,
      model: {
        headers: [],
        totalColumn: 'Total',
        totalByLayer: [0, 4],
        layerColumns: ['M10', 'M2'],
        totalCount: 4,
        types: [{ name: 'Spacing', maxLayer: 'M2', values: [0, 4], total: 4 }],
      },
    },
  })
  try {
    await wrapper.get('button[aria-label="Spacing · M2 · 4"]').trigger('click')
    expect(wrapper.emitted('locate')).toEqual([['Spacing', 'M2']])
    expect(
      wrapper.get('button[aria-label="Spacing · M10 · 0"]').attributes('disabled'),
    ).toBeDefined()
  } finally {
    wrapper.unmount()
  }
})
it('quotes every CLI argument and rejects terminal control characters', () => {
  expect(
    buildCliRunCommand("/work/project's $(date)", [
      '--from',
      'Timing optimization',
      '--to',
      'sta',
    ]),
  ).toBe(
    "exec ecc 'run' '--workspace' '/work/project'\\''s $(date)' '--from' 'Timing optimization' '--to' 'sta'",
  )
  expect(() => buildCliRunCommand('/work\nproject', ['--resume'])).toThrow(
    'Invalid workspace path or step name.',
  )
})

function renderStepDrawer(overrides: Partial<DashboardFlowStep> = {}) {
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
    const [log, reportsTab, checklist] = wrapper.findAll('[role="tab"]')
    expect(log!.attributes('aria-selected')).toBe('true')
    expect(reportsTab!.text()).toContain('1')
    await reportsTab!.trigger('click')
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

it('loads legacy pre-floorplan geometry and disables macro location until a layout exists', async () => {
  vi.stubGlobal('ecosDesktop', {
    workspace: {
      readOptionalProjectTextFile: async (path: string) => {
        if (path === '/workspace/preFloorplan_ecc/feature/preFloorplan.db.json')
          return floorplanDb(80, 1)
        if (path.endsWith('/config/macro_location.json'))
          return JSON.stringify([{ name: 'ram', x: 10, y: 10, orient: 'N' }])
        return null
      },
    },
  })
  const wrapper = mountFloorplan()
  try {
    await flushPromises()
    expect(wrapper.get('.geometry-kpis').text()).toContain('80 × 50 µm')
    expect(wrapper.get('tbody').text()).toContain('ram')
    expect(wrapper.get('tbody button').attributes('disabled')).toBeDefined()
    const mark = wrapper.get('.macro-mark')
    expect(mark.attributes('aria-disabled')).toBe('true')
    expect(mark.attributes('tabindex')).toBe('-1')
    await mark.trigger('click')
    await mark.trigger('keydown', { key: 'Enter' })
    expect(wrapper.emitted('locate-macro')).toBeUndefined()
  } finally {
    wrapper.unmount()
    vi.unstubAllGlobals()
  }
})
