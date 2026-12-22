// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import FrontendReviewSetup from './FrontendReviewSetup.vue'

const { read, update, pick, install, onProgress, pickDirectory, importLocalPath } =
  vi.hoisted(() => ({
    read: vi.fn(),
    install: vi.fn(),
    onProgress: vi.fn(),
    pickDirectory: vi.fn(),
    importLocalPath: vi.fn(),
    update: vi.fn(),
    pick: vi.fn(),
  }))
vi.mock('@/api/workspaceResources', () => ({ resolveWorkspaceStepInfoApi: read }))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    dialog: { pickFiles: pick, pickDirectory },
    resources: { install, onProgress, importLocalPath },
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

describe('Review tool management', () => {
  const missing = {
    check: 'clockcross',
    status: 'attention',
    remediation_cmd: 'untrusted hint',
  }
  it('installs the fixed resource, checks the runtime again and preserves the draft', async () => {
    const off = vi.fn()
    onProgress.mockReturnValue(off)
    const w = await open({ tools: [missing] })
    await w.get('#review_sdc').setValue('draft.sdc')
    await w.get('.switcher button').trigger('click')
    let finish!: () => void
    install.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve
      }),
    )
    await w.get('[aria-label="Install ClockCross"]').trigger('click')
    expect(install).toHaveBeenCalledWith({ resourceId: 'tool:clockcross' })
    expect(w.get('footer .primary').attributes('disabled')).toBeDefined()
    read.mockResolvedValue({
      response: 'available',
      info: {
        root,
        settings: {},
        tools: [
          {
            check: 'clockcross',
            status: 'pass',
            path: '/tools/clockcross/0.1.0/bin/clockcross',
          },
        ],
      },
    })
    finish()
    await flushPromises()
    expect(off).toHaveBeenCalledOnce()
    expect(w.get('.ready').text()).toBe('Ready')
    expect(w.text()).toContain('…/0.1.0/bin/clockcross')
    expect(w.find('[title="/tools/clockcross/0.1.0/bin/clockcross"]').exists()).toBe(true)
    await w.get('.switcher button').trigger('click')
    expect(w.text()).not.toContain('Tool unavailable')
    expect((w.get('#review_sdc').element as HTMLInputElement).value).toBe('draft.sdc')
    expect(update).not.toHaveBeenCalled()
  })
  it('imports a trusted local OpenSTA root only after the directory picker returns a path', async () => {
    const w = await open()
    await w.get('.switcher button').trigger('click')
    const button = w.get('[aria-label="Import OpenSTA"]')
    pickDirectory.mockResolvedValueOnce(null).mockResolvedValueOnce('/opt/opensta')
    await button.trigger('click')
    await flushPromises()
    expect(importLocalPath).not.toHaveBeenCalled()
    await button.trigger('click')
    await flushPromises()
    expect(importLocalPath).toHaveBeenCalledWith({
      resourceId: 'tool:sta',
      path: '/opt/opensta',
    })
    expect(w.text()).toContain('Registered')
    expect(w.find('.ready').exists()).toBe(false)
  })
  it('reports install and runtime errors without claiming success', async () => {
    const w = await open({ tools: [missing] })
    await w.get('.switcher button').trigger('click')
    install.mockRejectedValueOnce(new Error('Download failed'))
    const button = w.get('[aria-label="Install ClockCross"]')
    await button.trigger('click')
    await flushPromises()
    expect(w.get('[role=alert]').text()).toContain('Download failed')
    await button.trigger('click')
    await flushPromises()
    expect(w.get('[role=alert]').text()).toContain('still unavailable')
    expect(w.find('.ready').exists()).toBe(false)
  })
})
