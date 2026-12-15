// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import QuickStartProgressCard from './QuickStartProgressCard.vue'

it('shows workflow state, updates narration, and lets the user stop', async () => {
  const wrapper = mount(QuickStartProgressCard, {
    props: {
      steps: { preflight: 'completed', 'create-project': 'running' },
      narration: 'Preparing GCD',
    },
  })
  expect(wrapper.findAll('li').map((item) => item.text())).toEqual([
    'Preflight resources',
    'Prepare project',
    'Create workspace',
    'Open workspace',
    'Run flow',
  ])
  expect(wrapper.findAll('li').map((item) => item.attributes('data-status'))).toEqual([
    'completed',
    'running',
    'pending',
    'pending',
    'pending',
  ])
  await wrapper.setProps({
    steps: { 'create-project': 'failed' },
    narration: 'Project creation failed',
  })
  expect(wrapper.find('[data-status="failed"] [aria-label="Failed"]').exists()).toBe(true)
  expect(wrapper.get('[role="status"]').text()).toBe('Project creation failed')
  await wrapper.get('.quick-start-stop').trigger('click')
  expect(wrapper.emitted('stop')).toHaveLength(1)
})
