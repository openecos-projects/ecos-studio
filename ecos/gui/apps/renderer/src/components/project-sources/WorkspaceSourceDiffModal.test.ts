// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'
import WorkspaceSourceDiffModal from './WorkspaceSourceDiffModal.vue'

const { diffWorkspace } = vi.hoisted(() => ({ diffWorkspace: vi.fn() }))
vi.mock('@/api/studioSources', () => ({ studioSourcesApi: { diffWorkspace } }))

const root = '/project'
const workspace = '/project/ws_1'
function render(refreshDisabled = false) {
  return mount(WorkspaceSourceDiffModal, {
    props: {
      projectRoot: root,
      workspacePath: workspace,
      workspaceLabel: 'ws_1',
      refreshDisabled,
    },
    global: {
      stubs: { Dialog: { template: '<div><slot/><slot name="footer"/></div>' } },
    },
  })
}
beforeEach(() => {
  diffWorkspace.mockReset()
})

it('colors change lines and emits both workspace actions', async () => {
  diffWorkspace.mockResolvedValue({
    hasChanges: true,
    files: [
      {
        relativePath: 'core.sv',
        status: 'modified',
        unifiedDiff:
          '--- workspace/core.sv\n+++ project/core.sv\n@@ -1 +1 @@\n-old\n+new\n',
      },
      { relativePath: 'new.sdc', status: 'added', unifiedDiff: '' },
      { relativePath: 'gone.v', status: 'removed', unifiedDiff: '' },
      { relativePath: 'same.sv', status: 'unchanged', unifiedDiff: '' },
    ],
  })
  const wrapper = render()
  await flushPromises()
  expect(diffWorkspace).toHaveBeenCalledExactlyOnceWith(root, workspace)
  expect(
    wrapper.findAll('.diff-pill').map((item) => item.attributes('data-status')),
  ).toEqual(['modified', 'added', 'removed'])
  expect(wrapper.get('.diff-removed').text()).toBe('-old')
  expect(wrapper.get('.diff-added').text()).toBe('+new')
  expect(wrapper.text()).not.toContain('same.sv')
  const [branch, refresh] = wrapper.findAll('.diff-actions button')
  await branch!.trigger('click')
  await refresh!.trigger('click')
  expect(wrapper.emitted('create-verification-branch')).toEqual([[]])
  expect(wrapper.emitted('refresh-workspace')).toEqual([[]])
  wrapper.unmount()
})

it('presents an in-sync state and respects the refresh guard', async () => {
  diffWorkspace.mockResolvedValue({ files: [], hasChanges: false })
  const wrapper = render(true)
  await flushPromises()
  expect(wrapper.text()).toContain('Project sources match this workspace snapshot.')
  expect(
    wrapper.get('.diff-actions button:last-child').attributes('disabled'),
  ).toBeDefined()
  wrapper.unmount()
})

it('reports an unavailable snapshot', async () => {
  diffWorkspace.mockRejectedValue(new Error('No workspace source snapshots were found'))
  const wrapper = render()
  await flushPromises()
  expect(wrapper.get('[role="alert"]').text()).toBe(
    'No workspace source snapshots were found',
  )
  wrapper.unmount()
})
