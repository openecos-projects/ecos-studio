// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import PreRunPreflightDialog from './PreRunPreflightDialog.vue'
import ExperimentCard from './ExperimentCard.vue'
import ReceiptActions from './ReceiptActions.vue'

const { experimentReadiness, previewSlim, slimIntermediates, exportReceipt, saveFile } =
  vi.hoisted(() => ({
    experimentReadiness: vi.fn(),
    previewSlim: vi.fn(),
    slimIntermediates: vi.fn(),
    exportReceipt: vi.fn(),
    saveFile: vi.fn(),
  }))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    workspace: { experimentReadiness, previewSlim, slimIntermediates, exportReceipt },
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
it.each(['rejection', 'timeout'])(
  'releases preflight after %s and lets the user retry',
  async (failure) => {
    vi.useFakeTimers()
    const stalled = Promise.withResolvers<typeof readiness>()
    experimentReadiness
      .mockImplementationOnce(() =>
        failure === 'timeout' ? stalled.promise : Promise.reject(Error('offline')),
      )
      .mockResolvedValueOnce(readiness)
    const wrapper = mount(PreRunPreflightDialog, {
      props: { visible: true, handle: 'ws', canRun: true, issues: [] },
      global: { stubs: { Dialog: { template: '<div><slot/></div>' } } },
    })
    try {
      await vi.advanceTimersByTimeAsync(0)
      if (failure === 'timeout') {
        expect(wrapper.get('.wb-primary').attributes('disabled')).toBeDefined()
        await vi.advanceTimersByTimeAsync(15000)
      }
      expect(wrapper.text()).not.toContain('Checking local resources')
      expect(wrapper.get('[role=alert]').text()).toContain('Readiness unavailable')
      expect(wrapper.get('.wb-primary').attributes('disabled')).toBeUndefined()
      await wrapper.get('[role=alert] button').trigger('click')
      await flushPromises()
      stalled.resolve({ ...readiness, cores: 99 })
      await flushPromises()
      expect(wrapper.text()).toContain('8 CPU')
      expect(wrapper.text()).not.toContain('99 CPU')
      await wrapper.findAll('button').at(-2)!.trigger('click')
      expect(wrapper.emitted('close')).toHaveLength(1)
    } finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  },
)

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
    'Pre-floorplan → EMIR',
    'skip_steps · DRC',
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
  expect(wrapper.text()).toContain('Pre-floorplan → STA')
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

it('opens a preview from disk warnings, cancels safely, confirms and refreshes project space', async () => {
  const data = { ...readiness, slimCandidates: [{ id: 'old', name: 'Baseline' }] }
  experimentReadiness
    .mockResolvedValueOnce({ ...data, diskWatermark: 'yellow', diskUsedPercent: 70 })
    .mockResolvedValueOnce({ ...data, diskWatermark: 'red', diskUsedPercent: 85 })
    .mockResolvedValueOnce({ ...data, diskWatermark: 'green', diskUsedPercent: 69 })
  previewSlim.mockResolvedValue({
    previewId: 'plan',
    targetPaths: ['route/output/top.odb'],
    reclaimableBytes: 300,
    preservedSummary: { files: 4 },
  })
  slimIntermediates.mockResolvedValue({ freedBytes: 300, preservedFiles: [] })
  const wrapper = mount(ExperimentCard, { props: { handle: 'ws' } })
  await flushPromises()
  expect(wrapper.text()).toContain('70% · Yellow')
  await wrapper.setProps({ handle: 'ws2' })
  await flushPromises()
  expect(wrapper.text()).toContain('85% · Red')
  expect(wrapper.get('button').text()).toContain('Free space')
  await wrapper.get('button').trigger('click')
  await flushPromises()
  expect(previewSlim).toHaveBeenCalledWith('ws2', 'old')
  expect(wrapper.text()).toContain('route/output/top.odb')
  await wrapper.get('button').trigger('click')
  expect(slimIntermediates).not.toHaveBeenCalled()
  await wrapper.get('button').trigger('click')
  await flushPromises()
  await wrapper.findAll('button')[1].trigger('click')
  await flushPromises()
  expect(slimIntermediates).toHaveBeenCalledWith('ws2', 'old', 'plan')
  expect(wrapper.text()).toContain('Freed 300 B')
  expect(wrapper.text()).toContain('69% · Green')
  wrapper.unmount()
})
