// @vitest-environment happy-dom
import { mount, flushPromises } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import ProjectDoctorHealth from './ProjectDoctorHealth.vue'
const { inspect, repair } = vi.hoisted(() => ({ inspect: vi.fn(), repair: vi.fn() }))
vi.mock('@/platform/desktop', () => ({
  getOptionalDesktopApi: () => ({
    diagnostics: { inspectProjectDoctor: inspect, repairProjectDoctor: repair },
  }),
}))
const checked = {
  availability: 'checked',
  status: 'ok',
  checked: 1,
  inconsistent: 0,
  findings: [],
}
const findings = [
  'refresh-staging',
  'missing-directory',
  'unregistered-directory',
  'invalid-workspace',
].map((check) => ({
  check,
  status: 'fail',
  workspace_id: check,
  workspace: '/p/' + check,
  detail: 'Finding ' + check,
}))
const failed = { ...checked, status: 'failed', inconsistent: findings.length, findings }
function render() {
  return mount(ProjectDoctorHealth, {
    props: { projectPath: '/p' },
    global: {
      stubs: {
        Dialog: { template: '<div role="dialog"><slot/><slot name="footer"/></div>' },
      },
    },
  })
}
it('previews every repair, labels manual restore, and rechecks after confirmation', async () => {
  inspect.mockResolvedValueOnce(failed).mockResolvedValueOnce(checked)
  repair.mockResolvedValueOnce({
    ...checked,
    status: 'fixed',
    findings: [{ ...findings[1], fix: 'removed' }],
  })
  const wrapper = render()
  await flushPromises()
  await wrapper.get('button').trigger('click')
  for (const f of findings) expect(wrapper.text()).toContain(f.workspace)
  expect(wrapper.text()).toMatch(/manually|手动/)
  expect(repair).not.toHaveBeenCalled()
  await wrapper
    .findAll('button')
    .find((b) => b.text().includes('doctor --fix'))!
    .trigger('click')
  await flushPromises()
  expect(repair).toHaveBeenCalledWith({ projectPath: '/p', action: 'fix' })
  expect(wrapper.text()).toContain('removed')
  expect(wrapper.emitted('repaired')).toEqual([['/p']])
  expect(wrapper.find('.health').exists()).toBe(false)
})
it('discards a late report after switching to a healthy project', async () => {
  let finish!: (v: unknown) => void
  inspect
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    .mockResolvedValueOnce(checked)
  const wrapper = render()
  await wrapper.setProps({ projectPath: '/b' })
  finish(failed)
  await flushPromises()
  expect(wrapper.text()).toBe('')
})

it('stays silent when doctor is unavailable', async () => {
  inspect.mockResolvedValueOnce({
    availability: 'unavailable',
    checked: 0,
    inconsistent: 0,
    findings: [],
    reason: 'Unknown command',
  })
  const wrapper = render()
  await flushPromises()
  expect(wrapper.text()).toBe('')
})
