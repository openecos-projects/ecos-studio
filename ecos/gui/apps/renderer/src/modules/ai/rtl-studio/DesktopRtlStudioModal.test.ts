// @vitest-environment happy-dom
import { installDomTranslator } from '@/i18n/dom'
import { useI18n } from '@/i18n'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RTL_STUDIO_OFFLINE_TEMPLATES } from '@ecos/ai-core/rtl-studio'
import DesktopRtlStudioModal from './DesktopRtlStudioModal.vue'
const {
  generateDraft,
  loadProjectRtlContext,
  previewDraft,
  simulateDraft,
  applyDraft,
  pickLocalRtl,
  openProject,
  openSettings,
  push,
  config,
} = vi.hoisted(() => ({
  generateDraft: vi.fn(),
  loadProjectRtlContext: vi.fn(),
  previewDraft: vi.fn(),
  simulateDraft: vi.fn(),
  applyDraft: vi.fn(),
  pickLocalRtl: vi.fn(),
  openProject: vi.fn(),
  openSettings: vi.fn(),
  push: vi.fn(),
  config: { mode: 'byok', sourceKind: 'offline', model: 'rtl' },
}))
vi.mock('@/api/aiWorkspace', () => ({
  aiWorkspaceApi: {
    generateDraft,
    loadProjectRtlContext,
    previewDraft,
    simulateDraft,
    applyDraft,
    pickLocalRtl,
  },
}))
vi.mock('@/utils/projectHistory', () => ({ rememberProjectHistoryEntry: vi.fn() }))
vi.mock('@/composables/useWorkspace', () => ({ useWorkspace: () => ({ openProject }) }))
vi.mock('@/stores/copilotStore', () => ({
  useCopilotStore: () => ({ status: { config }, openSettings }),
}))
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
beforeEach(() => useI18n().setLocale('zh-CN'))
afterEach(() => useI18n().setLocale('en'))

enableAutoUnmount(afterEach)
const template = RTL_STUDIO_OFFLINE_TEMPLATES.sync_counter_8bit!
const [rtl, tb] = template.files.map(({ path, content }) => ({ path, content }))
const simulation = {
  available: true,
  simulatorAvailable: true,
  passed: true,
  summary: 'PASS',
}
const draft = {
  topModule: template.topModule,
  testbenchTop: 'tb_' + template.topModule,
  files: [rtl],
  testbench: tb,
  source: 'offline-template',
  fastcheck: { available: true, passed: true },
  simulation,
}
beforeEach(() => {
  vi.resetAllMocks()
  config.sourceKind = 'offline'
  generateDraft.mockResolvedValue(draft)
  loadProjectRtlContext.mockResolvedValue({ files: [] })
  previewDraft.mockResolvedValue({
    filePreviews: [rtl, tb].map(({ path }) => ({
      path,
      status: 'create',
      addedLines: 1,
      removedLines: 0,
      unifiedDiff: '',
    })),
  })
  simulateDraft.mockResolvedValue({
    ...simulation,
    passed: false,
    summary: '自检失败',
    output: 'FAIL expected pulse',
  })
  pickLocalRtl.mockResolvedValue({ paths: ['/work'] })
  openProject.mockResolvedValue(true)
  applyDraft.mockResolvedValue({
    project: { projectPath: '/work/chip', workspaceId: 'main' },
  })
})
it('uses offline templates, offers model settings and reports missing tools honestly', async () => {
  generateDraft.mockResolvedValue({
    ...draft,
    simulation: { simulatorAvailable: false, passed: false },
  })
  const modal = mount(DesktopRtlStudioModal)
  expect(modal.get('input[value=llm]').attributes('disabled')).toBeDefined()
  await modal.get('.ai-btn.primary').trigger('click')
  await flushPromises()
  expect(generateDraft).toHaveBeenCalledWith(
    expect.objectContaining({
      source: 'offline-template',
      template: 'sync_counter_8bit',
    }),
  )
  expect(modal.text()).toContain('本机未安装 iverilog / vvp · 未验证')
  expect(modal.get('footer button').attributes('disabled')).toBeDefined()
  await modal
    .findAll('button')
    .find((b) => b.text() === '模型设置')!
    .trigger('click')
  expect(openSettings).toHaveBeenCalledOnce()
  expect(modal.get('[role=tabpanel] textarea').element).toHaveProperty(
    'value',
    rtl.content,
  )
  expect(modal.get('footer button').attributes('disabled')).toBeDefined()
  expect(modal.emitted('close')).toBeUndefined()
})
it('translates the testbench tab on asynchronous draft load while preserving its path', async () => {
  useI18n().setLocale('en')
  const stop = installDomTranslator()
  try {
    const modal = mount(DesktopRtlStudioModal, {
      attachTo: document.body,
      props: { example: true },
    })
    await flushPromises()
    const tab = modal.findAll('[role=tab]')[1]
    await vi.waitFor(() => expect(tab.get('small').text()).toBe('Testbench'))
    expect(tab.text()).toContain(tb.path)
    useI18n().setLocale('zh-CN')
    expect(tab.get('small').text()).toBe('测试台')
  } finally {
    stop()
  }
})

it('auto-loads a local example, re-simulates edited testbench and applies all files to a new project', async () => {
  const modal = mount(DesktopRtlStudioModal, { props: { example: true } })
  await flushPromises()
  await modal.findAll('[role=tab]')[1].trigger('click')
  const content = tb.content + '\n// changed'
  await modal.get('[role=tabpanel] textarea').setValue(content)
  expect(modal.text()).not.toContain('仿真 通过')
  await modal.get('footer button').trigger('click')
  await flushPromises()
  expect(simulateDraft.mock.calls[0][0].testbench.content).toBe(content)
  expect(modal.text()).toContain('FAIL expected pulse')
  await modal.get('footer .primary').trigger('click')
  await flushPromises()
  expect(applyDraft).toHaveBeenCalledWith({
    projectRoot: '/work',
    files: [rtl, { ...tb, content }],
    newProject: expect.objectContaining({ clockPort: 'clk', testbenchPath: tb.path }),
  })
  expect(openProject.mock.calls[0][0].path).toBe('/work/chip/main')
  expect(modal.emitted('close')).toHaveLength(1)
})
it('sends refinement with current edits to a configured model and adds files to the current project', async () => {
  config.sourceKind = 'local-discovered'
  const modal = mount(DesktopRtlStudioModal, { props: { projectRoot: '/existing' } })
  await flushPromises()
  await modal.get('[aria-label=芯片需求]').setValue('write a counter')
  await modal.get('.ai-btn.primary').trigger('click')
  await flushPromises()
  expect(generateDraft).toHaveBeenCalledWith(
    expect.objectContaining({
      source: 'llm',
      prompt: 'write a counter',
      clockMode: 'auto',
    }),
  )
  await modal.get('[role=tabpanel] textarea').setValue(rtl.content + '\n// edit')
  await modal.get('[aria-label=修改要求]').setValue('improve reset')
  await modal.get('form').trigger('submit')
  await flushPromises()
  expect(generateDraft.mock.calls[1][0]).toMatchObject({
    mode: 'refine',
    prompt: 'improve reset',
    draft: { files: [{ content: rtl.content + '\n// edit' }] },
  })
  expect(modal.text()).not.toContain('新工程配置')
  expect(modal.text()).not.toContain('新工程名')
  expect(modal.text()).not.toContain('选择目标目录')
  expect(modal.text()).not.toContain('交给 AI 托管')
  const primary = modal.get('footer .primary')
  expect(primary.text()).toBe('应用到当前工程')
  await primary.trigger('click')
  await flushPromises()
  expect(applyDraft).toHaveBeenCalledWith({ projectRoot: '/existing', files: [rtl, tb] })
  expect(pickLocalRtl).not.toHaveBeenCalled()
  expect(modal.get('[role=status]').text()).toContain(
    '已写入当前项目目录，请在项目管理源码页确认设计 RTL 配置',
  )
  const done = modal.findAll('button').find((button) => button.text() === '完成')
  expect(done).toBeDefined()
  await done!.trigger('click')
  expect(modal.emitted('close')).toHaveLength(1)
})

it('rechecks local edits without a model and keeps the draft after a write conflict', async () => {
  const modal = mount(DesktopRtlStudioModal, {
    props: { example: true, projectRoot: '/existing' },
  })
  await flushPromises()
  const content = rtl.content + '\n// locally edited'
  await modal.get('[role=tabpanel] textarea').setValue(content)
  await modal
    .findAll('button')
    .find((b) => b.text() === '重新体检')!
    .trigger('click')
  await flushPromises()
  expect(generateDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({
      mode: 'refine',
      source: 'offline-template',
      draft: expect.objectContaining({ files: [{ path: rtl.path, content }] }),
    }),
  )
  applyDraft.mockRejectedValueOnce(Error('FILE_CONTENT_CHANGED'))
  await modal.get('footer .primary').trigger('click')
  await flushPromises()
  expect(modal.get('[role=alert]').text()).toContain('FILE_CONTENT_CHANGED')
  expect(modal.find('[role=tabpanel] textarea').exists()).toBe(true)
  expect(modal.emitted('close')).toBeUndefined()
})

it('hands the imported project to launch setup without starting a session', async () => {
  const modal = mount(DesktopRtlStudioModal, { props: { example: true } })
  await flushPromises()
  await modal
    .findAll('button')
    .find((b) => b.text().includes('交给 AI 托管'))!
    .trigger('click')
  await flushPromises()
  expect(openProject.mock.calls[0][0].path).toBe('/work/chip/main')
  expect(push).toHaveBeenCalledWith({
    path: '/workspace/autopilot',
    query: {
      launch: '1',
      projectRoot: '/work/chip',
      projectName: 'sync_counter_8bit',
      workspaceId: 'main',
    },
  })
})
it('keeps attribution guidance in the model prompt without submitting it', async () => {
  config.sourceKind = 'local-discovered'
  const modal = mount(DesktopRtlStudioModal, {
    props: { projectRoot: '/work/chip', initialPrompt: '检查关键路径' },
  })
  await flushPromises()
  expect(modal.get('textarea[aria-label=芯片需求]').element).toHaveProperty(
    'value',
    '检查关键路径',
  )
  expect(generateDraft).not.toHaveBeenCalled()
})

it('offers model settings from an offline model-only preset', async () => {
  const modal = mount(DesktopRtlStudioModal)
  await modal
    .findAll('button')
    .find((button) => button.text().includes('打开模型设置'))!
    .trigger('click')
  expect(openSettings).toHaveBeenCalledOnce()
  expect(modal.get('input[value="offline-template"]').element).toHaveProperty(
    'checked',
    true,
  )
  expect(modal.get('.ai-btn.primary').attributes('disabled')).toBeUndefined()
  expect(modal.emitted('close')).toBeUndefined()
  expect(generateDraft).not.toHaveBeenCalled()
})

it('shows new project settings before the project and Autopilot actions', async () => {
  const modal = mount(DesktopRtlStudioModal, { props: { example: true } })
  await flushPromises()
  const text = modal.text()
  expect(text.indexOf('新工程配置')).toBeGreaterThanOrEqual(0)
  expect(text.indexOf('打开工程并进入工作区')).toBeGreaterThan(text.indexOf('新工程配置'))
  expect(text.indexOf('交给 AI 托管全自动流片')).toBeGreaterThan(
    text.indexOf('新工程配置'),
  )
  expect(modal.get('input[type=checkbox]').element).toHaveProperty('checked', false)
})

const changes = {
  filePreviews: [
    {
      path: rtl.path,
      status: 'overwrite',
      baseSha256: 'a'.repeat(64),
      unifiedDiff: '--- a/old.v\n+++ b/old.v\n@@ -1 +1 @@\n-old\n+new',
      addedLines: 1,
      removedLines: 1,
    },
    { path: tb.path, status: 'create', addedLines: 1, removedLines: 0, unifiedDiff: '' },
  ],
  eccTomlPreview: {
    exists: true,
    eccTomlSha256: 'b'.repeat(64),
    manifestSha256: 'd'.repeat(64),
    filelistSha256s: { 'rtl/list.f': 'c'.repeat(64) },
    currentTopModule: 'old',
    nextTopModule: template.topModule,
    nextRtlFiles: [rtl.path],
    addedRtlFiles: [rtl.path],
    noClock: false,
    clockPort: 'clk',
  },
}
it('selects at most six refinement files, gates reviewed overwrites and forwards sync options', async () => {
  config.sourceKind = 'local-discovered'
  const paths = Array.from({ length: 7 }, (_, i) => 'rtl/existing' + i + '.v')
  loadProjectRtlContext.mockResolvedValue({
    hasEccToml: true,
    topModule: 'old',
    files: paths.map((path) => ({ path, testbench: false })),
  })
  generateDraft.mockResolvedValue({
    ...draft,
    ...changes,
    source: 'llm',
    readyToApply: true,
    verificationPassed: true,
  })
  const modal = mount(DesktopRtlStudioModal, {
    props: { projectRoot: '/project', initialPrompt: 'refine' },
  })
  await flushPromises()
  expect(loadProjectRtlContext).toHaveBeenCalledWith({ projectRoot: '/project' })
  const targets = modal.findAll('input[name=targetFiles]')
  expect(targets[6].attributes('disabled')).toBeDefined()
  await targets[0].setValue(false)
  await targets[6].setValue(true)
  await modal.get('.ai-btn.primary').trigger('click')
  await flushPromises()
  expect(generateDraft).toHaveBeenCalledWith(
    expect.objectContaining({
      mode: 'refine',
      targetFiles: paths.slice(1),
      projectRoot: '/project',
    }),
  )
  expect(modal.text()).toContain('将覆盖')
  expect(modal.text()).toContain('+1 / -1')
  expect(modal.get('.added').text()).toBe('+new')
  expect(modal.text()).toContain('冒烟 PASS')
  expect(modal.text()).not.toMatch(/以 ECC 综合为准|仅新增文件/)
  const apply = modal.get('footer .primary')
  expect(apply.attributes('disabled')).toBeDefined()
  await apply.trigger('click')
  expect(applyDraft).not.toHaveBeenCalled()
  await modal.get('input[name=confirmOverwrite]').setValue(true)
  await modal.get('input[name=syncEccToml]').setValue(false)
  expect(apply.attributes('disabled')).toBeUndefined()
  await apply.trigger('click')
  await flushPromises()
  expect(applyDraft).toHaveBeenCalledWith({
    projectRoot: '/project',
    files: [{ ...rtl, expectedBaseSha256: 'a'.repeat(64) }, tb],
    syncProjectConfig: {
      syncEccToml: false,
      expectedEccTomlSha256: 'b'.repeat(64),
      expectedManifestSha256: 'd'.repeat(64),
      expectedFilelistSha256s: { 'rtl/list.f': 'c'.repeat(64) },
      topModule: template.topModule,
      testbenchPath: tb.path,
      clockPort: 'clk',
      noClock: false,
    },
  })
})
it('refreshes edited diffs, invalidates consent, and shows sync success only after apply', async () => {
  generateDraft.mockResolvedValue({ ...draft, ...changes })
  previewDraft.mockResolvedValue(changes)
  applyDraft.mockResolvedValue({ eccTomlSynced: true })
  const modal = mount(DesktopRtlStudioModal, {
    props: { example: true, projectRoot: '/project' },
  })
  await flushPromises()
  await modal.get('input[name=confirmOverwrite]').setValue(true)
  await modal.get('[role=tabpanel] textarea').setValue(rtl.content + '\n// edited')
  await flushPromises()
  expect(previewDraft).toHaveBeenCalledOnce()
  expect(modal.get('footer .primary').attributes('disabled')).toBeDefined()
  await modal.get('input[name=confirmOverwrite]').setValue(true)
  await modal.get('footer .primary').trigger('click')
  await flushPromises()
  expect(applyDraft).toHaveBeenCalledWith(
    expect.objectContaining({
      syncProjectConfig: expect.objectContaining({
        syncEccToml: true,
        expectedEccTomlSha256: 'b'.repeat(64),
        expectedManifestSha256: 'd'.repeat(64),
        expectedFilelistSha256s: { 'rtl/list.f': 'c'.repeat(64) },
      }),
    }),
  )
  expect(modal.text()).toContain('已安全写入当前项目并同步 ecc.toml')
})
it('shows structured waveforms and rejected attempts with distinct localized verification states', async () => {
  const diagnostics = {
    failureKind: 'xz_unknown',
    summary: 'FAIL',
    failedChecks: ['FAIL: saw x'],
    xzSignals: ['dut.io_out'],
    signals: [
      { name: 'dut.io_out', width: 1, transitions: 17, lastValue: 'X', hasUnknown: true },
    ],
    tailEvents: [{ time: 9, changes: { 'dut.io_out': 'X' } }],
    waveformSummary: {
      endTime: 9,
      timescale: '1ns',
      signalCount: 1,
      totalTransitions: 17,
      truncated: false,
    },
  }
  generateDraft.mockResolvedValue({
    ...draft,
    readyToApply: true,
    verificationPassed: false,
    simulation: { ...simulation, passed: false, diagnostics },
    attempts: [
      { phase: 'simulation_repair', round: 2, note: '仿真修复更改了顶层模块名，已拒绝' },
    ],
  })
  const modal = mount(DesktopRtlStudioModal, { props: { example: true } })
  await flushPromises()
  expect(modal.get('.wave table').text()).toContain('dut.io_out')
  expect(modal.get('.ai-sim-details').text()).toContain('dut.io_out=X')
  for (const text of [
    '检测到 X/Z 不定态',
    '仿真修复更改了顶层模块名',
    'AI 自生成 Testbench',
    '当前草案尚未通过全部自动自检',
    'ECC 综合仅验证可综合性',
    '功能正确性需独立验证',
  ])
    expect(modal.text()).toContain(text)
  expect(modal.get('footer .primary').attributes('disabled')).toBeUndefined()
  useI18n().setLocale('en')
  await flushPromises()
  for (const text of [
    'smoke check',
    'place-and-route',
    'independent verification',
    'not passed all automated',
    'Rejected a simulation repair',
  ])
    expect(modal.text()).toContain(text)
  useI18n().setLocale('zh-CN')
  await flushPromises()
  expect(modal.text()).toContain('检测到 X/Z 不定态')
})
it('blocks writing a structurally rejected result', async () => {
  generateDraft.mockResolvedValue({ ...draft, readyToApply: false })
  const modal = mount(DesktopRtlStudioModal, { props: { example: true } })
  await flushPromises()
  expect(modal.get('[role=alert]').text()).toContain('结构或接口契约')
  expect(modal.get('footer .primary').attributes('disabled')).toBeDefined()
})

it('keeps Apply disabled across child file tab changes until overwrite is confirmed', async () => {
  generateDraft.mockResolvedValue({ ...draft, ...changes })
  const modal = mount(DesktopRtlStudioModal, {
    props: { example: true, projectRoot: '/project' },
  })
  await flushPromises()
  for (const index of [1, 0]) {
    await modal.findAll('[role=tab]')[index].trigger('click')
    expect(modal.get('[role=tabpanel] textarea').element).toHaveProperty(
      'value',
      [rtl, tb][index].content,
    )
    expect(modal.get('input[name=confirmOverwrite]').element).toHaveProperty(
      'checked',
      false,
    )
    expect(modal.get('footer .primary').attributes('disabled')).toBeDefined()
    await modal.get('footer .primary').trigger('click')
  }
  expect(applyDraft).not.toHaveBeenCalled()
})

it('reports static checks only if simulation was skipped', async () => {
  generateDraft.mockResolvedValue({
    ...draft,
    verificationPassed: true,
    simulation: {
      simulatorAvailable: false,
      available: false,
      passed: false,
      summary: '未请求仿真',
    },
  })
  const modal = mount(DesktopRtlStudioModal, { props: { example: true } })
  await flushPromises()
  expect(modal.get('.verification [role=status]').text()).toContain('未运行仿真')
  expect(modal.text()).not.toContain('冒烟 PASS')
  useI18n().setLocale('en')
  await flushPromises()
  expect(modal.get('.verification [role=status]').text()).toContain(
    'Simulation did not run',
  )
})
