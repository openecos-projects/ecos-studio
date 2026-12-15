// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import WorkspaceRunDialog from './WorkspaceRunDialog.vue'

it('previews and submits the selected range or forced single step', async () => {
  const wrapper = mount(WorkspaceRunDialog, {
    props: {
      workspaceId: 'ws',
      steps: ['placement', 'drc'].map((id) => ({ id, label: id, completed: false })),
    },
    global: { stubs: { Dialog: { template: '<div><slot/></div>' } } },
  })
  const [mode, from, to] = wrapper.findAll('select')
  expect(wrapper.get('button:not([type])').attributes('disabled')).toBeDefined()
  await to.setValue('drc')
  expect(wrapper.get('code').text()).toBe('ecc run --workspace ws --resume --to drc')
  await wrapper.get('form').trigger('submit')
  expect(wrapper.emitted('run')?.[0]).toEqual([{ resume: true, toStep: 'drc' }])
  await from.setValue('placement')
  expect(wrapper.get('code').text()).toBe(
    'ecc run --workspace ws --from placement --to drc',
  )
  await from.setValue('drc')
  await to.setValue('placement')
  expect(wrapper.get('button:not([type])').attributes('disabled')).toBeDefined()
  await mode.setValue('single')
  await wrapper.get('input').setValue(true)
  expect(wrapper.get('code').text()).toBe(
    'ecc run --workspace ws --only placement --force',
  )
  await wrapper.get('form').trigger('submit')
  expect(wrapper.emitted('run')?.[1]).toEqual([{ step: 'placement', force: true }])
})

it('greys out disabled rerun targets with their reason and keeps them unselectable', async () => {
  const wrapper = mount(WorkspaceRunDialog, {
    props: {
      workspaceId: 'ws',
      steps: [
        {
          id: 'filler',
          label: 'filler',
          completed: false,
          disabled: true,
          disabledReason: 'ECC filler backend is not implemented in the current runtime',
        },
        { id: 'placement', label: 'placement', completed: false },
      ],
    },
    global: { stubs: { Dialog: { template: '<div><slot/></div>' } } },
  })
  const disabled = wrapper
    .findAll('option')
    .filter((o) => o.attributes('disabled') !== undefined)
  // One disabled entry per step select (from/to).
  expect(disabled.map((o) => o.text())).toEqual(['filler', 'filler'])
  expect(disabled[0]!.attributes('title')).toBe(
    'ECC filler backend is not implemented in the current runtime',
  )
  expect(wrapper.get('[role="note"]').text()).toBe(
    'filler: ECC filler backend is not implemented in the current runtime',
  )
  // The single-step default skips the disabled first entry.
  await wrapper.findAll('select')[0].setValue('single')
  expect(wrapper.get('code').text()).toBe('ecc run --workspace ws --only placement')
  // Picking the disabled target cannot produce a runnable range.
  await wrapper.findAll('select')[0].setValue('range')
  await wrapper.findAll('select')[1].setValue('filler')
  await wrapper.get('form').trigger('submit')
  expect(wrapper.emitted('run')).toBeUndefined()
})
