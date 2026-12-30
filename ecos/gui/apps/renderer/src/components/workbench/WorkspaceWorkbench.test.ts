// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import WorkspaceWorkbench from './WorkspaceWorkbench.vue'

it('renders the dashboard in the full-width workspace column', () => {
  const wrapper = mount(WorkspaceWorkbench, {
    slots: { left: '<div class="main-dashboard">Dashboard</div>' },
  })
  expect(wrapper.get('.workspace-workbench-full .main-dashboard').text()).toBe(
    'Dashboard',
  )
  wrapper.unmount()
})
