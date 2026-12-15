// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import WorkspaceForkDialog from './WorkspaceForkDialog.vue'

it('defaults to the next step, validates the target ID and submits the previewed bounds', async () => {
  const wrapper = mount(WorkspaceForkDialog, {
    props: {
      workspaceId: 'ws',
      steps: ['pre_floorplan', 'placement', 'drc'].map((id, i) => ({
        id,
        label: id,
        completed: i === 0,
      })),
      occupiedIds: ['ws', 'ws_fork'],
    },
    global: { stubs: { Dialog: { template: '<div><slot/></div>' } } },
  })
  expect(wrapper.get('code').text()).toBe(
    'ecc workspace fork ws ws_fork_2 --from placement --to drc',
  )
  for (const value of ['ws', '../invalid', '']) {
    await wrapper.get('input').setValue(value)
    expect(wrapper.get('button:not([type])').attributes('disabled')).toBeDefined()
  }
  await wrapper.get('input').setValue('new_ws')
  await wrapper.findAll('select')[1].setValue('')
  expect(wrapper.get('code').text()).toBe('ecc workspace fork ws new_ws --from placement')
  await wrapper.get('form').trigger('submit')
  expect(wrapper.emitted('fork')).toEqual([[{ target: 'new_ws', fromStep: 'placement' }]])
})
