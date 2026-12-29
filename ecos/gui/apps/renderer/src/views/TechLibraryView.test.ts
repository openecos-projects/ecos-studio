// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { expect, it, vi } from 'vitest'
import TechLibraryView from './TechLibraryView.vue'

const currentProject = ref({ path: '/a' })
const loadTechLibrary = vi.fn()
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({ currentProject, resourceVersions: ref({}) }),
}))
vi.mock('@/api/workspaceResources', () => ({
  getWorkspaceResourceIndexApi: async () => ({}),
}))
vi.mock('@/applications/editor/tech-library/loader', () => ({
  loadTechLibrary: (...args: unknown[]) => loadTechLibrary(...args),
}))

it('keeps the current library error when a previous workspace load fails late', async () => {
  let fail!: (error: Error) => void
  loadTechLibrary
    .mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject
      }),
    )
    .mockRejectedValueOnce(Error('current library unavailable'))
  const wrapper = mount(TechLibraryView, {
    global: { stubs: { TechPreviewCanvas: true } },
  })
  await flushPromises()
  currentProject.value = { path: '/b' }
  await flushPromises()
  fail(Error('stale library error'))
  await flushPromises()
  expect(wrapper.text()).toContain('current library unavailable')
  expect(wrapper.text()).not.toContain('stale library error')
  wrapper.unmount()
})
