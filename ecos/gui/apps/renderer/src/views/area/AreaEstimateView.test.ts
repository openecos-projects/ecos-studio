// @vitest-environment happy-dom
import { useI18n } from '@/i18n'
import { flushPromises, mount, enableAutoUnmount } from '@vue/test-utils'
import { ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  summarizePpa,
  type AreaEstimateResult,
  type TimingEstimateResult,
} from '@ecos-studio/shared'
import timingFixture from '../../../../../packages/ai-core/src/__tests__/timing.json'
import {
  analyzePostSynthTiming,
  type EccTimingMeasurementV1,
  estimatePhysicalImplementation,
  type EccAreaMeasurementV1,
} from '@ecos/ai-core'
import fixture from '../../../../../packages/ai-core/src/__tests__/area.json'
import { useNotificationStore } from '@/stores/notificationStore'
import AreaEstimateView from './AreaEstimateView.vue'
import { optimizationPrompt, recentPpa } from './quickPpa'

beforeEach(() => useI18n().setLocale('zh-CN'))
afterEach(() => useI18n().setLocale('en'))

enableAutoUnmount(afterEach)
const run = vi.fn(),
  whatIf = vi.fn(),
  pickDirectory = vi.fn(),
  applyProjectCoreUtil = vi.fn(),
  timingRun = vi.fn(),
  timingWhatIf = vi.fn(),
  timingCancel = vi.fn(),
  pickFiles = vi.fn(),
  cancel = vi.fn(),
  update = vi.fn(),
  openProject = vi.fn(),
  readManifest = vi.fn(),
  readOptionalProjectTextFile = vi.fn(),
  discoverProject = vi.fn(),
  invalidateWorkspaceResources = vi.fn(),
  askCopilot = vi.fn()
const steps = [{ name: 'pre_floorplan' }]
const currentProject = ref<{ name: string; path: string }>()
const workspaceSession = ref({
  state: 'active',
  workspaceId: 'handle',
  sessionId: 's',
  workspaceRevision: 7,
})
vi.mock('@/composables/useAskCopilot', () => ({ useAskCopilot: () => ({ askCopilot }) }))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    currentProject,
    workspaceSession,
    openProject,
    invalidateWorkspaceResources,
  }),
}))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    workspace: { readOptionalProjectTextFile },
    areaEstimate: {
      run,
      whatIf,
      pickFiles,
      pickDirectory,
      cancel,
      applyProjectCoreUtil,
    },
    timingEstimate: { run: timingRun, whatIf: timingWhatIf, cancel: timingCancel },
    projectManagement: {
      readManifest,
      discoverProject,
    },
  }),
}))
const readSnapshot = vi.fn(async () => ({
  directory: '/w',
  flow: { steps },
  parameters: { top_module: 'alu', clock: 'clk', frequency_max: 100 },
}))
vi.mock('@/api/workspaceResources', () => ({
  getWorkspaceRuntimeSnapshotApi: () => readSnapshot(),
}))
vi.mock('@/api/workspace', () => ({
  updateWorkspaceConfigurationApi: (value: unknown) => update(value),
}))

function report(
  status: EccAreaMeasurementV1['status'] = 'complete',
  targetFrequencyMhz = 100,
): AreaEstimateResult {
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
function timingReport(
  mode: 'combined' | 'timing' = 'combined',
  frequency?: number,
): TimingEstimateResult {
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
  recentPpa.clear()
  useNotificationStore().clear()
  workspaceSession.value.workspaceRevision = 7
  timingRun.mockResolvedValue(timingReport())
  timingWhatIf.mockResolvedValue(timingReport('combined', 400))
  vi.clearAllMocks()
  currentProject.value = undefined
  run.mockResolvedValue(report())
  whatIf.mockResolvedValue(report('complete', 200))
  applyProjectCoreUtil.mockImplementation(async ({ projectRoot, coreUtil }) => ({
    projectRoot,
    coreUtil,
  }))
  openProject.mockResolvedValue(true)
  readManifest.mockResolvedValue(null)
  discoverProject.mockResolvedValue(null)
  pickDirectory.mockReset()
})
async function mountAssessment(path = '/area-estimate') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/area-estimate', component: AreaEstimateView },
      { path: '/workspace/home', component: { template: '<div />' } },
      { path: '/projects', component: { template: '<div />' } },
    ],
  })
  await router.push(path)
  const view = mount(AreaEstimateView, {
    attachTo: document.body,
    global: { plugins: [router] },
  })
  return { view, router }
}
async function mountView(path?: string) {
  return (await mountAssessment(path)).view
}
it('renders local measurements, scenario waterfall, all risks and offline fit, then reprojects without ECC', async () => {
  const view = await mountView()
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
    '实测',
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
  const view = await mountView()
  await view.findAll('.mode')[1].trigger('click')
  await view.get('textarea').setValue('module test; endmodule')
  await view.get('form').trigger('submit')
  await flushPromises()
  expect(view.get('[role=alert]').text()).toContain(reason)
  expect(view.text()).not.toContain('预估 Die')
  expect(view.text()).not.toContain('area_only')
})
it('applies only core_util with a revision guard, confirms the update and returns to the workspace', async () => {
  currentProject.value = { name: 'demo', path: '/w' }
  const pending = Promise.withResolvers<{ workspaceRevision: number }>()
  update.mockReturnValueOnce(pending.promise)
  const { view, router } = await mountAssessment('/area-estimate?run=1')
  await flushPromises()
  expect(view.get('header a').text()).toBe('← 返回工作区')
  expect(view.get('header a').attributes('href')).toBe('/workspace/home')
  expect(timingRun).toHaveBeenCalledWith(
    expect.objectContaining({
      workspacePath: '/w',
      topModule: 'alu',
      clockPort: 'clk',
      targetFrequencyMhz: 100,
    }),
  )
  const apply = view.get('section button.primary')
  expect(apply.text()).toBe('应用推荐 core_util 并返回工作区')
  await apply.trigger('click')
  expect(apply.text()).toBe('应用中…')
  expect(router.currentRoute.value.path).toBe('/area-estimate')
  const coreUtil = Number(
    timingReport().physicalEstimate!.scenarios!.recommended.recommendedCoreUtil.toFixed(
      4,
    ),
  )
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({
      workspaceHandle: 'handle',
      expectedWorkspaceRevision: 7,
      configuration: {
        design: {},
        pdk: {},
        parameters: { 'floorplan.core_util': coreUtil },
      },
    }),
  )
  pending.resolve({ workspaceRevision: 8 })
  await flushPromises()
  expect(workspaceSession.value.workspaceRevision).toBe(8)
  expect(invalidateWorkspaceResources).toHaveBeenCalledExactlyOnceWith('all')
  expect(useNotificationStore().notifications.value).toEqual([
    expect.objectContaining({
      title: '已更新工作区配置',
      message: `已将 floorplan.core_util 更新为 ${coreUtil}，已返回工作区（未自动启动流程）。`,
      severity: 'info',
    }),
  ])
  expect(router.currentRoute.value.path).toBe('/workspace/home')
  expect(timingRun).toHaveBeenCalledOnce()
  expect(run).not.toHaveBeenCalled()
})

it('stays on the assessment after a rejected save and blocks applying a timing projection', async () => {
  currentProject.value = { name: 'demo', path: '/w' }
  update.mockRejectedValueOnce(Error('工作区配置版本已变更'))
  const { view, router } = await mountAssessment('/area-estimate?run=1')
  await flushPromises()
  await view.get('section button.primary').trigger('click')
  await flushPromises()
  expect(view.text()).toContain('工作区配置版本已变更')
  expect(router.currentRoute.value.path).toBe('/area-estimate')
  expect(workspaceSession.value.workspaceRevision).toBe(7)
  expect(invalidateWorkspaceResources).not.toHaveBeenCalled()
  expect(useNotificationStore().notifications.value).toEqual([])
  await view.get('[aria-label=时序目标频率]').setValue('400')
  await flushPromises()
  expect(view.get('section button.primary').attributes('disabled')).toBeDefined()
})

it('restores the last workspace summary without synthesis and compares a new run with it', async () => {
  currentProject.value = { name: 'demo', path: '/w' }
  const before = timingReport()
  const after = timingReport('combined', 200)
  after.measurement = {
    ...after.measurement,
    profileId: 'timing-opt-v1',
    areaMeasurement: {
      ...after.measurement.areaMeasurement!,
      mappedStdCellAreaUm2:
        before.measurement.areaMeasurement!.mappedStdCellAreaUm2 * 0.9,
    },
  }
  timingRun.mockResolvedValueOnce(before).mockResolvedValueOnce(after)
  const first = await mountView()
  await flushPromises()
  expect(timingRun).not.toHaveBeenCalled()
  await first.get('form').trigger('submit')
  await flushPromises()
  expect(recentPpa.get('/w')).toEqual([
    {
      estimate: summarizePpa(before),
      workspace: '/w',
      revision: 7,
      targetProfile: 'mpc-frame',
    },
  ])
  expect(first.text()).not.toContain('RTL 修改前 → 修改后')
  first.unmount()

  workspaceSession.value.workspaceRevision = 8
  const view = await mountView()
  await flushPromises()
  expect(timingRun).toHaveBeenCalledOnce()
  const history = view.get('[aria-label="工作区快速评估记录"]')
  expect(history.get('summary').text()).toBe('上次快速评估摘要')
  expect(history.text()).toContain('工作区配置已变更')
  const [rerun, optimize] = history.findAll<HTMLButtonElement>('button')
  expect(rerun.text()).toBe('重新评估')
  expect(optimize.text()).toBe('让 AI 分析并优化关键路径')
  await optimize.trigger('click')
  expect(askCopilot).toHaveBeenLastCalledWith({
    prompt: optimizationPrompt(summarizePpa(before)),
    workspacePath: '/w',
  })
  await view.get('[aria-label=时序策略]').setValue('timing-opt-v1')
  const form = view.get<HTMLFormElement>('form').element
  expect(rerun.element.form).toBe(form)
  // Happy DOM reports a step mismatch for the valid default aspect ratio.
  form.noValidate = true
  rerun.element.click()
  await flushPromises()
  expect(timingRun).toHaveBeenCalledTimes(2)
  expect(history.text()).toContain('RTL 修改前 → 修改后')
  expect(history.text()).toContain('ΔMapped Area -10.00 %')
  expect(history.text()).toContain('两次评估条件不同，差值仅供参考。')
  expect(history.text()).not.toContain('工作区配置已变更')
  await history.get('button').trigger('click')
  expect(askCopilot).toHaveBeenLastCalledWith({
    prompt: optimizationPrompt(summarizePpa(after)),
    workspacePath: '/w',
  })
  await view.get('header button[aria-pressed=false]').trigger('click')
  expect(view.find('[aria-label="工作区快速评估记录"]').exists()).toBe(false)
})
it('keeps picked sources in order and offers cancellation while running', async () => {
  const files = [
    { path: 'first.v', content: 'module a; endmodule' },
    { path: 'second.sv', content: 'module b; endmodule' },
  ]
  pickFiles.mockResolvedValue(files)
  run.mockImplementation(() => new Promise(() => {}))
  const view = await mountView()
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
    const view = await mountView('/area-estimate?run=1')
    await flushPromises()
    expect(view.get('section button.primary').attributes('disabled')).toBeDefined()
    expect(view.text()).toContain('没有 Floorplan')
  } finally {
    steps[0].name = 'pre_floorplan'
  }
})

it('defaults to one combined run with expandable measured paths and reprojects both reports', async () => {
  const view = await mountView()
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
    '建立时间 WNS',
    '建立时间 TNS',
    '建立时间 NVP',
    '6.420 ns',
    '279.33 MHz',
    '非签核 STA',
    '乐观',
    '预期',
    '保守',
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
  const view = await mountView()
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
  const view = await mountView('/area-estimate?run=1')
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
  const view = await mountView()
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
  const view = await mountView()
  await view.get('[aria-label="RTL 编辑器"]').setValue('module test; endmodule')
  await view.get('form').trigger('submit')
  await flushPromises()
  expect(view.get('.timing [role=alert]').text()).toContain('no_constrained_paths')
  expect(view.text()).toContain('检查顶层')
  expect(view.find('.kpis').exists()).toBe(false)
  expect(view.findAll('.scenario-card')).toHaveLength(3)
})

it.each([
  { openPath: undefined, workspacePath: undefined, target: '/projects/alu' },
  {
    openPath: '/w',
    workspacePath: '/projects/alu/build/other',
    target: '/projects/alu/build/other',
  },
])(
  'evaluates a managed project at $target directly without folder picker and applies core_util to project defaults',
  async ({ openPath, workspacePath, target }) => {
    if (openPath) currentProject.value = { name: 'Different project', path: openPath }
    readManifest.mockResolvedValueOnce({
      version: 1,
      project_id: 'alu',
      name: 'ALU',
      design_name: 'alu',
      root_path: '/projects/alu',
      base_design: {
        top_module: 'alu_top',
        clock: 'clk',
        parameters: { frequency_max: 120 },
      },
      workspaces: workspacePath
        ? [{ workspace_id: 'other', workspace_path: workspacePath }]
        : [],
    })
    const query = new URLSearchParams({
      from: 'projects',
      projectRoot: '/projects/alu',
      projectName: 'ALU',
      ...(workspacePath ? { workspacePath, workspaceId: 'other' } : {}),
    })
    const view = await mountView('/area-estimate?' + query)
    await flushPromises()
    const link = view.get('header a')
    expect(link.text()).toBe('← 返回项目管理')
    expect(link.attributes('href')).toBe(
      '/projects?projectRoot=/projects/alu' + (workspacePath ? '&workspaceId=other' : ''),
    )
    expect(view.get('form h2').text()).toBe('ALU')
    expect(view.get('form').text()).toContain(target)
    expect(view.get('form button.primary').text()).toBe('当前项目一键预估')
    expect(view.get('form').text()).not.toContain('系统目录选择器')
    // Prefilled from project.json even without an open active workspace
    expect(readManifest).toHaveBeenCalledWith('/projects/alu')

    await view.get('form').trigger('submit')
    await flushPromises()
    expect(readSnapshot).not.toHaveBeenCalled()
    expect(pickDirectory).not.toHaveBeenCalled()
    expect(timingRun).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        workspacePath: '/projects/alu',
        topModule: 'alu_top',
        clockPort: 'clk',
        targetFrequencyMhz: 120,
      }),
    )
    expect(recentPpa.get('/projects/alu')?.[0]).toMatchObject({
      workspace: target,
      revision: undefined,
    })

    // Project-default apply button is always available without opening/creating a workspace
    await view.get('[data-testid="area-apply-project-default"]').trigger('click')
    await flushPromises()
    const expectedUtil = Number(
      timingReport().physicalEstimate!.scenarios!.recommended.recommendedCoreUtil.toFixed(
        4,
      ),
    )
    expect(applyProjectCoreUtil).toHaveBeenCalledWith({
      projectRoot: '/projects/alu',
      coreUtil: expectedUtil,
    })
    expect(view.text()).toContain(`已写回项目默认 floorplan.core_util = ${expectedUtil}`)
    if (workspacePath) {
      expect(view.find('[data-testid="area-apply-target-workspace"]').exists()).toBe(true)
      expect(view.find('[data-testid="area-create-workspace-with-util"]').exists()).toBe(
        false,
      )
    } else {
      expect(view.find('[data-testid="area-create-workspace-with-util"]').exists()).toBe(
        true,
      )
    }
    expect(update).not.toHaveBeenCalled()
  },
)

it('applies recommended core_util directly to a selected project workspace by opening it on demand', async () => {
  update.mockResolvedValueOnce({ workspaceRevision: 9 })
  const { view, router } = await mountAssessment(
    '/area-estimate?from=projects&projectRoot=/projects/alu&projectName=ALU&workspacePath=/projects/alu/ws_0001&workspaceId=ws_0001',
  )
  await flushPromises()
  await view.get('form').trigger('submit')
  await flushPromises()
  await view.get('[data-testid="area-apply-target-workspace"]').trigger('click')
  await flushPromises()
  expect(openProject).toHaveBeenCalledWith(
    expect.objectContaining({ path: '/projects/alu/ws_0001' }),
    { projectContext: { projectRoot: '/projects/alu', projectName: 'ALU' } },
  )
  expect(update).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ workspaceHandle: 'handle', expectedWorkspaceRevision: 7 }),
  )
  expect(router.currentRoute.value.path).toBe('/workspace/home')
})

it('preserves the assessment when opening the target activates its session during apply', async () => {
  openProject.mockImplementationOnce(async (project) => {
    currentProject.value = { name: project.name, path: project.path }
    await flushPromises()
    return true
  })
  update.mockRejectedValueOnce(Error('write failed'))
  const { view } = await mountAssessment(
    '/area-estimate?from=projects&projectRoot=/projects/alu&workspacePath=/projects/alu/ws_0001&workspaceId=ws_0001',
  )
  await flushPromises()
  await view.get('form').trigger('submit')
  await flushPromises()
  await view.get('[data-testid="area-apply-target-workspace"]').trigger('click')
  await vi.waitFor(() => expect(update).toHaveBeenCalledOnce())
  expect(view.text()).toContain('write failed')
})

it('uses a matching open workspace revision when entering from project management', async () => {
  currentProject.value = { name: 'Workspace', path: '/w' }
  update.mockResolvedValueOnce({ workspaceRevision: 8 })
  const { view, router } = await mountAssessment(
    '/area-estimate?from=projects&projectRoot=/projects/alu&workspacePath=/w&workspaceId=main',
  )
  await flushPromises()
  expect(view.get('form h2').text()).toBe('alu')
  expect(view.get('header a').attributes('href')).toBe(
    '/projects?projectRoot=/projects/alu&workspaceId=main',
  )
  expect(readSnapshot).toHaveBeenCalledOnce()
  await view.get('form').trigger('submit')
  await flushPromises()
  expect(pickDirectory).not.toHaveBeenCalled()
  expect(recentPpa.get('/w')?.[0]?.revision).toBe(7)
  await view.get('section button.primary').trigger('click')
  await flushPromises()
  expect(update).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ workspaceHandle: 'handle', expectedWorkspaceRevision: 7 }),
  )
  expect(router.currentRoute.value.path).toBe('/workspace/home')
})

it('opens the target workspace before asking Copilot when entering from project management', async () => {
  const result = timingReport()
  timingRun.mockResolvedValueOnce(result)
  currentProject.value = { name: 'Different project', path: '/w' }
  const view = await mountView(
    '/area-estimate?from=projects&projectRoot=/projects/alu&projectName=ALU&workspacePath=/projects/alu/ws_0001&workspaceId=ws_0001',
  )
  await flushPromises()
  await view.get('form').trigger('submit')
  await flushPromises()

  const askButton = view.get<HTMLButtonElement>('[data-testid="area-ask-copilot-latest"]')
  expect(askButton.element.disabled).toBe(false)
  expect(askButton.attributes('title')).toBeUndefined()

  openProject.mockResolvedValueOnce(false)
  await askButton.trigger('click')
  await flushPromises()
  expect(openProject).toHaveBeenCalledTimes(1)
  expect(askCopilot).not.toHaveBeenCalled()

  openProject.mockImplementationOnce(async (project) => {
    currentProject.value = { name: project.name, path: project.path }
    return true
  })
  await askButton.trigger('click')
  await flushPromises()
  expect(openProject).toHaveBeenLastCalledWith(
    expect.objectContaining({ path: '/projects/alu/ws_0001' }),
    { projectContext: { projectRoot: '/projects/alu', projectName: 'ALU' } },
  )
  expect(askCopilot).toHaveBeenCalledExactlyOnceWith({
    prompt: optimizationPrompt(summarizePpa(result)),
    workspacePath: '/projects/alu/ws_0001',
  })
})

it('disables the AI analysis button with a clear tooltip when a project has no workspace', async () => {
  readManifest.mockResolvedValueOnce({
    version: 1,
    project_id: 'alu',
    name: 'ALU',
    design_name: 'alu',
    root_path: '/projects/alu',
    base_design: {
      top_module: 'alu_top',
      clock: 'clk',
      parameters: { frequency_max: 120 },
    },
    workspaces: [],
  })
  const view = await mountView(
    '/area-estimate?from=projects&projectRoot=/projects/alu&projectName=ALU',
  )
  await flushPromises()
  await view.get('form').trigger('submit')
  await flushPromises()

  const askButton = view.get<HTMLButtonElement>('[data-testid="area-ask-copilot-latest"]')
  expect(askButton.element.disabled).toBe(true)
  expect(askButton.attributes('title')).toBe('请先新建并打开工作区后使用 AI 分析')
  await askButton.trigger('click')
  await flushPromises()
  expect(openProject).not.toHaveBeenCalled()
  expect(askCopilot).not.toHaveBeenCalled()
})

it('prefills the project clock budget from ecc.toml without a workspace', async () => {
  readOptionalProjectTextFile.mockResolvedValueOnce(
    '[design]\nfrequency_mhz = 375\ntop = "macros"',
  )
  const view = await mountView('/area-estimate?from=projects&projectRoot=/projects/chip')
  await flushPromises()
  expect(readOptionalProjectTextFile).toHaveBeenCalledWith('/projects/chip/ecc.toml')
  expect(view.get('input[placeholder="默认预算"]').element).toHaveProperty('value', '375')
  await view.get('form').trigger('submit')
  expect(timingRun).toHaveBeenCalledWith(
    expect.objectContaining({
      topModule: 'macros',
      targetFrequencyMhz: 375,
    }),
  )
})

it('shows the timing timeout message when the bridge returns no synthesis facts', async () => {
  timingRun.mockRejectedValueOnce({
    code: 'ECC_TIMING_ESTIMATE_TIMEOUT',
    message: 'STA timeout',
  })
  currentProject.value = { name: 'alu', path: '/w' }
  const view = await mountView('/area-estimate?run=1')
  await flushPromises()
  expect(view.get('[role="alert"]').text()).toContain('STA timeout')
})

it('shows legacy synthesis statistics without enabling projections and clears them on retry', async () => {
  timingRun.mockRejectedValueOnce(
    Object.assign(new Error('STA timeout'), {
      code: 'ECC_TIMING_ESTIMATE_TIMEOUT',
      details: {
        stage: 'post_synth_sta',
        yosysAreaUm2: 123.5,
        cellCount: 94858,
        macroCount: 0,
      },
    }),
  )
  currentProject.value = { name: 'alu', path: '/w' }
  const view = await mountView('/area-estimate?run=1')
  await flushPromises()
  const panel = '[aria-label="综合实测统计"]'
  expect(view.get(panel).text()).toMatch(/STA 超时.*123.5.*94858.*宏单元 0/)
  expect(view.text()).not.toContain('建立时间 WNS')
  expect(view.find('[role="alert"]').exists()).toBe(false)
  await view.get('form').trigger('submit')
  await flushPromises()
  expect(view.find(panel).exists()).toBe(false)
})

it('shows measured area and macro counts when STA times out', async () => {
  const result = timingReport()
  result.measurement = {
    ...result.measurement,
    status: 'sta_failed',
    postSynthSta: null,
    criticalPaths: [],
    warnings: ['Post-Synth STA 超时'],
  }
  result.timingAnalysis = analyzePostSynthTiming({ measurement: result.measurement })
  timingRun.mockResolvedValueOnce(result)
  currentProject.value = { name: 'alu', path: '/w' }
  const view = await mountView('/area-estimate?run=1')
  await flushPromises()
  expect(view.text()).toContain('STA 超时')
  expect(view.text()).toContain('综合实测标准单元面积')
  expect(view.text()).toContain('宏单元')
  expect(view.text()).not.toContain('建立时间 WNS')
})

it('switches estimate modes and editor labels without replacing the RTL buffer', async () => {
  const { setLocale } = useI18n()
  setLocale('en')
  const view = await mountView()
  const text = view.get('textarea')
  const rtl = 'module demo; // 保存\nendmodule'
  await text.setValue(rtl)
  expect(view.get('h1').text()).toBe('RTL Quick Estimate')
  const modes = view.findAll('.mode').map((button) => button.text())
  expect(modes.join(' ')).not.toMatch(/\p{Script=Han}/u)
  setLocale('zh-CN')
  await flushPromises()
  expect(view.get('h1').text()).toBe('RTL 快速评估')
  expect(view.get('.mode').text()).toContain('面积')
  setLocale('en')
  await flushPromises()
  expect(view.findAll('.mode').map((button) => button.text())).toEqual(modes)
  expect(view.get('textarea').element).toBe(text.element)
  expect((text.element as HTMLTextAreaElement).value).toBe(rtl)
})
