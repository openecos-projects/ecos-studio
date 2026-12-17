// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildPhasedIntakeReport } from '@ecos/ai-core/intake'
import LocalRtlIntakeModal from './LocalRtlIntakeModal.vue'
const { pick, inspect, create, openProject, push } = vi.hoisted(() => ({
  pick: vi.fn(),
  inspect: vi.fn(),
  create: vi.fn(),
  openProject: vi.fn(),
  push: vi.fn(),
}))
vi.mock('@/api/aiWorkspace', () => ({
  aiWorkspaceApi: {
    pickLocalRtl: pick,
    inspectLocalRtl: inspect,
    createProjectFromIntake: create,
  },
}))
vi.mock('@/composables/useWorkspace', () => ({ useWorkspace: () => ({ openProject }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
enableAutoUnmount(afterEach)
const files = [
  {
    path: 'top.sv',
    content: 'module chip(input clk); endmodule module comb(input a); endmodule',
  },
]
beforeEach(() => {
  vi.resetAllMocks()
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
})
it.each(['reference', 'copy'])(
  'inspects native sources and opens the %s project with its context',
  async (mode) => {
    const modal = mount(LocalRtlIntakeModal)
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
    expect(modal.emitted('close')).toHaveLength(1)
  },
)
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
})

it('retries navigation without creating the same project twice', async () => {
  openProject.mockResolvedValueOnce(false)
  const modal = mount(LocalRtlIntakeModal)
  await modal.findAll('button')[1].trigger('click')
  await flushPromises()
  await modal.get('button.primary').trigger('click')
  await flushPromises()
  expect(modal.text()).toContain('重试打开工作区')
  await modal.get('button.primary').trigger('click')
  await flushPromises()
  expect(create).toHaveBeenCalledOnce()
  expect(openProject).toHaveBeenCalledTimes(2)
  expect(modal.emitted('close')).toHaveLength(1)
})

it('offers Autopilot setup after a successful import', async () => {
  const modal = mount(LocalRtlIntakeModal)
  await modal.findAll('button')[1].trigger('click')
  await flushPromises()
  await modal
    .findAll('button')
    .find((b) => b.text().includes('启动 AI Autopilot'))!
    .trigger('click')
  await flushPromises()
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ importMode: 'copy' }))
  expect(openProject.mock.calls[0][0].path).toBe('/projects/chip/main')
  expect(push).toHaveBeenCalledWith({
    path: '/workspace/autopilot',
    query: { launch: '1' },
  })
})
