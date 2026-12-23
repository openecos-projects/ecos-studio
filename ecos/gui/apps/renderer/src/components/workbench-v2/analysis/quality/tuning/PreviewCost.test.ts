// @vitest-environment happy-dom
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import { qualityReportFixture } from '../../../../../../../../packages/shared/src/contracts/qualityAnalysis/fixture.testData'
import PreviewCost from './PreviewCost.vue'

enableAutoUnmount(afterEach)

it('distinguishes target-configured samples from broader project history and missing readings', async () => {
  const preview = qualityReportFixture().parameters.preview
  preview.affected = ['initial', 'route', 'check']
  preview.cost = {
    elapsedSeconds: 0,
    peakRssMiB: 0,
    coveredSteps: [],
    missingSteps: [...preview.affected],
    estimates: [
      {
        step: 'initial',
        matched: true,
        elapsedSeconds: 0,
        peakRssMiB: null,
        sourceIds: ['ws_2'],
      },
      {
        step: 'route',
        matched: false,
        elapsedSeconds: null,
        peakRssMiB: 0,
        sourceIds: ['ws_1', 'ws_3'],
      },
      {
        step: 'check',
        matched: false,
        elapsedSeconds: null,
        peakRssMiB: null,
        sourceIds: [],
      },
    ],
  }
  const view = mount(PreviewCost, { props: { preview, locale: 'en' } })
  expect(view.text()).toContain('Target settings matched 1 / 3')
  expect(view.text()).toContain('Steps with both readings 0 / 3')
  expect(view.text()).toContain('Incomplete estimate')
  const rows = view.findAll('tbody tr')
  expect(rows[0].text()).toContain('Single sample')
  expect(
    rows[0]
      .findAll('td')
      .map((td) => td.text())
      .slice(1),
  ).toEqual(['0 s', '—', 'ws_2'])
  expect(rows[1].findAll('td').map((td) => td.text())).toEqual([
    'Project history',
    '—',
    '0 MiB',
    'ws_1, ws_3',
  ])
  expect(rows[2].findAll('td').map((td) => td.text())).toEqual([
    'No sample',
    '—',
    '—',
    '—',
  ])
  await rows[1].get('button').trigger('click')
  expect(view.emitted('resource')).toEqual([['route']])
  await view.setProps({ locale: 'zh' })
  expect(view.text()).toContain('命中修改后配置 1 / 3')
})

it('keeps legacy totals and empty per-step sources visibly distinct from measured zero', async () => {
  const preview = qualityReportFixture().parameters.preview
  preview.affected = ['new_stage']
  preview.cost.missingSteps = ['new_stage']
  const view = mount(PreviewCost, { props: { preview, locale: 'en' } })
  expect(view.text()).not.toContain('Target settings matched')
  expect(view.text()).not.toContain('0 MiB')
  expect(view.find('table').exists()).toBe(false)
  await view.setProps({
    preview: { ...preview, cost: { ...preview.cost, estimates: [] } },
  })
  expect(view.text()).toContain('No step samples available')
  expect(view.text()).not.toContain('Target settings matched')
})
