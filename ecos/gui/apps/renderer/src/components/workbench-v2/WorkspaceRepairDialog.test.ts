// @vitest-environment happy-dom
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import WorkspaceRepairDialog from './WorkspaceRepairDialog.vue'
const { preview, apply } = vi.hoisted(() => ({ preview: vi.fn(), apply: vi.fn() }))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    diagnostics: { previewWorkspaceRepair: preview, applyWorkspaceRepair: apply },
  }),
}))
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.clearAllMocks()
})
afterEach(() => {
  vi.useRealTimers()
})

const context = { projectPath: '/p', workspacePath: '/p/a', workspaceId: 'a' }
const action = {
  id: 'fork_candidate',
  tier: 'guided' as const,
  label_key: '',
  label_fallback: 'Fork',
}
const plan = {
  availability: 'available',
  mode: 'dry_run',
  status: 'planned',
  fingerprint: 'abc',
  changes: [{ target: 'density', before: 0.7, after: 0.55 }],
  warnings: ['modified config'],
  invalidates_steps: ['cts'],
  rerun_from_step: 'placement',
}
const render = () =>
  mount(WorkspaceRepairDialog, {
    props: { context, action },
    global: {
      stubs: { Dialog: { template: '<div><slot/><slot name="footer"/></div>' } },
    },
  })
it('requires a current preview for the edited candidate and re-previews rejected repairs', async () => {
  preview.mockResolvedValue(plan)
  apply
    .mockResolvedValueOnce({ ...plan, status: 'rejected', reason: 'workspace_busy' })
    .mockResolvedValueOnce({
      ...plan,
      status: 'applied',
      target_workspace: '/p/new',
      verification: { blocker_resolved: true, remaining_blockers: 0 },
    })
  const wrapper = render()
  await flushPromises()
  expect(preview).toHaveBeenCalledWith({
    ...context,
    action: 'fork_candidate',
    targetWorkspace: 'a_fix',
  })
  expect(wrapper.text()).toContain('density')
  await wrapper.get('input').setValue('valid')
  expect(wrapper.text()).not.toContain('density')
  expect(wrapper.find('[data-repair-action="apply-only"]').exists()).toBe(false)
  await wrapper.get('input').setValue('../bad')
  expect(wrapper.find('button.wb-primary').exists()).toBe(false)
  await wrapper.get('input').setValue('new')
  await vi.advanceTimersByTimeAsync(199)
  expect(preview).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(preview).toHaveBeenCalledTimes(2)
  await wrapper.get('[data-repair-action="apply-only"]').trigger('click')
  await flushPromises()
  expect(apply).toHaveBeenCalledWith({
    ...context,
    action: 'fork_candidate',
    targetWorkspace: 'new',
    expectedFingerprint: 'abc',
  })
  expect(wrapper.text()).toContain('workspace_busy')
  preview.mockResolvedValueOnce({ ...plan, fingerprint: 'def' })
  await wrapper.get('button').trigger('click')
  await flushPromises()
  await wrapper.get('[data-repair-action="apply-only"]').trigger('click')
  await flushPromises()
  expect(apply.mock.lastCall?.[0].expectedFingerprint).toBe('def')
  expect(wrapper.emitted('repaired')).toHaveLength(1)
  expect(wrapper.text()).toContain('Original blocker resolved')
  await wrapper.get('[data-repair-action="open-workspace"]').trigger('click')
  expect(wrapper.emitted('openWorkspace')).toEqual([['new']])
  wrapper.unmount()
})

it.each(['flat', 'nested'])(
  'edits %s fork settings and previews a single unambiguous Apply & Rerun payload',
  async (encoding) => {
    preview.mockResolvedValue(plan)
    apply.mockResolvedValue({
      ...plan,
      status: 'applied',
      target_workspace: '/p/a_fix',
      rerun_from_step: 'pre_floorplan',
      verification: { blocker_resolved: true, remaining_blockers: 0 },
    })
    const paramAction = {
      ...action,
      rerun_from_step: 'pre_floorplan',
      prefer_fork: true,
      params:
        encoding === 'flat'
          ? { step: 'pre_floorplan', 'floorplan.core_util': 0.6 }
          : { from_step: 'pre_floorplan', params: { 'floorplan.core_util': 0.6 } },
    }
    const wrapper = mount(WorkspaceRepairDialog, {
      props: { context, action: paramAction },
      global: {
        stubs: { Dialog: { template: '<div><slot/><slot name="footer"/></div>' } },
      },
    })
    try {
      await flushPromises()
      const paramInput = wrapper.get('input[id="dialog-param-floorplan.core_util"]')
      await paramInput.setValue('0.55')
      await vi.advanceTimersByTimeAsync(200)
      await wrapper.get('[data-repair-action="apply-and-rerun"]').trigger('click')
      await flushPromises()
      expect(apply).toHaveBeenCalledWith({
        ...context,
        action: 'fork_candidate',
        targetWorkspace: 'a_fix',
        params: { from_step: 'pre_floorplan', params: { 'floorplan.core_util': 0.55 } },
        expectedFingerprint: 'abc',
      })
      expect(wrapper.emitted('repairedAndRun')).toEqual([
        [
          {
            workspaceId: 'a_fix',
            rerunFromStep: 'pre_floorplan',
            actionId: 'fork_candidate',
          },
        ],
      ])
    } finally {
      wrapper.unmount()
    }
  },
)
it('ignores late previews after the candidate changes and presents the legacy command', async () => {
  let finish!: (value: typeof plan) => void
  preview.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  preview.mockResolvedValueOnce({
    availability: 'unavailable',
    changes: [],
    invalidates_steps: [],
    warnings: [],
    reason: 'Unknown command',
    cli_command: 'ecc diagnose --json',
  })
  const wrapper = render()
  await wrapper.get('input').setValue('new_candidate')
  await flushPromises()
  finish(plan)
  await flushPromises()
  expect(wrapper.find('.wb-primary').exists()).toBe(false)
  await vi.advanceTimersByTimeAsync(200)
  expect(wrapper.get('code').text()).toBe('ecc diagnose --json')
  wrapper.unmount()
})
