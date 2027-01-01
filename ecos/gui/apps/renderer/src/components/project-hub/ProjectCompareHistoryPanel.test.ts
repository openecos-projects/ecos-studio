// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, it, expect, vi } from 'vitest'
import {
  qualityReportFixture,
  qualityTuningFixture,
} from '../../../../../packages/shared/src/contracts/qualityAnalysis/fixture.testData'
import ProjectCompareHistoryPanel from './ProjectCompareHistoryPanel.vue'
import { useI18n } from '@/i18n'

enableAutoUnmount(afterEach)
const { setLocale } = useI18n()
afterEach(() => {
  vi.unstubAllGlobals()
  setLocale('en')
})
const workspaces = ['base', 'trial', 'next'].map((id) => ({
  id,
  workspacePath: '/project/' + id,
  status: 'success' as const,
}))

function sample() {
  const r = qualityTuningFixture('trial', 12, 'base')
  r.comparison.baselineId = 'base'
  r.comparison.match = 'verified'
  r.comparison.deltas = [
    {
      metric: 'sta_setup_wns',
      baseline: 0.02,
      current: 0.01,
      delta: -0.01,
      trend: 'regressed',
      currentCorner: null,
      baselineCorner: null,
      unit: 'ns',
    },
  ]
  return { ok: true, report: r }
}
function render(read = vi.fn().mockResolvedValue(sample())) {
  vi.stubGlobal('ecosDesktop', { backendWorkspace: { readQualityAnalysis: read } })
  const wrapper = mount(ProjectCompareHistoryPanel, {
    props: { workspaces, selectedId: 'trial', baselineId: 'base' },
  })
  return { wrapper, read }
}
it('loads the project baseline once, updates in one click and opens the requested workspace', async () => {
  const { wrapper: w, read } = render()
  await flushPromises()
  expect(read).toHaveBeenCalledExactlyOnceWith({
    workspacePath: '/project/trial',
    query: { compare: 'base' },
  })
  const [current, baseline] = w.findAll('header select')
  expect(baseline.findAll('option').map((o) => o.text())).toEqual([
    'Automatic',
    'base',
    'next',
  ])
  expect(w.findAll('.ea-card')).toHaveLength(2)
  expect(w.get('[aria-label="Measured changes"]').text()).toContain('-0.01')
  expect(w.get('[aria-label="Project measurements"]').text()).toContain('base')
  expect(w.get('[aria-label="Workspace measurements"]').text()).toContain('trial')
  expect(w.get('.qt-history details').attributes('open')).toBeUndefined()
  const automatic = sample()
  automatic.report.comparison.baselineId = null
  automatic.report.comparison.deltas = []
  read.mockResolvedValueOnce(automatic).mockResolvedValueOnce(automatic)
  await baseline.setValue('')
  await flushPromises()
  expect(read).toHaveBeenLastCalledWith({
    workspacePath: '/project/trial',
    query: { expectedRevision: 12 },
  })
  await w.get('.qt-history input[inputmode=numeric]').setValue(3)
  await w.get('.qt-history form').trigger('submit')
  await flushPromises()
  await w
    .findAll('button')
    .find((b) => b.text() === 'Use as baseline')!
    .trigger('click')
  await flushPromises()
  expect(read).toHaveBeenLastCalledWith({
    workspacePath: '/project/trial',
    query: { compare: 'base', historyLimit: 3, expectedRevision: 12 },
  })
  await w.get('header .ea-link').trigger('click')
  await w
    .get(
      '[aria-label="Project measurements"] tbody tr:last-child td:last-child button:last-child',
    )
    .trigger('click')
  expect(w.emitted('open')).toEqual([
    [workspaces[1], 'quality'],
    [workspaces[0], 'flow'],
  ])
  await current.setValue('base')
  expect(w.emitted('select')).toEqual([['base']])
  await w.setProps({ selectedId: 'base' })
  expect(read).toHaveBeenLastCalledWith({ workspacePath: '/project/base', query: {} })
})
it('discards late reads and offers a single action when measurements or workspaces are missing', async () => {
  setLocale('zh-CN')
  const old = Promise.withResolvers<ReturnType<typeof sample>>()
  const { wrapper: w, read } = render(
    vi
      .fn()
      .mockReturnValueOnce(old.promise)
      .mockResolvedValue({ ok: true, report: qualityReportFixture('base') }),
  )
  await w.setProps({ selectedId: 'absent' })
  await flushPromises()
  old.resolve(sample())
  await flushPromises()
  expect(read).toHaveBeenCalledTimes(2)
  expect(w.text()).toContain('还没有实测结果')
  expect(w.find('table').exists()).toBe(false)
  await w.get('.ea-stack > .ea-row button').trigger('click')
  expect(w.emitted('open')).toEqual([[workspaces[0], 'flow']])
  await w.setProps({ workspaces: [{ ...workspaces[0], status: 'archived' }] })
  await w.get('button').trigger('click')
  expect(w.emitted('create')).toEqual([[]])
  expect(read).toHaveBeenCalledTimes(2)
})

it('lets the user clear an unavailable project baseline and recover without leaving the tab', async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, error: 'invalid' })
    .mockResolvedValue({ ok: true, report: qualityReportFixture('trial') })
  const { wrapper: w } = render(read)
  await flushPromises()
  expect(w.find('[role=alert]').exists()).toBe(true)
  await w.findAll('header select')[1].setValue('')
  await flushPromises()
  expect(read).toHaveBeenLastCalledWith({ workspacePath: '/project/trial', query: {} })
  expect(w.find('[role=alert]').exists()).toBe(false)
})

it('renders human-readable labels for PlaceOpt placement and CTS action metrics in EN and ZH', async () => {
  const report = qualityTuningFixture('trial', 12, 'base')
  report.comparison.baselineId = 'base'
  report.comparison.match = 'verified'
  const placeoptIds = [
    'placement_added_instances',
    'placement_changed_masters',
    'placement_removed_instances',
    'cts_added_instances',
    'cts_changed_masters',
    'cts_removed_instances',
  ]
  report.comparison.deltas = placeoptIds.map((metric) => ({
    metric,
    baseline: 10,
    current: 12,
    delta: 2,
    trend: 'unchanged' as const,
    currentCorner: null,
    baselineCorner: null,
    unit: 'count',
  }))

  const { wrapper: enWrapper } = render(vi.fn().mockResolvedValue({ ok: true, report }))
  await flushPromises()
  const enText = enWrapper.get('[aria-label="Measured changes"]').text()
  for (const rawId of placeoptIds) expect(enText).not.toContain(rawId)
  expect(enText).toContain('Placement added instances')
  expect(enText).toContain('Placement cell replacements')
  expect(enText).toContain('CTS added instances')
  expect(enText).toContain('CTS removed instances')

  setLocale('zh-CN')
  await flushPromises()
  const zhText = enWrapper.get('[aria-label="实测变化"]').text()
  for (const rawId of placeoptIds) expect(zhText).not.toContain(rawId)
  expect(zhText).toContain('布局新增实例数')
  expect(zhText).toContain('CTS 新增实例数')
})
