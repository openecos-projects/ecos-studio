// @vitest-environment happy-dom

import type { ChecklistFinding } from '@ecos-studio/shared'
import { DOMWrapper, enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import PrimeVue from 'primevue/config'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChecklistEvidenceState } from '@/composables/useChecklistEvidence'
import { dashboardFlowSteps } from './flowDashboardData'
import StepChecklistDialog from './StepChecklistDialog.vue'

const { evidenceState } = vi.hoisted(() => ({
  evidenceState: vi.fn<(id: string) => ChecklistEvidenceState | null>(),
}))

vi.mock('@/composables/useChecklistEvidence', async (importOriginal) => {
  const { ref } = await import('vue')
  const original =
    await importOriginal<typeof import('@/composables/useChecklistEvidence')>()
  return {
    ...original,
    useChecklistEvidence: () => {
      const expandedFindingId = ref<string>()
      return {
        expandedFindingId,
        evidenceState,
        toggleFinding: (id: string) => {
          expandedFindingId.value = expandedFindingId.value === id ? undefined : id
        },
      }
    },
  }
})

enableAutoUnmount(afterEach)

function finding(id: string, state: string): ChecklistFinding {
  return {
    id,
    state,
    step: 'sta',
    title: id,
    category: 'gate',
    summary: '',
    blocked: false,
  }
}

async function mountDialog(checklist: ChecklistFinding[]) {
  const [step] = dashboardFlowSteps(
    [{ stepId: 'sta', name: 'STA', order: 1, state: 'succeeded' }],
    checklist,
    [],
  )
  mount(StepChecklistDialog, { props: { step }, global: { plugins: [PrimeVue] } })
  await flushPromises()
  return new DOMWrapper(document.querySelector('.step-checklist')!)
}

describe('StepChecklistDialog', () => {
  it('shows structured fields and lists with the original JSON collapsed', async () => {
    const raw =
      '{"worst_slack_ns":-0.125,"failing_paths":["clk → out"],"hasWarnings":true}'
    evidenceState.mockReturnValue({ status: 'ready', text: raw })
    const wrapper = await mountDialog([finding('Timing', 'attention')])
    expect(evidenceState).not.toHaveBeenCalled()

    await wrapper.get('section button').trigger('click')
    expect(wrapper.findAll('.evidence-fields dt').map((item) => item.text())).toEqual([
      'Worst slack ns',
      'Failing paths',
      'Has Warnings',
    ])
    expect(wrapper.get('.evidence-list li').text()).toBe('clk → out')
    expect(wrapper.get('.evidence-fields').text()).toContain('Yes')
    expect(wrapper.get('details').attributes('open')).toBeUndefined()
    expect(wrapper.get('details summary').text()).toBe('Raw JSON')
    expect(wrapper.get('details pre').text()).toBe(raw)
    await wrapper.get('section button').trigger('click')
    expect(wrapper.find('.checklist-evidence').exists()).toBe(false)
  })

  it('keeps non-JSON evidence and displays semantic badge tones', async () => {
    const text = 'Run completed\nNo violations reported.'
    evidenceState.mockReturnValue({ status: 'ready', text })
    const wrapper = await mountDialog([
      finding('Timing', 'pass'),
      finding('Power', 'failed'),
      { ...finding('LVS', 'failed'), blocked: true },
      finding('DRC', 'blocked'),
    ])

    expect(
      wrapper.findAll('.finding-badge').map((item) => item.attributes('data-tone')),
    ).toEqual(['success', 'warn', 'danger', 'danger'])
    expect(wrapper.findAll('.finding-badge').map((item) => item.text())).toEqual([
      'pass',
      'warning',
      'failed',
      'failed',
    ])
    expect(wrapper.findAll('section.blocked strong').map((item) => item.text())).toEqual([
      'LVS',
      'DRC',
    ])
    await wrapper.get('section button').trigger('click')
    expect(wrapper.get('.checklist-evidence pre').element.textContent).toBe(text)
    expect(wrapper.find('details').exists()).toBe(false)
  })
})
