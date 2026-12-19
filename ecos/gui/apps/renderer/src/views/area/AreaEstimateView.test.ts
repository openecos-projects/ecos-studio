// @vitest-environment happy-dom
import { flushPromises, mount, enableAutoUnmount } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { estimatePhysicalImplementation, type EccAreaMeasurementV1 } from '@ecos/ai-core'
import fixture from '../../../../../packages/ai-core/src/__tests__/area.json'
import AreaEstimateView from './AreaEstimateView.vue'

enableAutoUnmount(afterEach)
const run = vi.fn(),
  whatIf = vi.fn(),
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
  getDesktopApi: () => ({ areaEstimate: { run, whatIf, pickFiles, cancel } }),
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
beforeEach(() => {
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
  expect(run).toHaveBeenCalledWith(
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
            report().physicalEstimate.scenarios?.recommended.recommendedCoreUtil.toFixed(
              4,
            ),
          ),
        },
      },
    }),
  )
  expect(view.text()).toContain('已应用推荐')
  await view.findAll('input[type=range]')[2].setValue('200')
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
