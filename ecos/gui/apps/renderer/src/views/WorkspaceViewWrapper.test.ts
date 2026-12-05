// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { defineComponent, nextTick, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import WorkspaceViewWrapper from './WorkspaceViewWrapper.vue'
import QuickStartProgressCard from '@/components/QuickStartProgressCard.vue'
import { useAgentShellStore } from '@/stores/agentShellStore'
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
vi.mock('@/composables/useWorkspace', () => {
  return {
    useWorkspace: () => ({
      currentProject: project,
      workspaceSession: useWorkspaceLifecycle().session,
    }),
  }
})
vi.mock('@/composables/workspaceAgentFlowCapture', () => ({
  useWorkspaceAgentFlowCapture: vi.fn(),
}))

const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'WorkspaceViewWrapper.vue'),
  'utf8',
)

describe('WorkspaceViewWrapper Agent capture', () => {
  it('keeps GUI flow capture on the workspace shell instead of step pages', () => {
    expect(source).toContain('useWorkspaceAgentFlowCapture()')
    expect(source).toContain('agentShell.closeWorkspaceAgent()')
  })
})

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

it('opens the workspace Agent for the Quick Start owner on the first mount only', async () => {
  const pinia = createPinia()
  const shell = useAgentShellStore(pinia)
  shell.createTab({ mode: 'workspace', workspacePath: '/runs/gcd' }, { id: 'owner' })
  shell.createTab({ mode: 'workspace', workspacePath: '/work/other' }, { id: 'other' })
  shell.requestWorkspaceAgentOpenOnMount('owner')

  const progress = defineComponent({
    components: { QuickStartProgressCard },
    setup: () => ({ shell }),
    template: `<QuickStartProgressCard v-if="shell.workspaceAgentOpen && shell.activeTabId === 'owner'" :steps="{}" narration="" />`,
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/workspace/home', component: progress }],
  })
  await router.push('/workspace/home')
  const mountView = () =>
    mount(WorkspaceViewWrapper, {
      global: { plugins: [pinia, router] },
    })
  const handoff = mountView()
  await handoff.vm.$nextTick()
  expect(shell.activeTabId).toBe('owner')
  expect(shell.workspaceAgentOpen).toBe(true)
  expect(handoff.get('.quick-start-stop').text()).toBe('Stop Quick Start')
  handoff.unmount()

  const ordinary = mountView()
  expect(shell.workspaceAgentOpen).toBe(false)
  ordinary.unmount()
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
