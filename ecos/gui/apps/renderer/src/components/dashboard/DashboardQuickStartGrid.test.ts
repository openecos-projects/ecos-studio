// @vitest-environment happy-dom

import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import DashboardQuickStartGrid from './DashboardQuickStartGrid.vue'

enableAutoUnmount(afterEach)

it('offers two direct design starters', async () => {
  const wrapper = mount(DashboardQuickStartGrid)
  const actions = wrapper.findAll('button')
  expect(actions.map((action) => action.text())).toEqual([
    'New Backend RTL-to-GDS Workspace',
    'Frontend RTL Design',
  ])
  await actions[0]!.trigger('click')
  await actions[1]!.trigger('click')
  expect(wrapper.emitted('new-backend')).toEqual([[]])
  expect(wrapper.emitted('open-frontend')).toEqual([[]])
})
