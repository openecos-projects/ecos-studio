// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import RunRangeDialog from './RunRangeDialog.vue'

it('greys out disabled rerun targets and never runs from or to one', async () => {
  const wrapper = mount(RunRangeDialog, {
    props: {
      visible: false,
      steps: [
        { id: 'placement', state: 'succeeded', label: 'placement' },
        { id: 'filler', state: 'succeeded', label: 'filler' },
        { id: 'drc', state: 'unstart', label: 'drc' },
      ],
    },
    global: { stubs: { Dialog: { template: '<div><slot/></div>' } } },
  })
  await wrapper.setProps({ visible: true })

  const disabled = wrapper
    .findAll('option')
    .filter((option) => option.attributes('disabled') !== undefined)
  // One disabled entry per step select (from/to).
  expect(disabled.map((option) => option.text().trim())).toEqual(['filler', 'filler'])
  expect(disabled[0]!.attributes('title')).toBe(
    'ECC filler backend is not implemented in the current runtime',
  )
  expect(wrapper.get('[role="note"]').text()).toContain(
    'filler: ECC filler backend is not implemented in the current runtime',
  )

  // The defaults skip the disabled target: from placement through drc.
  await wrapper.findAll('button')[1]!.trigger('click')
  expect(wrapper.emitted('run')).toEqual([['placement', 'drc']])
})
