// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import FrontendReviewSetup from './FrontendReviewSetup.vue'

const { read, update, pick } = vi.hoisted(() => ({
  read: vi.fn(),
  update: vi.fn(),
  pick: vi.fn(),
}))
vi.mock('@/api/workspaceResources', () => ({ resolveWorkspaceStepInfoApi: read }))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    dialog: { pickFiles: pick },
    workspace: { updateFrontendReview: update },
  }),
}))
const root = '/demo/ws'
async function open(info: object = {}) {
  read.mockResolvedValue({ response: 'available', info: { root, settings: {}, ...info } })
  const wrapper = mount(FrontendReviewSetup, {
    props: { root, disabled: false },
    global: {
      stubs: {
        Dialog: {
          template: '<div><slot name="header" /><slot /><slot name="footer" /></div>',
        },
      },
    },
  })
  await flushPromises()
  return wrapper
}
beforeEach(() => vi.resetAllMocks())

describe('Review setup', () => {
  it('shows tool availability separately from selection and only runs after saving', async () => {
    const wrapper = await open({
      tools: [
        { check: 'clockcross', status: 'attention', remediation: 'Install ClockCross' },
      ],
    })
    expect(wrapper.findAll('.item')).toHaveLength(7)
    expect(wrapper.get('[title="Install ClockCross"]').text()).toContain('unavailable')
    expect(wrapper.get('footer .primary').text()).toBe('Run review')
    await wrapper.get('[aria-label="OpenSTA timing"]').setValue(true)
    expect(wrapper.get('[role=alert]').text()).toContain('Liberty')
    pick.mockResolvedValueOnce(['/libs/demo.lib'])
    await wrapper.get('[aria-label="Choose Liberty library"]').trigger('click')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain('SDC')
    expect(wrapper.get('footer .primary').attributes('disabled')).toBeDefined()
    await wrapper.get('#review_sdc').setValue('clock.sdc')
    expect(update).not.toHaveBeenCalled()
    await wrapper.get('footer .primary').trigger('click')
    await flushPromises()
    expect(update).toHaveBeenCalledWith({
      root,
      previous: expect.objectContaining({ review_timing: false }),
      settings: expect.objectContaining({
        review_liberty: '/libs/demo.lib',
        review_sdc: 'clock.sdc',
        review_timing: true,
      }),
    })
    expect(wrapper.emitted('saved')).toEqual([[true]])
  })

  it('keeps activity optional, requires a matching VCD scope and surfaces save conflicts', async () => {
    const wrapper = await open({
      settings: { review_liberty: 'pdk:demo.lib', review_sdc: 'clock.sdc' },
    })
    await wrapper.get('[aria-label="OpenSTA power"]').setValue(true)
    expect(wrapper.find('[role=alert]').exists()).toBe(false)
    await wrapper.get('#review_power_vcd').setValue('sim.vcd')
    expect(wrapper.get('[role=alert]').text()).toContain('scope')
    await wrapper.get('#review_power_scope').setValue('tb/dut')
    update.mockRejectedValueOnce(new Error('Settings changed'))
    const save = wrapper.findAll('footer button')[1]!
    await save.trigger('click')
    await flushPromises()
    expect(wrapper.get('[role=alert]').text()).toContain('Settings changed')
    expect(wrapper.emitted('saved')).toBeUndefined()
    await save.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('saved')).toEqual([[false]])
  })

  it('flags missing files only while the saved path is displayed', async () => {
    const wrapper = await open({
      settings: { review_liberty: 'missing.lib' },
      tools: [{ check: 'review.liberty', status: 'fail', error: 'missing file' }],
    })
    expect(wrapper.get('[role=alert]').text()).toContain('missing')
    await wrapper.get('#review_liberty').setValue('new.lib')
    expect(wrapper.find('[role=alert]').exists()).toBe(false)
  })

  it('locks saved runs and rejects stale workspace reads', async () => {
    const wrapper = await open({ readOnly: true })
    expect(wrapper.text()).toContain('read only')
    expect(wrapper.get('#review_sdc').attributes('disabled')).toBeDefined()
    expect(wrapper.find('.primary').exists()).toBe(false)
    const stale = await open({ root: '/other' })
    expect(stale.get('[role=alert]').text()).toContain('active workspace')
    expect(stale.find('.primary').exists()).toBe(false)
  })
})
