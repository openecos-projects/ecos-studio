// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import StepConfigFilterBar from './StepConfigFilterBar.vue'

it('labels search, displays live counts, and emits mode and query changes', async () => {
  const wrapper = mount(StepConfigFilterBar, {
    props: { mode: 'all', query: '', counts: { all: 5, essential: 3, modified: 1 } },
  })
  expect(wrapper.get('input').attributes('aria-label')).toBe('Search this step…')
  expect(wrapper.findAll('button').map((button) => button.text())).toEqual([
    'Essential (3)',
    'All (5)',
    'Modified (1)',
  ])
  expect(wrapper.get('[aria-pressed="true"]').text()).toBe('All (5)')
  await wrapper.get('input').setValue('target')
  await wrapper.findAll('button')[2]!.trigger('click')
  expect(wrapper.emitted('update:query')).toEqual([['target']])
  expect(wrapper.emitted('update:mode')).toEqual([['modified']])
  await wrapper.setProps({
    mode: 'modified',
    counts: { all: 2, essential: 2, modified: 0 },
  })
  expect(wrapper.get('[aria-pressed="true"]').text()).toBe('Modified (0)')
})
