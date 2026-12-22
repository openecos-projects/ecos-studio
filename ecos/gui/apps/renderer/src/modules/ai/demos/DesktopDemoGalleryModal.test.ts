// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { activeEntry } from '../entry/desktopAiActions'
import DesktopDemoGalleryModal from './DesktopDemoGalleryModal.vue'

const { pick, create, openProject, push } = vi.hoisted(() => ({
  pick: vi.fn(),
  create: vi.fn(),
  openProject: vi.fn(),
  push: vi.fn(),
}))
vi.mock('@/api/aiWorkspace', () => ({
  aiWorkspaceApi: { pickLocalRtl: pick, createDemoProject: create },
}))
vi.mock('@/utils/projectHistory', () => ({ rememberProjectHistoryEntry: vi.fn() }))
vi.mock('@/composables/useWorkspace', () => ({ useWorkspace: () => ({ openProject }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
enableAutoUnmount(afterEach)
afterEach(() => {
  activeEntry.value = undefined
})
beforeEach(() => {
  vi.resetAllMocks()
  pick.mockResolvedValue({ paths: ['/projects'], canceled: false })
  create.mockResolvedValue({
    projectPath: '/projects/gcd-2',
    workspaceId: 'ws_gcd',
    workspacePath: '/projects/gcd-2/ws_gcd',
  })
  openProject.mockResolvedValue(true)
})

it('offers nine demos and goes straight from a card to the picker and Autopilot', async () => {
  const modal = mount(DesktopDemoGalleryModal)
  expect(modal.findAll('article')).toHaveLength(9)
  expect(modal.text()).toContain('UART 发送实验 · 8N1')
  expect(modal.text()).toContain('YSYX 利用率救援实验')
  expect(modal.text()).toContain('目标终点 timing_optimization')
  expect(modal.text()).toContain('跳过或未覆盖 emir')
  await modal.get('article button.primary').trigger('click')
  await flushPromises()
  expect(pick).toHaveBeenCalledWith({ kind: 'target' })
  expect(create).toHaveBeenCalledWith({ templateId: 'gcd', targetDirectory: '/projects' })
  expect(openProject).toHaveBeenCalledWith(
    expect.objectContaining({ path: '/projects/gcd-2/ws_gcd', name: 'gcd-2 · ws_gcd' }),
    { projectContext: { projectRoot: '/projects/gcd-2', projectName: 'gcd-2' } },
  )
  expect(push).toHaveBeenCalledWith({
    path: '/workspace/autopilot',
    query: {
      launch: '1',
      projectRoot: '/projects/gcd-2',
      projectName: 'gcd-2',
      workspaceId: 'ws_gcd',
    },
  })
  expect(modal.emitted('close')).toHaveLength(1)
})

it('reuses a chosen folder and opens the workspace with the custom project name', async () => {
  const modal = mount(DesktopDemoGalleryModal)
  create.mockResolvedValue({
    projectPath: '/projects/uart',
    workspaceId: 'ws_uart',
    workspacePath: '/projects/uart/ws_uart',
  })
  await modal.get('.destination button').trigger('click')
  await flushPromises()
  expect(modal.text()).toContain('/projects')
  await modal.get('input').setValue(' uart ')
  await modal.findAll('article')[2].get('footer button:last-child').trigger('click')
  await flushPromises()
  expect(pick).toHaveBeenCalledOnce()
  expect(create).toHaveBeenCalledWith({
    projectName: 'uart',
    templateId: 'uart_tx',
    targetDirectory: '/projects',
  })
  expect(push).toHaveBeenCalledWith({
    path: '/workspace/home',
    query: { projectRoot: '/projects/uart', projectName: 'uart', workspaceId: 'ws_uart' },
  })
})

it('allows cancellation, shows errors, and avoids creating another project on open retry', async () => {
  const modal = mount(DesktopDemoGalleryModal)
  const launch = modal.get('article button.primary')
  pick.mockResolvedValueOnce({ canceled: true, paths: [] })
  await launch.trigger('click')
  await flushPromises()
  expect(create).not.toHaveBeenCalled()
  create.mockRejectedValueOnce(Error('folder exists'))
  await launch.trigger('click')
  await flushPromises()
  expect(modal.get('[role=alert]').text()).toContain('folder exists')
  openProject.mockResolvedValueOnce(false)
  await launch.trigger('click')
  await flushPromises()
  expect(push).not.toHaveBeenCalled()
  expect(modal.emitted('close')).toBeUndefined()
  await modal.get('.ai-btn.primary').trigger('click')
  await flushPromises()
  expect(create).toHaveBeenCalledTimes(2)
  expect(openProject).toHaveBeenCalledTimes(2)
  expect(push).toHaveBeenCalledWith({
    path: '/workspace/autopilot',
    query: {
      launch: '1',
      projectRoot: '/projects/gcd-2',
      projectName: 'gcd-2',
      workspaceId: 'ws_gcd',
    },
  })
})

it('switches to RTL Studio without asking for a directory', async () => {
  activeEntry.value = { id: 'local_example' }
  const modal = mount(DesktopDemoGalleryModal)
  await modal.get('button.studio').trigger('click')
  expect(activeEntry.value).toEqual({ id: 'rtl_studio' })
  expect(pick).not.toHaveBeenCalled()
})
