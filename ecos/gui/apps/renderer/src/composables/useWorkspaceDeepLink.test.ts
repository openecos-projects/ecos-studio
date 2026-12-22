// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { expect, it, vi } from 'vitest'
import { useWorkspaceDeepLink } from './useWorkspaceDeepLink'

const { openProject, readProjectManagementManifest, currentProject } = vi.hoisted(() => ({
  openProject: vi.fn(),
  readProjectManagementManifest: vi.fn(),
  currentProject: { value: null as null | { path: string } },
}))
vi.mock('./useWorkspace', () => ({
  useWorkspace: () => ({ openProject, currentProject }),
}))
vi.mock('@/utils/projectManagementRead', () => ({ readProjectManagementManifest }))

it('opens the exact registered workspace on a cold link and handles workspacePath navigation', async () => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ['/workspace/autopilot', '/workspace/home'].map((path) => ({
      path,
      component: { template: '<div />' },
    })),
  })
  readProjectManagementManifest.mockResolvedValue({
    root_path: '/project',
    name: 'Demo',
    workspaces: [
      { workspace_id: 'main', workspace_path: '/project/build/main', name: 'Main' },
    ],
  })
  await router.push({
    path: '/workspace/autopilot',
    query: { projectRoot: '/project', workspaceId: 'main' },
  })
  const wrapper = mount(
    {
      setup() {
        useWorkspaceDeepLink(ref(true))
      },
      template: '<div />',
    },
    { global: { plugins: [router] } },
  )
  await flushPromises()
  expect(openProject).toHaveBeenCalledWith(
    expect.objectContaining({ path: '/project/build/main' }),
    expect.objectContaining({
      projectContext: { projectRoot: '/project', projectName: 'Demo' },
    }),
  )
  await router.push({ path: '/workspace/home', query: { workspacePath: '/another/ws' } })
  await flushPromises()
  expect(openProject).toHaveBeenLastCalledWith(
    expect.objectContaining({ path: '/another/ws' }),
    expect.anything(),
  )
  wrapper.unmount()
})
