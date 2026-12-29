// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { defineComponent, nextTick, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import WorkspaceViewWrapper from './WorkspaceViewWrapper.vue'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  clearAllFrontendSourceDrafts,
  frontendSourceDraftScope,
  frontendSourceDraftSession,
  hasFrontendSourceDraftSession,
} from '@/components/frontendSourceDraftStore'
import { useWorkspaceLifecycle } from '@/composables/useWorkspaceLifecycle'

const project = ref<{ path: string; designTool: 'frontend' | 'backend' } | null>(null)
const restoreActiveWorkspaceFileScope = vi.fn<() => Promise<void>>(async () => {})
vi.mock('@/composables/useWorkspace', () => {
  return {
    useWorkspace: () => ({
      currentProject: project,
      workspaceSession: useWorkspaceLifecycle().session,
      restoreActiveWorkspaceFileScope,
    }),
  }
})
const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'WorkspaceViewWrapper.vue'),
  'utf8',
)

it('shows the sidebar only in frontend workspaces outside project management', async () => {
  const emptyView = { template: '<div />' }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/workspace',
        component: WorkspaceViewWrapper,
        children: [
          { path: 'home', component: emptyView },
          { path: 'projects', component: emptyView },
        ],
      },
    ],
  })
  await router.push('/workspace/home')
  project.value = { path: '/work/frontend', designTool: 'frontend' }
  const pinia = createPinia()
  vi.spyOn(useBackendWorkspaceSession(pinia), 'start').mockResolvedValue(undefined)
  vi.spyOn(useBackgroundOperationStore(pinia), 'refresh').mockResolvedValue(undefined)
  const wrapper = mount(
    { template: '<router-view />' },
    {
      global: {
        plugins: [pinia, router],
        stubs: { FrontendLeftSidebar: true, LeftSidebar: true },
      },
    },
  )
  try {
    expect(wrapper.find('frontend-left-sidebar-stub').exists()).toBe(true)
    await router.push('/workspace/projects')
    expect(wrapper.find('frontend-left-sidebar-stub').exists()).toBe(false)
    await router.push('/workspace/home')
    project.value = { path: '/work/backend', designTool: 'backend' }
    await nextTick()
    expect(wrapper.find('frontend-left-sidebar-stub').exists()).toBe(false)
    expect(wrapper.find('left-sidebar-stub').exists()).toBe(false)
  } finally {
    wrapper.unmount()
    project.value = null
  }
})

describe('WorkspaceViewWrapper runtime projection lifecycle', () => {
  it('reconciles background operations after a workspace session is replaced', () => {
    expect(source).toContain('const backgroundOperations = useBackgroundOperationStore()')
    expect(source).toContain('void backgroundOperations.refresh()')
  })
})

it('retains source drafts across frontend routes and releases them on workspace switch or close', async () => {
  const lifecycle = useWorkspaceLifecycle()
  const session = lifecycle.beginSession()
  lifecycle.activateSession(session.sessionId)
  project.value = { path: '/work/a', designTool: 'frontend' }
  const scope = () =>
    frontendSourceDraftScope(project.value?.path, lifecycle.session.value.sessionId)
  const SourceView = defineComponent({
    setup() {
      const { drafts } = frontendSourceDraftSession(scope())
      return { drafts }
    },
    template: '<div data-testid="draft">{{ drafts.get("core.sv")?.content }}</div>',
  })
  const emptyView = { template: '<div />' }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: emptyView },
      {
        path: '/workspace',
        component: WorkspaceViewWrapper,
        children: [
          { path: 'src', component: SourceView },
          { path: 'lint', component: emptyView },
        ],
      },
    ],
  })
  await router.push('/workspace/src')
  const wrapper = mount(
    { template: '<router-view />' },
    {
      global: {
        plugins: [createPinia(), router],
        stubs: { FrontendLeftSidebar: true },
      },
    },
  )
  try {
    const oldScope = scope()
    frontendSourceDraftSession(oldScope).drafts.set('core.sv', {
      content: 'edited',
      savedContent: 'original',
      dirty: true,
    })
    await router.push('/workspace/lint')
    expect(hasFrontendSourceDraftSession(oldScope)).toBe(true)
    await router.push('/workspace/src')
    expect(wrapper.get('[data-testid="draft"]').text()).toBe('edited')
    project.value = { path: '/work/b', designTool: 'frontend' }
    await nextTick()
    expect(hasFrontendSourceDraftSession(oldScope)).toBe(false)

    const workspaceB = scope()
    expect(hasFrontendSourceDraftSession(workspaceB)).toBe(true)
    await router.push('/')
    expect(hasFrontendSourceDraftSession(workspaceB)).toBe(false)

    // Closing through the workspace lifecycle also works without the wrapper.
    frontendSourceDraftSession(workspaceB)
    lifecycle.closeSession()
    expect(hasFrontendSourceDraftSession(workspaceB)).toBe(false)
  } finally {
    wrapper.unmount()
    project.value = null
    lifecycle.closeSession()
    clearAllFrontendSourceDrafts()
  }
})

it('restores Electron file scope before starting backend workspace session on mount and when returning from /workspace/projects', async () => {
  restoreActiveWorkspaceFileScope.mockReset()
  const order: string[] = []
  let resolveRestore!: () => void
  restoreActiveWorkspaceFileScope.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        order.push('restore-start')
        resolveRestore = () => {
          order.push('restore-done')
          resolve()
        }
      }),
  )

  const emptyView = { template: '<div />' }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/workspace',
        component: WorkspaceViewWrapper,
        children: [
          { path: 'home', component: emptyView },
          { path: 'projects', component: emptyView },
        ],
      },
    ],
  })
  await router.push('/workspace/home')
  project.value = { path: '/work/backend', designTool: 'backend' }
  const pinia = createPinia()
  const startSpy = vi
    .spyOn(useBackendWorkspaceSession(pinia), 'start')
    .mockImplementation(async () => {
      order.push('session-start')
    })

  const wrapper = mount(
    { template: '<router-view />' },
    {
      global: {
        plugins: [pinia, router],
        stubs: { FrontendLeftSidebar: true },
      },
    },
  )

  try {
    expect(order).toEqual(['restore-start'])
    expect(startSpy).not.toHaveBeenCalled()

    resolveRestore()
    await flushPromises()
    expect(order).toEqual(['restore-start', 'restore-done', 'session-start'])
    expect(startSpy).toHaveBeenCalledTimes(1)
    expect(startSpy).toHaveBeenCalledWith('/work/backend')

    restoreActiveWorkspaceFileScope.mockResolvedValueOnce(undefined)
    await router.push('/workspace/projects')
    await router.push('/workspace/home')
    await flushPromises()
    expect(restoreActiveWorkspaceFileScope).toHaveBeenCalledTimes(2)
    expect(startSpy).toHaveBeenCalledTimes(2)
  } finally {
    wrapper.unmount()
    project.value = null
    restoreActiveWorkspaceFileScope.mockReset()
    restoreActiveWorkspaceFileScope.mockResolvedValue(undefined)
  }
})

it('keeps the backend session alive through a cancelled route leave', async () => {
  const pinia = createPinia()
  const dispose = vi.spyOn(useBackendWorkspaceSession(pinia), 'dispose')
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/workspace',
        component: WorkspaceViewWrapper,
        children: [{ path: 'home', component: { template: '<div />' } }],
      },
      { path: '/', component: { template: '<div />' } },
    ],
  })
  await router.push('/workspace/home')
  const wrapper = mount(
    { template: '<router-view />' },
    { global: { plugins: [pinia, router] } },
  )
  const allowLeave = router.beforeEach(() => false)
  await router.push('/')
  expect(dispose).not.toHaveBeenCalled()
  allowLeave()
  await router.push('/')
  await flushPromises()
  expect(dispose).toHaveBeenCalledOnce()
  wrapper.unmount()
})

it('skips backend session start if unmounted before file scope restoration finishes', async () => {
  restoreActiveWorkspaceFileScope.mockReset()
  let resolveRestore!: () => void
  restoreActiveWorkspaceFileScope.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        resolveRestore = resolve
      }),
  )

  const emptyView = { template: '<div />' }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/workspace',
        component: WorkspaceViewWrapper,
        children: [{ path: 'home', component: emptyView }],
      },
    ],
  })
  await router.push('/workspace/home')
  project.value = { path: '/work/backend', designTool: 'backend' }
  const pinia = createPinia()
  const startSpy = vi
    .spyOn(useBackendWorkspaceSession(pinia), 'start')
    .mockResolvedValue(undefined)

  const wrapper = mount(
    { template: '<router-view />' },
    {
      global: {
        plugins: [pinia, router],
        stubs: { FrontendLeftSidebar: true },
      },
    },
  )

  wrapper.unmount()
  resolveRestore()
  await flushPromises()
  expect(startSpy).not.toHaveBeenCalled()

  project.value = null
  restoreActiveWorkspaceFileScope.mockReset()
  restoreActiveWorkspaceFileScope.mockResolvedValue(undefined)
})
