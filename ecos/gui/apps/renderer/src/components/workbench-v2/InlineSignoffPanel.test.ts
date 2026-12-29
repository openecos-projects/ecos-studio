// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import InlineSignoffPanel from './InlineSignoffPanel.vue'
import SignoffChecklistTable from './SignoffChecklistTable.vue'

const reviewPackage = vi.fn()
const emptyManifest = ref(false)
const reviewError = ref('')
const refresh = vi.fn()
const confirmExport = vi.fn()
const save = vi.fn()
const load = vi.fn()
const markdown =
  '# Timing\n\n| Metric | Value |\n|---|---|\n| WNS | 0.2 |\n\n<img src="unsafe"> ![chip](https://example.org/layout)'
vi.mock('@/composables/useWorkspace', () => ({ useWorkspace: () => ({}) }))
vi.mock('@/composables/useSignoffPackageExport', () => ({
  useSignoffPackageExport: () => {
    const visible = ref(false)
    const result = {
      status: 'ready',
      provenance: {
        packageScope: 'continued_from_step',
        workspaceId: 'ws_cont',
        sourceWorkspaceId: 'ws_base',
        branchStep: 'placement',
        lineage: [
          { workspaceId: 'ws_base', branchStep: 'placement', mode: 'continuation' },
        ],
        inheritedSteps: ['synthesis', 'pre_floorplan'],
        resolvedSteps: {},
        resolvedFromLineage: false,
      },
      groups: [
        {
          id: 'layout',
          label: 'Layout',
          available: 2,
          expected: 3,
          summary: 'Missing DEF',
        },
      ],
      risks: [
        {
          title: 'Layout review',
          severity: 'warning',
          summary: 'Check outputs',
          details: [
            {
              label: 'DEF',
              state: 'missing',
              reason: 'Missing file',
              location: 'route',
              evidence: [{ kind: 'file', path: 'route/report', selector: 'def' }],
            },
          ],
        },
      ],
    }
    return {
      signoffPackageReview: computed(() => ({
        visible: visible.value,
        error: reviewError.value,
        loading: false,
        result:
          visible.value && !reviewError.value
            ? emptyManifest.value
              ? {
                  ...result,
                  status: 'blocked',
                  groups: [
                    {
                      id: 'harden',
                      label: 'Harden',
                      expected: 0,
                      available: 0,
                      summary: 'No requirements',
                    },
                  ],
                }
              : result
            : null,
      })),
      canConfirmSignoffPackageExport: visible,
      exportSignoffPackage: () => {
        reviewPackage()
        visible.value = true
      },
      refreshSignoffPackageReview: refresh,
      confirmSignoffPackageExport: confirmExport,
    }
  },
}))
vi.mock('@/composables/useDesignReportExport', () => ({
  useDesignReportExport: () => {
    const selectedFormat = ref('latex')
    const reportData = ref(false)
    return {
      loading: ref(false),
      error: ref(''),
      reportData,
      selectedFormat,
      generatedContent: computed(() =>
        reportData.value && selectedFormat.value === 'markdown' ? markdown : '',
      ),
      loadWorkspaceReportData: async () => {
        load()
        reportData.value = true
      },
      saveCurrentReport: save,
    }
  },
}))
enableAutoUnmount(afterEach)
afterEach(() => {
  reviewError.value = ''
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})
function render() {
  const wrapper = mount(InlineSignoffPanel, {
    props: {
      gates: [
        { tab: 'timing', state: 'pass' },
        { tab: 'verification', caption: 'DRC', state: 'failed', detail: '4 violations' },
      ],
      running: false,
    },
    global: { plugins: [createPinia()] },
  })
  return {
    wrapper,
    button: (name: string) =>
      wrapper.findAll('button').find((item) => item.text() === name)!,
  }
}

it('opens analysis from gates and forwards stage navigation from the audit', async () => {
  const { wrapper } = render()
  expect(wrapper.get('[role=status]').text()).toBe('No checklist findings yet.')
  const gates = wrapper.findAll('[role=group] button')
  expect(gates[0].text()).toContain('Timing')
  expect(gates[1].text()).toContain('4 violations')
  await gates[1].trigger('click')
  expect(wrapper.emitted('analysis')).toEqual([['verification']])
  const findings = [
    {
      id: 'density',
      title: 'Density',
      step: 'place',
      summary: 'High density',
      state: 'warning',
      category: 'physical',
      blocked: false,
    },
  ]
  const steps = [{ id: 'place', state: 'warning' }]
  await wrapper.setProps({ workspacePath: '/workspace', findings, steps })
  expect(wrapper.findAll('.delivery > section')).toHaveLength(2)
  const audit = wrapper.getComponent(SignoffChecklistTable)
  expect(audit.props()).toMatchObject({ findings, steps, workspacePath: '/workspace' })
  await audit
    .findAll('button')
    .find((item) => item.text() === 'View layout')!
    .trigger('click')
  expect(wrapper.emitted('open-layout')).toEqual([['place']])
})

it('shows both delivery cards, reviews groups and risks, and guards export during runs', async () => {
  const { wrapper, button } = render()
  expect(wrapper.findAll('h3').map((title) => title.text())).toEqual([
    'Signoff Package Review & Export',
    'Design Report Export',
  ])
  const confirm = button('Export Signoff Package')
  expect(confirm.attributes('disabled')).toBeDefined()
  expect(wrapper.text()).toContain('Review the signoff package before exporting.')
  const review = button('Review Signoff Package')
  expect(review.classes()).toContain('wb-primary')
  expect(confirm.classes()).not.toContain('wb-primary')
  await review.trigger('click')
  expect(confirm.attributes('disabled')).toBeUndefined()
  expect(confirm.classes()).toContain('wb-primary')
  expect(review.classes()).not.toContain('wb-primary')
  expect(wrapper.text()).not.toContain('Review the signoff package before exporting.')
  expect(reviewPackage).toHaveBeenCalledOnce()
  expect(wrapper.text()).toContain('Continued Fork')
  expect(wrapper.text()).toContain('ws_base@placement')
  expect(wrapper.get('progress').attributes()).toMatchObject({ value: '2', max: '3' })
  expect(wrapper.text()).toContain('Missing DEF')
  expect(wrapper.get('details').text()).toContain('Layout review')
  expect(wrapper.get('details code').text()).toContain('route/report def')
  await review.trigger('click')
  expect(refresh).toHaveBeenCalledOnce()
  await confirm.trigger('click')
  expect(confirmExport).toHaveBeenCalledOnce()
  await wrapper.setProps({ running: true })
  expect(confirm.classes()).not.toContain('wb-primary')
  for (const action of [
    review,
    confirm,
    button('Export Markdown'),
    button('Print Report'),
  ]) {
    expect(action.attributes('disabled')).toBeDefined()
  }
})

it('previews Markdown tables without active content and prints only the teleported report', async () => {
  const { wrapper, button } = render()
  await button('Export Markdown').trigger('click')
  await flushPromises()
  expect(save).toHaveBeenCalledOnce()
  expect(wrapper.get('details h1').text()).toBe('Timing')
  expect(wrapper.get('details table').text()).toContain('WNS')
  expect(wrapper.find('details img').exists()).toBe(false)
  const print = vi.fn(() => {
    expect(document.body.querySelector(':scope > .wb-print-report')?.textContent).toBe(
      markdown,
    )
  })
  vi.stubGlobal('print', print)
  await button('Print Report').trigger('click')
  await flushPromises()
  expect(load).toHaveBeenCalledTimes(2)
  expect(print).toHaveBeenCalledOnce()
  expect(document.querySelector('.wb-print-report')).toBeNull()
})

it('loads the preview on demand without saving or printing', async () => {
  const { wrapper } = render()
  const details = wrapper.get('details')
  expect(load).not.toHaveBeenCalled()
  details.element.setAttribute('open', '')
  await details.trigger('toggle')
  await flushPromises()
  expect(load).toHaveBeenCalledOnce()
  expect(wrapper.get('details table').text()).toContain('WNS')
  expect(save).not.toHaveBeenCalled()
})

it('explains running and retry states without reporting a spurious Harden failure', async () => {
  const { wrapper, button } = render()
  const review = button('Review Signoff Package')
  await wrapper.setProps({ running: true })
  expect(review.attributes('disabled')).toBeDefined()
  expect(wrapper.text()).toContain('Wait for the flow to finish before reviewing.')
  await wrapper.setProps({ running: false })
  reviewError.value = 'Signoff review timed out. Retry the review.'
  await review.trigger('click')
  expect(wrapper.get('.delivery').text()).toContain(reviewError.value)
  expect(wrapper.text()).not.toContain('Harden has not completed')
  expect(button('Export Signoff Package').attributes('disabled')).toBeDefined()
  expect(review.attributes('disabled')).toBeUndefined()
  await review.trigger('click')
  expect(refresh).toHaveBeenCalledOnce()
})

it('replaces an empty manifest with upstream causes and prevents incomplete macro export', async () => {
  const { wrapper, button } = render()
  await wrapper.setProps({
    findings: [
      {
        id: 'quality.sta.setup_closed',
        state: 'failed',
        step: 'sta',
        blocked: true,
        category: 'quality_gate',
        title: 'STA setup',
        summary: 'negative WNS',
      },
    ],
  })
  emptyManifest.value = true
  try {
    await button('Review Signoff Package').trigger('click')
    expect(wrapper.text()).toContain('Blocked / Unavailable')
    expect(wrapper.get('.delivery').text()).toContain('STA setup')
    expect(wrapper.text()).not.toContain('0/0')
    expect(wrapper.text()).not.toContain('No requirements')
    expect(button('Export Signoff Package').attributes('disabled')).toBeDefined()
  } finally {
    emptyManifest.value = false
  }
  await wrapper.setProps({
    findings: [
      {
        id: 'missing_macro_gds',
        state: 'warning',
        step: 'filler',
        blocked: false,
        category: 'physical',
        title: 'Macro',
        summary: 'SRAM_32',
      },
    ],
  })
  expect(wrapper.get('.delivery').text()).toContain('Not foundry tapeout GDS')
  expect(wrapper.get('.delivery').text()).toContain('SRAM_32')
  expect(button('Export Signoff Package').attributes('disabled')).toBeDefined()
})
