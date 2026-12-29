// @vitest-environment happy-dom
import { useI18n } from '@/i18n'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RTL_STUDIO_OFFLINE_TEMPLATES } from '@ecos/ai-core/rtl-studio'
import DesktopRtlStudioModal from './DesktopRtlStudioModal.vue'
const {
  generateDraft,
  simulateDraft,
  applyDraft,
  pickLocalRtl,
  openProject,
  openSettings,
  push,
  config,
} = vi.hoisted(() => ({
  generateDraft: vi.fn(),
  simulateDraft: vi.fn(),
  applyDraft: vi.fn(),
  pickLocalRtl: vi.fn(),
  openProject: vi.fn(),
  openSettings: vi.fn(),
  push: vi.fn(),
  config: { mode: 'byok', sourceKind: 'offline', model: 'rtl' },
}))
vi.mock('@/api/aiWorkspace', () => ({
  aiWorkspaceApi: { generateDraft, simulateDraft, applyDraft, pickLocalRtl },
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
const simulation = { simulatorAvailable: true, passed: true, summary: 'PASS' }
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
