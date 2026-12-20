// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import ExperimentCard from './ExperimentCard.vue'
import ReceiptActions from './ReceiptActions.vue'

const { experimentReadiness, exportReceipt, saveFile } = vi.hoisted(() => ({
  experimentReadiness: vi.fn(),
  exportReceipt: vi.fn(),
  saveFile: vi.fn(),
}))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    workspace: { experimentReadiness, exportReceipt },
    dialog: { saveFile },
  }),
}))
const readiness = {
  cores: 8,
  freeRamBytes: 5 * 2 ** 30,
  freeDiskBytes: 6 * 2 ** 30,
  gateEquivalents: 15001,
  ecc: 'ready',
  pdk: 'missing',
  activeSteps: ['synthesis', 'pre_floorplan', 'sta', 'emir'],
  skippedSteps: ['drc'],
  resumeStep: 'pre_floorplan',
  hardMacros: true,
  missingChecks: ['drc', 'lvs'],
  emir: 'synthetic',
}
it('shows resource pressure, actual selected steps, hard macro risks and incomplete SDC', async () => {
  experimentReadiness.mockResolvedValueOnce(readiness)
  const wrapper = mount(ExperimentCard, {
    props: {
      handle: 'h',
      range: { fromStep: 'preFloorplan' },
      config: {
        sdcText:
          'create_clock -period 10 [get_ports clk]\nset_input_delay 1\n# set_output_delay 5',
      },
    },
  })
  await flushPromises()
  for (const message of [
    '8 CPU',
    '5.0 GiB',
    '6.0 GiB',
    '>15k GE',
    'Check capacity',
    'ECC ready',
    'PDK missing',
    'pre_floorplan → emir',
    'skip_steps · drc',
    'Hard macros without macro placement',
    'create_clock ✓',
    'set_input_delay ✓',
    'set_output_delay —',
    'synthetic technology',
    'no foundry signoff',
  ])
    expect(wrapper.text()).toContain(message)
  await wrapper.setProps({ range: { toStep: 'sta' } })
  expect(wrapper.text()).toContain('EMIR · excluded')
  expect(wrapper.text()).toContain('pre_floorplan → sta')
  wrapper.unmount()
})
it('uses named design hints only without measured GE, and clears stale readings on failure', async () => {
  experimentReadiness
    .mockResolvedValueOnce({
      ...readiness,
      gateEquivalents: 15000,
      largeDesignHint: true,
    })
    .mockResolvedValueOnce({ ...readiness, gateEquivalents: null, largeDesignHint: true })
    .mockRejectedValueOnce(Error('offline'))
  const wrapper = mount(ExperimentCard, { props: { handle: 'ws' } })
  await flushPromises()
  expect(wrapper.text()).not.toContain('Large design')
  await wrapper.setProps({ handle: 'ws2' })
  await flushPromises()
  expect(wrapper.text()).toContain('Large design')
  await wrapper.setProps({ handle: 'ws3' })
  await flushPromises()
  expect(wrapper.text()).toContain('Readiness unavailable')
  expect(wrapper.text()).not.toContain('ECC ready')
  wrapper.unmount()
})
it('copies Markdown and saves exactly the chosen receipt through the native dialog', async () => {
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  exportReceipt.mockResolvedValue({ markdown: '# Receipt', json: '{}' })
  saveFile.mockResolvedValue('file')
  const wrapper = mount(ReceiptActions, { props: { handle: 'ws' } })
  const [copy, save] = wrapper.findAll('button')
  await copy.trigger('click')
  await flushPromises()
  expect(exportReceipt).toHaveBeenCalledWith('ws')
  expect(write).toHaveBeenCalledWith('# Receipt')
  for (const format of ['json', 'md']) {
    await wrapper.get('select').setValue(format)
    await save.trigger('click')
    await flushPromises()
    expect(saveFile).toHaveBeenLastCalledWith(
      expect.objectContaining({
        defaultPath: 'ecc-experiment-receipt.' + format,
        content: format === 'md' ? '# Receipt' : '{}',
      }),
    )
  }
  exportReceipt.mockRejectedValueOnce(Error('private'))
  await copy.trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('export failed')
  expect(write).toHaveBeenCalledOnce()
  write.mockRestore()
  wrapper.unmount()
})
