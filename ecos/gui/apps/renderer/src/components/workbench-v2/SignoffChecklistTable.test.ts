// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { ChecklistFinding } from '@ecos-studio/shared'
import { useI18n } from '@/i18n'
import SignoffChecklistTable from './SignoffChecklistTable.vue'
import { exportCsv } from './workbenchExport'

const getChecklistEvidence = vi.hoisted(() => vi.fn())
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({ backendWorkspace: { getChecklistEvidence } }),
}))
vi.mock('@/stores/backendWorkspaceSession', () => ({
  useBackendWorkspaceSession: () => ({
    generation: 1,
    workspaceContextId: 'ctx',
    projection: {
      data: { revision: { status: 'ready', data: { workspaceRevision: 7 } } },
    },
  }),
}))
vi.mock('./workbenchExport', () => ({ exportCsv: vi.fn() }))
enableAutoUnmount(afterEach)
afterEach(() => {
  useI18n().setLocale('en')
  vi.resetAllMocks()
})

function finding(step: string, state: string, title: string): ChecklistFinding {
  return {
    id: step,
    step,
    state,
    category: 'flow',
    title,
    blocked: false,
    summary: 'Checked limits',
  }
}
const findings: ChecklistFinding[] = [
  finding('sta', 'pending', 'Timing'),
  {
    ...finding('lvs', 'pass', 'Connectivity'),
    reconciled: { previousState: 'failed', committedFlowState: 'succeeded' },
  },
  finding('place', 'attention', 'Density'),
  { ...finding('drc', 'failed', 'Spacing'), summary: 'Metal overlap' },
  { ...finding('synthesis', 'warning', 'Netlist'), blocked: true },
  finding('lec', 'skipped', 'Equivalence'),
]
const steps = [
  { id: 'drc', state: 'failed' },
  { id: 'place', state: 'warning' },
]
function render() {
  const wrapper = mount(SignoffChecklistTable, {
    props: { findings, steps, workspacePath: '/ws' },
  })
  return {
    wrapper,
    titles: () => wrapper.findAll('tbody th').map((th) => th.text()),
    button: (name: string) =>
      wrapper.findAll('button').find((button) => button.text() === name)!,
  }
}

it('pins failures and blocked items, then warnings, passes and pending or skipped checks', async () => {
  const { wrapper, titles, button } = render()
  expect(titles()).toEqual([
    'Spacing',
    'Netlist',
    'Density',
    'Connectivity',
    'Timing',
    'Equivalence',
  ])
  expect(wrapper.text()).toContain('Reconciled with the committed flow')
  expect(wrapper.text()).toContain('Failed → Pass')
  await button('Failed / Blocked (2)').trigger('click')
  expect(titles()).toEqual(['Spacing', 'Netlist'])
  await button('Warning (1)').trigger('click')
  expect(titles()).toEqual(['Density'])
  await button('Pass (1)').trigger('click')
  expect(titles()).toEqual(['Connectivity'])
  await button('Pending (2)').trigger('click')
  expect(titles()).toEqual(['Timing', 'Equivalence'])
  await button('All (6)').trigger('click')
  expect(titles()).toHaveLength(6)
  await wrapper.setProps({ findings: [finding('drc', 'blocked', 'Stop')] })
  expect(button('Failed / Blocked (1)').exists()).toBe(true)
  expect(wrapper.get('tbody td').text()).toBe('Blocked')
})

it('combines keyword and severity filtering and exports only matching rows with their scope', async () => {
  const { wrapper, titles, button } = render()
  await button('Failed / Blocked (2)').trigger('click')
  const search = wrapper.get('input[type=search]')
  await search.setValue(' OVERLAP ')
  expect(titles()).toEqual(['Spacing'])
  await button('Export CSV').trigger('click')
  expect(exportCsv).toHaveBeenCalledWith('checklist.csv', [
    ['Step', 'Title', 'State', 'Scope', 'Summary'],
    ['drc', 'Spacing', 'failed', 'active', 'Metal overlap'],
  ])
  await search.setValue('density')
  expect(titles()).toEqual([])
  expect(button('Export CSV').attributes('disabled')).toBeDefined()
  await button('All (6)').trigger('click')
  expect(titles()).toEqual(['Density'])
})

it('opens the stage only for failed or warning physical checks', async () => {
  const { wrapper } = render()
  const actions = wrapper
    .findAll('button')
    .filter((item) => item.text() === 'View layout')
  expect(actions).toHaveLength(2)
  for (const action of actions) await action.trigger('click')
  expect(wrapper.emitted('open-layout')).toEqual([['drc'], ['place']])
})

it('loads evidence lazily under the selected row, renders fields and raw JSON, and collapses', async () => {
  const { wrapper, button } = render()
  let resolve!: (value: unknown) => void
  const request = new Promise((done) => {
    resolve = done
  })
  getChecklistEvidence.mockReturnValueOnce(request)
  expect(getChecklistEvidence).not.toHaveBeenCalled()
  const evidence = button('Evidence')
  await evidence.trigger('click')
  expect(wrapper.get('tbody tr + tr td[colspan="5"]').text()).toContain(
    'Loading evidence',
  )
  expect(getChecklistEvidence).toHaveBeenCalledWith({
    findingId: 'drc',
    workspaceContextId: 'ctx',
    workspaceRevision: 7,
  })
  resolve({
    evidence: {
      status: 'ready',
      data: { findingId: 'drc', item: { violation_count: 42 } },
    },
  })
  await flushPromises()
  expect(wrapper.get('dl dt').text()).toBe('Violation count')
  expect(wrapper.get('dl dd').text()).toBe('42')
  expect(wrapper.get('details summary').text()).toBe('Raw JSON')
  expect(wrapper.get('details pre').text()).toContain('"violation_count": 42')
  await evidence.trigger('click')
  expect(wrapper.find('td[colspan]').exists()).toBe(false)
  expect(evidence.attributes('aria-expanded')).toBe('false')
})

it('localizes filters and missing evidence', async () => {
  useI18n().setLocale('zh-CN')
  getChecklistEvidence.mockResolvedValueOnce({
    evidence: { status: 'unavailable', issues: [{ code: 'ARTIFACT_REFERENCE_MISSING' }] },
  })
  const { wrapper, button } = render()
  await button('失败/阻塞 (2)').trigger('click')
  await button('证据').trigger('click')
  await flushPromises()
  expect(wrapper.get('[role=status]').text()).toContain('文件缺失')
})

it('keeps GDS summaries separate when both steps share the same evidence id', () => {
  const items = ['filler', 'harden'].map((step) => ({
    ...finding(step, 'failed', 'Macro GDS'),
    id: 'quality.gds.macro_complete',
    summary: 'Missing in ' + step,
  }))
  const w = mount(SignoffChecklistTable, { props: { findings: items, steps } })
  expect(w.text()).toContain('Missing in filler')
  expect(w.text()).toContain('Missing in harden')
  expect(w.findAll('tbody tr')).toHaveLength(2)
  expect(w.findAll('button[aria-expanded]')).toHaveLength(0)
})
