// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { expect, it, vi } from 'vitest'
import FrontendLeftSidebar from './FrontendLeftSidebar.vue'

const runAllFlow = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }) }))
vi.mock('@/composables/useCurrentStage', () => ({
  useCurrentStage: () => ({ currentStage: ref('wave') }),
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
