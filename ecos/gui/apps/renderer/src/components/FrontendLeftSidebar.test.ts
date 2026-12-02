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
    flowStages: ref([]),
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
