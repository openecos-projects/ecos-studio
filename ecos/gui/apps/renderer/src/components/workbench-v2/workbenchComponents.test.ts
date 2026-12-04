// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { expect, it, vi } from 'vitest'
import PreRunPreflightDialog from './PreRunPreflightDialog.vue'
import RuleLayerMatrix from './RuleLayerMatrix.vue'
import RunRangeDialog from './RunRangeDialog.vue'
import { buildPreRunIssues } from './preRunChecks'
import { buildCliRunCommand } from './useWorkbenchRuns'
const stubs = {
  Dialog: {
    props: ['visible'],
    template: '<section v-if="visible" role="dialog"><slot /></section>',
  },
}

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
