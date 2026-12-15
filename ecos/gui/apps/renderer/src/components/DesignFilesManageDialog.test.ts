// @vitest-environment happy-dom
import { mount, flushPromises } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import DesignFilesManageDialog from './DesignFilesManageDialog.vue'

const listDesignFiles = vi.hoisted(() =>
  vi.fn(async () => [{ resolvedPath: '/project/top.sv' }]),
)
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({ workspace: { listDesignFiles } }),
}))
vi.mock('@/composables/useWorkspace', () => ({ useWorkspace: () => ({}) }))

it('loads existing files once on an open inline mount', async () => {
  const wrapper = mount(DesignFilesManageDialog, {
    props: { modelValue: true, inline: true },
  })
  await flushPromises()
  expect(wrapper.text()).toContain('/project/top.sv')
  expect(listDesignFiles).toHaveBeenCalledOnce()
  wrapper.unmount()
})
