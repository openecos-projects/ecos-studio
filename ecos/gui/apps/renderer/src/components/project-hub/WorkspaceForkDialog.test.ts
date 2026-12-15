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

it('greys out disabled rerun targets and never defaults onto one', async () => {
  const wrapper = mount(WorkspaceForkDialog, {
    props: {
      workspaceId: 'ws',
      steps: [
        { id: 'pre_floorplan', label: 'pre_floorplan', completed: true },
        {
          id: 'filler',
          label: 'filler',
          completed: false,
          disabled: true,
          disabledReason: 'ECC filler backend is not implemented in the current runtime',
        },
        { id: 'drc', label: 'drc', completed: false },
      ],
      occupiedIds: ['ws'],
    },
    global: { stubs: { Dialog: { template: '<div><slot/></div>' } } },
  })
  // The from-step default would be filler (first after the completed step) —
  // it falls back to the first selectable target instead.
  expect(wrapper.get('code').text()).toBe(
    'ecc workspace fork ws ws_fork --from pre_floorplan --to drc',
  )
  const disabled = wrapper
    .findAll('option')
    .filter((o) => o.attributes('disabled') !== undefined)
  // One disabled entry per step select (from/to).
  expect(disabled.map((o) => o.text())).toEqual(['filler', 'filler'])
  expect(wrapper.get('[role="note"]').text()).toBe(
    'filler: ECC filler backend is not implemented in the current runtime',
  )
})
