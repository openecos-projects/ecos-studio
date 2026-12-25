// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import FrontendLeftSidebar from './FrontendLeftSidebar.vue'

const runAllFlow = vi.hoisted(() => vi.fn(async () => undefined))
const currentStage = ref('wave')
const drawerStorageKey = 'ecos.frontend.progressDrawerCollapsed'
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('@/composables/useCurrentStage', () => ({
  useCurrentStage: () => ({ currentStage }),
}))
vi.mock('@/composables/useFlowRunner', () => ({
  useFlowRunner: () => ({ isRunning: ref(false), runAllFlow }),
}))
vi.mock('@/composables/useFlowStages', () => ({
  useFlowStages: () => ({
    flowStages: ref([
      {
        label: 'Sim',
        path: 'sim',
        group: 'run',
        icon: 'ri-play-line',
        state: '',
      },
    ]),
    hasOngoingRunStage: ref(false),
    refreshFlowStages: vi.fn(),
    setFirstRunStepOngoing: vi.fn(),
  }),
}))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({ ensureApiReady: async () => true }),
}))

afterEach(() => {
  currentStage.value = 'wave'
  localStorage.removeItem(drawerStorageKey)
})

it('keeps the full flow control available on Wave', async () => {
  const wrapper = mount(FrontendLeftSidebar, { global: { stubs: { RouterLink: true } } })
  const run = wrapper.get('footer button[title="Run Frontend Flow"]')
  await run.trigger('click')
  await flushPromises()
  expect(runAllFlow).toHaveBeenCalledExactlyOnceWith({ rerun: false })
  wrapper.unmount()
})

it('marks the current stage in the flow navigation', () => {
  const wrapper = mount(FrontendLeftSidebar, {
    global: {
      stubs: {
        RouterLink: { template: '<a><slot /></a>' },
      },
    },
  })
  const activeStage = wrapper.get('nav a[aria-current="page"]')
  expect(activeStage.text()).toBe('Wave')
  expect(activeStage.find('span[aria-hidden="true"]').exists()).toBe(true)
  wrapper.unmount()
})

it('uses the desktop sidebar surface and keeps the run action in its compact footer', () => {
  const wrapper = mount(FrontendLeftSidebar, { global: { stubs: { RouterLink: true } } })
  expect(wrapper.get('nav').classes()).toContain('bg-(--bg-sidebar)')
  expect(wrapper.get('footer').classes()).toContain('frontend-run-footer--compact')
  expect(wrapper.get('footer .frontend-run-button').attributes('aria-label')).toBe(
    'Run Frontend Flow',
  )
  wrapper.unmount()
})

it('reclaims the flow drawer, keeps Run Flow available, and restores the preference', async () => {
  currentStage.value = 'home'
  const mountSidebar = () =>
    mount(FrontendLeftSidebar, { global: { stubs: { RouterLink: true } } })
  const collapse = 'button[aria-label="Collapse flow overview"]'
  const expand = 'nav button[aria-label="Expand flow overview"]'

  const wrapper = mountSidebar()
  await wrapper.get(`aside ${collapse}`).trigger('click')
  expect(wrapper.find('aside').exists()).toBe(false)
  expect(wrapper.get(expand).attributes('aria-expanded')).toBe('false')
  expect(
    wrapper
      .find('footer.frontend-run-footer--compact button[title="Run Frontend Flow"]')
      .exists(),
  ).toBe(true)
  expect(localStorage.getItem(drawerStorageKey)).toBe('true')
  wrapper.unmount()

  const restored = mountSidebar()
  expect(restored.find('aside').exists()).toBe(false)
  await restored.get(expand).trigger('click')
  expect(restored.get(`aside ${collapse}`).attributes('aria-expanded')).toBe('true')
  expect(restored.find('footer.frontend-run-footer--compact').exists()).toBe(false)
  expect(localStorage.getItem(drawerStorageKey)).toBe('false')
  restored.unmount()

  const reopened = mountSidebar()
  expect(reopened.find('aside').exists()).toBe(true)
  reopened.unmount()
})

it('keeps Sources maximized even when the flow drawer preference is expanded', () => {
  currentStage.value = 'src'
  const wrapper = mount(FrontendLeftSidebar, { global: { stubs: { RouterLink: true } } })
  expect(wrapper.find('aside').exists()).toBe(false)
  expect(wrapper.find('nav button[aria-label="Expand flow overview"]').exists()).toBe(
    false,
  )
  expect(
    wrapper
      .find('footer.frontend-run-footer--compact button[title="Run Frontend Flow"]')
      .exists(),
  ).toBe(true)
  wrapper.unmount()
})
