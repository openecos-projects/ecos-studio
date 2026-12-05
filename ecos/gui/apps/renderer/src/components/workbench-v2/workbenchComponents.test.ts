// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { useI18n } from '@/i18n'
import PreRunPreflightDialog from './PreRunPreflightDialog.vue'
import RuleLayerMatrix from './RuleLayerMatrix.vue'
import RunRangeDialog from './RunRangeDialog.vue'
import ClockOverrideDialog from './ClockOverrideDialog.vue'
import WorkspaceWorkbenchHeader from './WorkspaceWorkbenchHeader.vue'
import WorkspaceStatusBanners from './WorkspaceStatusBanners.vue'
import JobFailureCard from './JobFailureCard.vue'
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

it('puts the sibling selector in the title row and shows baseline and lock markers', async () => {
  const { locale, setLocale } = useI18n()
  const originalLocale = locale.value
  setLocale('en')
  const wrapper = mount(WorkspaceWorkbenchHeader, {
    props: {
      name: 'Experiment',
      frequency: 100,
      items: [],
      journey: buildWorkspaceJourney([]),
      workspaceId: 'exp',
      busy: false,
      running: false,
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

it('shows live spec status, exposes completion actions, and hides the baseline action when selected', async () => {
  const wrapper = mount(WorkspaceStatusBanners, {
    props: {
      journey: buildWorkspaceJourney([{ id: 'sta', state: 'succeeded' }]),
      score: workbenchSpecScorecard({ minSetupWnsNs: 0 }, { setupWnsNs: 0.12 }),
      tail: '',
      items: [],
      stoppable: false,
      viewerAvailable: true,
      canSetBaseline: true,
    },
  })
  try {
    expect(wrapper.text()).toContain('All 1/1 Spec Targets Passed')
    expect(wrapper.text()).toContain('Open Chip Viewer')
    expect(wrapper.text()).toContain('Go to Signoff')
    await wrapper.get('.wb-primary').trigger('click')
    expect(wrapper.emitted('set-baseline')).toEqual([[]])
    await wrapper.setProps({ isBaseline: true })
    expect(wrapper.find('.wb-primary').exists()).toBe(false)
    await wrapper.setProps({
      score: workbenchSpecScorecard({ maxDrcCount: 0 }, { drcCount: 2 }),
    })
    expect(wrapper.text()).toContain('Spec Gap: DRC violations -2')
    expect(wrapper.get('.wb-primary').text()).toContain('Fix DRC')
    await wrapper.get('.wb-primary').trigger('click')
    expect(wrapper.emitted('fix-gap')).toEqual([['drc_inspect']])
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

it('keeps step details non-modal and supports keyboard navigation and log filtering', async () => {
  const { default: StepDetailDrawer } = await import('./StepDetailDrawer.vue')
  const ensureContent = vi.fn(async () => true)
  const wrapper = mount(StepDetailDrawer, {
    global: { plugins: [createPinia()] },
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
