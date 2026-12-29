// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useI18n } from '@/i18n'
import FrontendReviewSetup from './FrontendReviewSetup.vue'

const {
  readText,
  readOptional,
  list,
  scan,
  read,
  update,
  pick,
  install,
  onProgress,
  pickDirectory,
  importLocalPath,
} = vi.hoisted(() => ({
  read: vi.fn(),
  readText: vi.fn(),
  readOptional: vi.fn(),
  list: vi.fn(),
  scan: vi.fn(),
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
    pdkInventory: { list },
    workspace: {
      readProjectTextFile: readText,
      readOptionalProjectTextFile: readOptional,
      updateFrontendReview: update,
      scanPdkDirectory: scan,
    },
  }),
}))
const root = '/demo/ws'
async function open(info: object = {}, initialFocus?: string) {
  read.mockResolvedValue({ response: 'available', info: { root, settings: {}, ...info } })
  const wrapper = mount(FrontendReviewSetup, {
    props: { root, disabled: false, initialFocus },
    attachTo: document.body,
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
enableAutoUnmount(afterEach)
beforeEach(() => vi.resetAllMocks())

describe('Review setup', () => {
  it('switches languages without replacing the selected checks or SDC draft', async () => {
    const wrapper = await open()
    const { setLocale } = useI18n()
    const timing = wrapper.get('#review_timing')
    const sdc = wrapper.get<HTMLInputElement>('#review_sdc')
    await timing.setValue(true)
    await sdc.setValue('/design/Save.sdc')
    try {
      setLocale('zh-CN')
      await flushPromises()
      expect(wrapper.text()).toContain('Review 设置')
      expect(timing.attributes('aria-label')).toBe('OpenSTA 时序分析')
      expect(sdc.attributes('placeholder')).toBe('选择 SDC 文件')
      expect(wrapper.get('footer .primary').text()).toBe('保存并运行')
    } finally {
      setLocale('en')
      await flushPromises()
    }
    expect(timing.attributes('aria-label')).toBe('OpenSTA timing')
    expect((timing.element as HTMLInputElement).checked).toBe(true)
    expect(sdc.element.value).toBe('/design/Save.sdc')
    expect(read).toHaveBeenCalledOnce()
    expect(update).not.toHaveBeenCalled()
  })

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

  it('shows the invalid SDC line before starting a configured Review', async () => {
    const settings = {
      review_liberty: 'typ.lib',
      review_sdc: 'clock.sdc',
      review_timing: true,
    }
    const wrapper = await open({ settings })
    read.mockResolvedValueOnce({
      response: 'available',
      info: {
        root,
        settings,
        tools: [
          {
            check: 'review.sdc',
            status: 'fail',
            error: 'unsupported review.sdc command at line 1',
          },
        ],
      },
    })
    await wrapper.get('footer .primary').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('unsupported review.sdc command at line 1')
    expect(wrapper.emitted('saved')).toBeUndefined()
    await wrapper.get('footer .primary').trigger('click')
    await flushPromises()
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

describe('Run all Review checks', () => {
  const settings = {
    review_sdc: 'cpu.sdc',
    review_liberty: 'std.lib',
    review_power: true,
    review_equivalence: true,
    review_timing: true,
    review_rtl_buddy_cdc: true,
  }
  const tools = [
    'yosys',
    'clockcross',
    'rtl-buddy-cdc',
    'sta',
    'eqy',
    'make',
    'review.liberty',
    'review.sdc',
  ].map((check) => ({ check, status: 'pass' }))

  it('focuses a specific field without enabling or running any checks', async () => {
    const w = await open({}, 'review_timing')
    expect(w.get('[autofocus]').element).toBe(w.get('#review_timing').element)
    expect(document.activeElement).toBe(w.get('#review_timing').element)
    expect((w.get('#review_timing').element as HTMLInputElement).checked).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })
  it('preselects all checks in a draft and shows both missing inputs', async () => {
    const w = await open({ settings: { review_rtl_buddy_cdc: false } }, 'all')
    expect(
      w
        .findAll<HTMLInputElement>('[role=switch]')
        .every((x) => x.element.checked && x.element.disabled),
    ).toBe(true)
    expect(w.get('footer').text()).toContain('SDC')
    expect(w.get('footer').text()).toContain('Liberty')
    expect(w.get('footer .primary').attributes('disabled')).toBeDefined()
    expect(w.get('[autofocus]').element).toBe(w.get('#review_sdc').element)
    expect(document.activeElement).toBe(w.get('#review_sdc').element)
    await w.get('footer button').trigger('click')
    expect(update).not.toHaveBeenCalled()
    expect(w.emitted('saved')).toBeUndefined()
  })
  it('starts a ready workspace once without requiring another click', async () => {
    const w = await open({ settings, tools }, 'all')
    expect(update).toHaveBeenCalledOnce()
    expect(w.emitted('saved')).toEqual([[true]])
  })
  it('checks newly enabled tools against saved settings and allows a retry after repair', async () => {
    const w = await open({}, 'all')
    await w.get('#review_sdc').setValue('cpu.sdc')
    await w.get('#review_liberty').setValue('std.lib')
    read.mockResolvedValueOnce({
      response: 'available',
      info: {
        root,
        settings,
        tools: tools.map((t) =>
          t.check === 'eqy' ? { ...t, status: 'fail', error: 'not installed' } : t,
        ),
      },
    })
    await w.get('footer .primary').trigger('click')
    await flushPromises()
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ settings: expect.objectContaining(settings) }),
    )
    expect(w.text()).toContain('Settings saved')
    expect(w.get('footer').text()).toContain('EQY')
    expect(w.emitted('persisted')).toHaveLength(1)
    expect(w.emitted('saved')).toBeUndefined()
    read.mockResolvedValueOnce({ response: 'available', info: { root, settings, tools } })
    await w.get('footer .primary').trigger('click')
    await flushPromises()
    expect(w.emitted('saved')).toEqual([[true]])
  })
  it.each([
    { readOnly: true, tools },
    { toolError: 'Failed to query tools' },
    { tools: tools.filter((t) => t.check !== 'make') },
    { tools: [...tools, { check: 'review.sdc', status: 'fail', error: 'file missing' }] },
    {
      tools: [
        ...tools,
        { check: 'review.timing_corners', status: 'fail' },
        { check: 'review.timing_corners', status: 'pass' },
      ],
    },
  ])('does not auto-run with read-only or incomplete diagnostics %j', async (info) => {
    const w = await open({ settings, ...info }, 'all')
    expect(update).not.toHaveBeenCalled()
    expect(w.emitted('saved')).toBeUndefined()
    expect(w.get('footer').text()).toMatch(
      /read only|Failed|Make|SDC|review.timing_corners/,
    )
  })
})

it('opens the picker for mapping, enables Auto in the draft and waits for Save', async () => {
  const file = 'ICsprout55_9TSVT_tt_v1p2_25c_basic_nldm.lib'
  list.mockResolvedValue([
    { id: 'test', familyId: 'ics55', root: '/pdk', readiness: 'ready' },
  ])
  scan.mockResolvedValue({ canonicalPath: '/pdk', detectedFiles: { files: [file] } })
  const w = await open({}, 'review_liberty')
  expect(w.get('footer .primary').attributes('disabled')).toBeDefined()
  await w.get('.recommend button').trigger('click')
  expect(w.text()).toContain('SVT · TT · 1.2 V · 25 °C')
  expect(
    w
      .findAll('.item')
      .find((row) => row.text().includes('Mapping & area'))
      ?.get('.auto')
      .text(),
  ).toBe('Auto')
  expect(update).not.toHaveBeenCalled()
  await w.findAll('footer button')[1]!.trigger('click')
  await flushPromises()
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({
      settings: expect.objectContaining({ review_liberty: '/pdk/' + file }),
    }),
  )
  expect(w.emitted('saved')).toEqual([[false]])
})
it('allows manual input while the picker is open and never opens it for saved CLI runs', async () => {
  list.mockResolvedValue([])
  const w = await open()
  expect(list).not.toHaveBeenCalled()
  await w.get('.from-pdk').trigger('click')
  await w.get('#review_liberty').setValue('pdk:my.lib')
  expect(w.find('.picker').exists()).toBe(false)
  expect(w.get('footer .primary').attributes('disabled')).toBeUndefined()
  const cli = await open({ readOnly: true }, 'review_liberty')
  expect(cli.find('.from-pdk').exists()).toBe(false)
  expect(list).toHaveBeenCalledTimes(1)
  expect(update).not.toHaveBeenCalled()
})

describe('Create SDC', () => {
  beforeEach(() => {
    readText.mockResolvedValue(
      JSON.stringify({ 'Top module': 'demo', Clock: 'clk', 'Frequency max [MHz]': 100 }),
    )
    readOptional.mockResolvedValue(
      JSON.stringify({
        modules: {
          demo: {
            ports: {
              clk: { direction: 'input', bits: [2] },
              enable: { direction: 'input', bits: [3] },
              q: { direction: 'output', bits: [4] },
            },
          },
        },
      }),
    )
  })
  it('previews the period, validates delays, and sends a draft only on Save', async () => {
    const w = await open({}, 'review_sdc')
    expect(w.get('.sdc-editor pre').text()).toContain('-period 10 [get_ports clk]')
    expect(w.get('footer .primary').attributes('disabled')).toBeDefined()
    await w.get('[name=frequency]').setValue('0')
    expect(w.get('.apply').attributes('disabled')).toBeDefined()
    await w.get('[name=frequency]').setValue('200')
    await w.get('[name=inputDelay]').setValue('')
    expect(w.get('.apply').attributes('disabled')).toBeDefined()
    await w.get('[name=inputDelay]').setValue('0.25')
    await w.get('[name=outputDelay]').setValue('0')
    expect(w.get('pre').text()).toContain('-period 5')
    await w.get('.apply').trigger('click')
    expect(update).not.toHaveBeenCalled()
    await w.get('.create-sdc').trigger('click')
    await flushPromises()
    expect(w.get('pre').text()).toContain('set_input_delay 0.25')
    await w.get('.sdc-editor .bar button').trigger('click')
    await w.findAll('footer button')[1]!.trigger('click')
    await flushPromises()
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        generatedSdc: {
          clock: 'clk',
          inputs: ['enable'],
          frequencyMHz: 200,
          inputDelayNs: 0.25,
          outputDelayNs: 0,
        },
        settings: expect.objectContaining({
          review_sdc: expect.stringMatching(/^\/demo\/ws\/home\/review-[\da-f-]+\.sdc$/),
        }),
      }),
    )
  })
  it('discards generated content on manual replacement or cancel', async () => {
    const w = await open({}, 'review_sdc')
    await w.get('.apply').trigger('click')
    await w.findAll('footer button')[0]!.trigger('click')
    expect(update).not.toHaveBeenCalled()
    const other = await open({}, 'review_sdc')
    await other.get('.apply').trigger('click')
    await other.get('#review_sdc').setValue('custom.sdc')
    await other.findAll('footer button')[1]!.trigger('click')
    expect(update.mock.calls[0][0].generatedSdc).toBeUndefined()
    expect(update.mock.calls[0][0].settings.review_sdc).toBe('custom.sdc')
  })
  it('leaves manual selection available without a netlist', async () => {
    readOptional.mockResolvedValue(null)
    const w = await open({}, 'review_sdc')
    expect(w.text()).toContain('basic RTL Review')
    expect(w.find('.apply').exists()).toBe(false)
    pick.mockResolvedValue(['/project/clock.sdc'])
    await w.get('[aria-label="Choose Clock constraints"]').trigger('click')
    await flushPromises()
    expect(w.find('.sdc-editor').exists()).toBe(false)
    expect((w.get('#review_sdc').element as HTMLInputElement).value).toBe(
      '/project/clock.sdc',
    )
  })
})
