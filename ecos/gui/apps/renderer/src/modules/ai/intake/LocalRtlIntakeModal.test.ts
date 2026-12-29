// @vitest-environment happy-dom
import { useI18n } from '@/i18n'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildPhasedIntakeReport } from '@ecos/ai-core/intake'
import { consumeWorkspaceWizardRequest } from '@/utils/workspaceNavigation'
import LocalRtlIntakeModal from './LocalRtlIntakeModal.vue'

const { pick, inspect, create, openProject, push, runAllFlow } = vi.hoisted(() => ({
  pick: vi.fn(),
  inspect: vi.fn(),
  create: vi.fn(),
  openProject: vi.fn(),
  push: vi.fn(),
  runAllFlow: vi.fn(),
}))

vi.mock('@/api/aiWorkspace', () => ({
  aiWorkspaceApi: {
    pickLocalRtl: pick,
    inspectLocalRtl: inspect,
    createProjectFromIntake: create,
  },
}))
vi.mock('@/utils/projectHistory', () => ({ rememberProjectHistoryEntry: vi.fn() }))
vi.mock('@/composables/useWorkspace', () => ({ useWorkspace: () => ({ openProject }) }))
vi.mock('@/composables/useFlowRunner', () => ({ useFlowRunner: () => ({ runAllFlow }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
beforeEach(() => useI18n().setLocale('zh-CN'))
afterEach(() => useI18n().setLocale('en'))

enableAutoUnmount(afterEach)

const files = [
  {
    path: 'top.sv',
    content: 'module chip(input clk); endmodule module comb(input a); endmodule',
  },
]

beforeEach(() => {
  vi.resetAllMocks()
  consumeWorkspaceWizardRequest()
  pick
    .mockResolvedValueOnce({ paths: ['/git/src'] })
    .mockResolvedValue({ paths: ['/projects'] })
  inspect.mockImplementation(({ runVerification, topModule, mpcContract }) => ({
    files,
    report: buildPhasedIntakeReport({
      files,
      topModule,
      mpcContract,
      fastcheck: runVerification
        ? { available: false, executed: false, passed: false }
        : null,
    }),
  }))
  create.mockResolvedValue({ projectPath: '/projects/chip', workspaceId: 'main' })
  openProject.mockResolvedValue(true)
  runAllFlow.mockResolvedValue({ operationId: 'op-1', state: 'queued' })
})

it.each(['reference', 'copy'])(
  'inspects native sources, creates %s project, opens workspace, and auto-runs backend flow',
  async (mode) => {
    const modal = mount(LocalRtlIntakeModal)
    expect(
      modal.get<HTMLDetailsElement>('[data-testid="simple-advanced-options"]').element
        .open,
    ).toBe(false)
    await modal.findAll('button')[mode === 'copy' ? 2 : 1].trigger('click')
    await flushPromises()
    expect(pick).toHaveBeenCalledWith({ kind: mode === 'copy' ? 'files' : 'directory' })
    expect(inspect.mock.calls.map(([r]) => r.runVerification)).toEqual([false, true])
    expect(modal.text()).toContain('0–1s 结构')
    expect(modal.text()).toContain('1–5s 词法体检')
    expect(modal.text()).toContain('工具未安装·未验证')
    expect(modal.text()).toContain('/git（创建时确认）')
    await modal.get('input[value=' + mode + ']').setValue(true)
    await modal.get('button.primary').trigger('click')
    await flushPromises()
    expect(create).toHaveBeenCalledWith({
      projectName: 'chip',
      targetDirectory: '/projects',
      importMode: mode,
      topModule: 'chip',
      sourcePaths: ['/git/src'],
      mpcContract: 'generic',
      clockPort: 'clk',
      frequencyMhz: 100,
      noClock: false,
    })
    expect(openProject.mock.calls[0][0].path).toBe('/projects/chip/main')
    expect(push).toHaveBeenCalledWith({
      path: '/workspace/home',
      query: { projectRoot: '/projects/chip', workspaceId: 'main', projectName: 'chip' },
    })
    expect(runAllFlow).toHaveBeenCalledExactlyOnceWith({ rerun: false })
    expect(modal.emitted('close')).toHaveLength(1)
  },
)

it('creates project without auto-running flow when user chooses create-only action', async () => {
  const modal = mount(LocalRtlIntakeModal)
  await modal.get('[data-testid="simple-pick-directory"]').trigger('click')
  await flushPromises()
  await modal.get('[data-testid="simple-create-only"]').trigger('click')
  await flushPromises()
  expect(create).toHaveBeenCalledOnce()
  expect(openProject.mock.calls[0][0].path).toBe('/projects/chip/main')
  expect(push).toHaveBeenCalledWith({
    path: '/workspace/home',
    query: { projectRoot: '/projects/chip', workspaceId: 'main', projectName: 'chip' },
  })
  expect(runAllFlow).not.toHaveBeenCalled()
  expect(modal.emitted('close')).toHaveLength(1)
})

it('rechecks the selected top, omits clock parameters and blocks a mismatched contract', async () => {
  const modal = mount(LocalRtlIntakeModal)
  await modal.findAll('button')[1].trigger('click')
  await flushPromises()
  await modal.get('select').setValue('comb')
  await flushPromises()
  expect(inspect).toHaveBeenLastCalledWith(
    expect.objectContaining({ topModule: 'comb', runVerification: true }),
  )
  expect(modal.find('[type=number]').exists()).toBe(false)
  await modal.findAll('[type=checkbox]')[1].setValue(true)
  await flushPromises()
  expect(modal.get('button.primary').attributes('disabled')).toBeDefined()
  await modal.findAll('[type=checkbox]')[1].setValue(false)
  await flushPromises()
  await modal.get('button.primary').trigger('click')
  await flushPromises()
  expect(create.mock.calls[0][0]).toMatchObject({ topModule: 'comb', noClock: true })
  expect(create.mock.calls[0][0]).not.toHaveProperty('clockPort')
  expect(runAllFlow).toHaveBeenCalledExactlyOnceWith({ rerun: false })
})

it('handles canceled picks and failed creation without closing', async () => {
  const modal = mount(LocalRtlIntakeModal)
  pick
    .mockReset()
    .mockResolvedValueOnce({ canceled: true, paths: [] })
    .mockResolvedValue({ paths: ['/rtl'] })
  await modal.findAll('button')[1].trigger('click')
  await flushPromises()
  expect(inspect).not.toHaveBeenCalled()
  await modal.findAll('button')[1].trigger('click')
  await flushPromises()
  create.mockRejectedValue(Error('directory exists'))
  await modal.get('button.primary').trigger('click')
  await flushPromises()
  expect(modal.get('[role=alert]').text()).toContain('directory exists')
  expect(openProject).not.toHaveBeenCalled()
  expect(runAllFlow).not.toHaveBeenCalled()
})

it('retries navigation without creating the same project twice and preserves auto-run mode', async () => {
  openProject.mockResolvedValueOnce(false)
  const modal = mount(LocalRtlIntakeModal)
  await modal.findAll('button')[1].trigger('click')
  await flushPromises()
  await modal.get('button.primary').trigger('click')
  await flushPromises()
  expect(modal.text()).toContain('重试打开工作区')
  expect(runAllFlow).not.toHaveBeenCalled()
  await modal.get('button.primary').trigger('click')
  await flushPromises()
  expect(create).toHaveBeenCalledOnce()
  expect(openProject).toHaveBeenCalledTimes(2)
  expect(runAllFlow).toHaveBeenCalledExactlyOnceWith({ rerun: false })
  expect(modal.emitted('close')).toHaveLength(1)
})

it('offers Autopilot setup after a successful import without triggering direct flow run', async () => {
  const modal = mount(LocalRtlIntakeModal)
  await modal.findAll('button')[1].trigger('click')
  await flushPromises()
  await modal.get('[data-testid="simple-create-autopilot"]').trigger('click')
  await flushPromises()
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ importMode: 'copy' }))
  expect(openProject.mock.calls[0][0].path).toBe('/projects/chip/main')
  expect(push).toHaveBeenCalledWith({
    path: '/workspace/autopilot',
    query: {
      launch: '1',
      projectRoot: '/projects/chip',
      projectName: 'chip',
      workspaceId: 'main',
    },
  })
  expect(runAllFlow).not.toHaveBeenCalled()
})

it('switches cleanly from simple intake modal to the full custom backend wizard', async () => {
  const modal = mount(LocalRtlIntakeModal)
  await modal.get('[data-testid="simple-switch-custom"]').trigger('click')
  expect(modal.emitted('close')).toHaveLength(1)
  expect(consumeWorkspaceWizardRequest()).toEqual({
    initialConfig: { designTool: 'backend' },
  })
})
