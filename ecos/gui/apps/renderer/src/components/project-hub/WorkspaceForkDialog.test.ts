// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import WorkspaceForkDialog from './WorkspaceForkDialog.vue'

const validate = vi.hoisted(() => vi.fn())
vi.mock('@/platform/desktop', () => ({
  getOptionalDesktopApi: () => ({ workspaceCreationModel: { validate } }),
}))

function forkDialog() {
  return mount(WorkspaceForkDialog, {
    props: {
      projectPath: '/projects/gcd',
      workspaceId: 'ws',
      occupiedIds: ['ws'],
      steps: ['placement', 'drc'].map((id) => ({ id, label: id, completed: false })),
    },
    global: { stubs: { Dialog: { template: '<div><slot/></div>' } } },
  })
}

it('explains disabled IDs, historical steps, locked sources and reversed ranges', async () => {
  const wrapper = forkDialog()
  const disabled = (reason: string) => {
    expect(wrapper.get('button:not([type])').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain(reason)
  }
  await wrapper.get('input').setValue('ws')
  disabled('already exists')
  await wrapper.get('input').setValue('_bad')
  disabled('Start with')
  await wrapper.get('input').setValue('ws_f2')
  await wrapper.findAll('select')[0].setValue('drc')
  await wrapper.findAll('select')[1].setValue('placement')
  disabled('before the start')
  await wrapper.setProps({ steps: [] })
  disabled('No active steps')
  wrapper.unmount()
  const locked = forkDialog()
  await locked.setProps({ disabled: true })
  expect(locked.text()).toContain('read-only or busy')
  locked.unmount()
})

it('explains the pending check, displays backend issues and clears stale errors', async () => {
  vi.useFakeTimers()
  validate
    .mockResolvedValueOnce({
      availability: 'checked',
      issues: [{ severity: 'error', details: { reason: 'Target occupied' } }],
    })
    .mockResolvedValueOnce({ availability: 'checked', issues: [] })
  const wrapper = forkDialog()
  try {
    await wrapper.get('input').setValue('ws_fork_after_pdk')
    expect(wrapper.text()).toContain('Checking')
    await vi.advanceTimersByTimeAsync(250)
    expect(wrapper.get('[role=alert]').text()).toContain('Target occupied')
    expect(wrapper.get('button:not([type])').attributes('disabled')).toBeDefined()
    await wrapper.get('input').setValue('ws_f2')
    await vi.advanceTimersByTimeAsync(250)
    expect(wrapper.text()).not.toContain('Target occupied')
    expect(wrapper.get('button:not([type])').attributes('disabled')).toBeUndefined()
  } finally {
    wrapper.unmount()
    vi.useRealTimers()
  }
})

it('ends a stalled preview and ignores its late reply', async () => {
  vi.useFakeTimers()
  let finish!: (result: unknown) => void
  validate.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  const wrapper = forkDialog()
  try {
    await vi.advanceTimersByTimeAsync(15000)
    expect(wrapper.text()).toContain('Preview unavailable')
    expect(wrapper.get('button:not([type])').attributes('disabled')).toBeUndefined()
    finish({
      availability: 'checked',
      issues: [{ severity: 'error', details: { reason: 'Stale issue' } }],
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.text()).not.toContain('Stale issue')
  } finally {
    wrapper.unmount()
    vi.useRealTimers()
  }
})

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
