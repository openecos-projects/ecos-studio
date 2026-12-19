// @vitest-environment happy-dom
import { flushPromises, mount, enableAutoUnmount } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import timingFixture from '../../../../../packages/ai-core/src/__tests__/timing.json'
import {
  analyzePostSynthTiming,
  type EccTimingMeasurementV1,
  estimatePhysicalImplementation,
  type EccAreaMeasurementV1,
} from '@ecos/ai-core'
import fixture from '../../../../../packages/ai-core/src/__tests__/area.json'
import AreaEstimateView from './AreaEstimateView.vue'

enableAutoUnmount(afterEach)
const run = vi.fn(),
  whatIf = vi.fn(),
  pickDirectory = vi.fn(),
  timingRun = vi.fn(),
  timingWhatIf = vi.fn(),
  timingCancel = vi.fn(),
  pickFiles = vi.fn(),
  cancel = vi.fn(),
  update = vi.fn()
const steps = [{ name: 'pre_floorplan' }]
const currentProject = ref<{ name: string; path: string }>()
const workspaceSession = ref({
  workspaceId: 'handle',
  sessionId: 's',
  workspaceRevision: 7,
})
vi.mock('vue-router', () => ({ useRoute: () => ({ query: { run: '1' } }) }))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    currentProject,
    workspaceSession,
    invalidateWorkspaceResources: vi.fn(),
  }),
}))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    areaEstimate: { run, whatIf, pickFiles, pickDirectory, cancel },
    timingEstimate: { run: timingRun, whatIf: timingWhatIf, cancel: timingCancel },
  }),
}))
vi.mock('@/api/workspaceResources', () => ({
  getWorkspaceRuntimeSnapshotApi: async () => ({
    directory: '/w',
    flow: { steps },
    parameters: { top_module: 'alu', clock: 'clk', frequency_max: 100 },
  }),
}))
vi.mock('@/api/workspace', () => ({
  updateWorkspaceConfigurationApi: (value: unknown) => update(value),
}))

function report(
  status: EccAreaMeasurementV1['status'] = 'complete',
  targetFrequencyMhz = 100,
) {
  const measurement = { ...fixture, status } as EccAreaMeasurementV1
  const physicalEstimate = estimatePhysicalImplementation({
    measurement,
    targetProfile: 'mpc-frame',
    targetFrequencyMhz,
  })
  return {
    measurement,
    physicalEstimate,
    snapshotId: 'snapshot',
    fit: physicalEstimate.scenarios
      ? {
          profile: 'mpc-frame',
          pricingMode: 'area_only',
          blockingReasons: [],
          advisories: [],
          disclaimer: '不构成流片签核保证或正式报价',
        }
      : null,
  }
}
function timingReport(mode: 'combined' | 'timing' = 'combined', frequency?: number) {
  const measurement = timingFixture as EccTimingMeasurementV1
  return {
    ...report(),
    mode,
    measurement,
    timingAnalysis: analyzePostSynthTiming({
      measurement,
      overrideTargetFrequencyMhz: frequency,
    }),
    physicalEstimate:
      mode === 'timing'
        ? null
        : estimatePhysicalImplementation({
            measurement: measurement.areaMeasurement!,
            targetProfile: 'mpc-frame',
            targetFrequencyMhz: frequency,
          }),
  }
}
beforeEach(() => {
  workspaceSession.value.workspaceRevision = 7
  timingRun.mockResolvedValue(timingReport())
  timingWhatIf.mockResolvedValue(timingReport('combined', 400))
  vi.clearAllMocks()
  currentProject.value = undefined
  run.mockResolvedValue(report())
  whatIf.mockResolvedValue(report('complete', 200))
})
function mountView() {
  return mount(AreaEstimateView, { global: { stubs: { RouterLink: true } } })
}
it('renders local measurements, scenario waterfall, all risks and offline fit, then reprojects without ECC', async () => {
  const view = mountView()
  await view.findAll('.mode')[1].trigger('click')
  await view.get('textarea').setValue('module test; endmodule')
  await view.get('form').trigger('submit')
  await flushPromises()
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      files: [{ path: 'design.sv', content: 'module test; endmodule' }],
    }),
  )
  for (const text of [
    'Measured',
    '1.44',
    '非 STA',
    'Compact',
    'Recommended',
    'Headroom',
    'area_only',
    '不构成流片签核保证',
    'limited_evidence',
  ])
    expect(view.text()).toContain(text)
  expect(view.findAll('.increment')).toHaveLength(10)
  expect(view.findAll('.risk')).toHaveLength(7)
  await view.findAll('input[type=range]')[2].setValue('200')
  await flushPromises()
  expect(whatIf).toHaveBeenCalledWith(
    expect.objectContaining({ snapshotId: 'snapshot', targetFrequencyMhz: 200 }),
  )
  expect(view.text()).toContain('固定综合快照投影 · 需重新综合确认')
  expect(run).toHaveBeenCalledTimes(1)
  expect(view.text()).not.toContain('应用推荐')
  await view.get('textarea').setValue('changed')
  expect(view.text()).not.toContain('area_only')
})
it.each([
  ['unmapped_memory', '$mem'],
  ['unresolved_blackbox', 'UNRESOLVED_MACRO_GEOMETRY'],
] as const)('hides die totals and fit for %s', async (status, reason) => {
  run.mockResolvedValue(report(status))
  const view = mountView()
  await view.findAll('.mode')[1].trigger('click')
  await view.get('textarea').setValue('module test; endmodule')
  await view.get('form').trigger('submit')
  await flushPromises()
  expect(view.get('[role=alert]').text()).toContain(reason)
  expect(view.text()).not.toContain('预估 Die')
  expect(view.text()).not.toContain('area_only')
})
it('submits the active workspace with its clock settings and applies only core_util with a revision guard', async () => {
  currentProject.value = { name: 'demo', path: '/w' }
  update.mockResolvedValue({ workspaceRevision: 8 })
  const view = mountView()
  await flushPromises()
  expect(timingRun).toHaveBeenCalledWith(
    expect.objectContaining({
      workspacePath: '/w',
      topModule: 'alu',
      clockPort: 'clk',
      targetFrequencyMhz: 100,
    }),
  )
  await view.get('section button.primary').trigger('click')
  await flushPromises()
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({
      workspaceHandle: 'handle',
      expectedWorkspaceRevision: 7,
      configuration: {
        design: {},
        pdk: {},
        parameters: {
          'floorplan.core_util': Number(
            timingReport().physicalEstimate!.scenarios?.recommended.recommendedCoreUtil.toFixed(
              4,
            ),
          ),
        },
      },
    }),
  )
  expect(view.text()).toContain('已应用推荐')
  await view.get('[aria-label=时序目标频率]').setValue('400')
  await flushPromises()
  expect(view.get('section button.primary').attributes('disabled')).toBeDefined()
})
it('keeps picked sources in order and offers cancellation while running', async () => {
  const files = [
    { path: 'first.v', content: 'module a; endmodule' },
    { path: 'second.sv', content: 'module b; endmodule' },
  ]
  pickFiles.mockResolvedValue(files)
  run.mockImplementation(() => new Promise(() => {}))
  const view = mountView()
  await view.findAll('.mode')[1].trigger('click')
  await view.get('form button[type=button]').trigger('click')
  await flushPromises()
  await view.get('form').trigger('submit')
  expect(run).toHaveBeenCalledWith(expect.objectContaining({ files }))
  await view.get('[role=status] button').trigger('click')
  expect(cancel).toHaveBeenCalledOnce()
})

it('requires a floorplanning flow to apply core_util', async () => {
  currentProject.value = { name: 'demo', path: '/w' }
  steps[0].name = 'synthesis'
  try {
    const view = mountView()
    await flushPromises()
    expect(view.get('section button.primary').attributes('disabled')).toBeDefined()
    expect(view.text()).toContain('没有 Floorplan')
  } finally {
    steps[0].name = 'pre_floorplan'
  }
})

it('defaults to one combined run with expandable measured paths and reprojects both reports', async () => {
  const view = mountView()
  expect(view.findAll('.mode')[0].attributes('aria-pressed')).toBe('true')
  await view.get('[aria-label="RTL 编辑器"]').setValue('module test; endmodule')
  await view.get('form').trigger('submit')
  await flushPromises()
  expect(timingRun).toHaveBeenCalledWith(
    expect.objectContaining({
      mode: 'combined',
      profile: 'fast-timing-v1',
      topPaths: 10,
    }),
  )
  expect(run).not.toHaveBeenCalled()
  expect(view.findAll('.path-group')).toHaveLength(4)
  for (const text of [
    'Setup WNS',
    'Setup TNS',
    'Setup NVP',
    '6.420 ns',
    '279.33 MHz',
    '非签核 STA',
    'Optimistic',
    'Expected',
    'Conservative',
    'DELAY 1',
    'Fanout',
    'RTL 优化建议',
    'area_only',
  ])
    expect(view.text()).toContain(text)
  expect(view.text()).not.toContain('BALANCE 0')
  expect(view.get('details summary').text()).toContain('a/Q → b/D')
  expect(view.get('details').text()).toContain('INV')
  await view.get('[aria-label=时序目标频率]').setValue('400')
  await flushPromises()
  expect(timingWhatIf).toHaveBeenCalledWith(
    expect.objectContaining({ snapshotId: 'snapshot', targetFrequencyMhz: 400 }),
  )
  expect(view.text()).toContain('-1.080 ns')
  expect(view.text()).toContain('仅基于当前综合网表推算，切换频率后建议重新综合验证')
  expect(view.text()).toContain('固定综合快照投影')
  expect(timingRun).toHaveBeenCalledOnce()
  await view.findAll('.mode')[1].trigger('click')
  expect(view.find('.timing').exists()).toBe(false)
  expect(view.find('.scenario-card').exists()).toBe(false)
})

it('uses the local directory and SDC in timing-only mode without area controls', async () => {
  timingRun.mockResolvedValue(timingReport('timing'))
  pickDirectory.mockResolvedValue('/design')
  const view = mountView()
  await view.findAll('.mode')[2].trigger('click')
  await view.findAll('form button[type=button]')[1].trigger('click')
  await flushPromises()
  expect(view.text()).toContain('/design')
  await view.get('[aria-label=时序策略]').setValue('timing-opt-v1')
  await view
    .get('[aria-label="SDC 约束"]')
    .setValue('create_clock -period 10 [get_ports clk]')
  await view.get('form').trigger('submit')
  await flushPromises()
  expect(timingRun).toHaveBeenCalledWith(
    expect.objectContaining({
      workspacePath: '/design',
      mode: 'timing',
      profile: 'timing-opt-v1',
      sdcContent: 'create_clock -period 10 [get_ports clk]',
    }),
  )
  expect(view.find('.timing').exists()).toBe(true)
  expect(view.find('.scenario-card').exists()).toBe(false)
  expect(view.text()).not.toContain('area_only')
})

it('switches the waterfall, preserves per-scenario utilization and applies the selected core_util', async () => {
  currentProject.value = { name: 'demo', path: '/w' }
  timingWhatIf.mockResolvedValue(timingReport())
  update.mockResolvedValue({ workspaceRevision: 8 })
  const view = mountView()
  await flushPromises()
  for (const name of ['compact', 'recommended', 'headroom']) {
    await view.get('input[value=' + name + ']').setValue()
    expect(view.get('.scenario-card.selected').text().toLowerCase()).toContain(name)
    expect(view.text().toLowerCase()).toContain(
      name +
        ' · ' +
        { compact: '紧凑', recommended: '推荐', headroom: '裕量' }[name] +
        ' · 面积瀑布',
    )
  }
  await view.get('.cards input[type=range]').setValue('55')
  await flushPromises()
  expect(timingWhatIf).toHaveBeenCalledWith(
    expect.objectContaining({ overrideUtilizations: { headroom: 0.55 } }),
  )
  await view.get('section button.primary').trigger('click')
  expect(update.mock.calls[0][0].configuration.parameters).toEqual({
    'floorplan.core_util': Number(
      timingReport().physicalEstimate!.scenarios!.headroom.recommendedCoreUtil.toFixed(4),
    ),
  })
})

it('discards a delayed timing projection after selecting area-only mode', async () => {
  const pending = Promise.withResolvers<ReturnType<typeof timingReport>>()
  timingWhatIf.mockReturnValueOnce(pending.promise)
  const view = mountView()
  await view.get('[aria-label="RTL 编辑器"]').setValue('module test; endmodule')
  await view.get('form').trigger('submit')
  await flushPromises()
  await view.get('[aria-label=时序目标频率]').setValue('400')
  await view.findAll('.mode')[1].trigger('click')
  pending.resolve(timingReport('combined', 400))
  await flushPromises()
  expect(view.find('.timing').exists()).toBe(false)
  expect(view.find('.scenario-card').exists()).toBe(false)
})

it('keeps combined area available when STA cannot constrain paths', async () => {
  const result = timingReport()
  const measurement = {
    ...result.measurement,
    status: 'no_constrained_paths' as const,
    postSynthSta: null,
    criticalPaths: [],
  }
  timingRun.mockResolvedValue({
    ...result,
    measurement,
    timingAnalysis: analyzePostSynthTiming({ measurement }),
  })
  const view = mountView()
  await view.get('[aria-label="RTL 编辑器"]').setValue('module test; endmodule')
  await view.get('form').trigger('submit')
  await flushPromises()
  expect(view.get('.timing [role=alert]').text()).toContain('no_constrained_paths')
  expect(view.text()).toContain('检查顶层')
  expect(view.find('.kpis').exists()).toBe(false)
  expect(view.findAll('.scenario-card')).toHaveLength(3)
})
