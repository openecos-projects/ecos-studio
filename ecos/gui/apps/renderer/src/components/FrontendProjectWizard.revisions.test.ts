// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'
import { createProjectManifestDraft } from '@ecos-studio/shared'
import type { WorkspaceConfig } from '@/types'
import { frontendWorkspaceOptions } from '@/utils/frontendWorkspaceConfig'
import FrontendProjectWizard from './FrontendProjectWizard.vue'

const mocks = vi.hoisted(() => ({
  manifest: vi.fn(),
  history: vi.fn(),
  files: vi.fn(),
}))

vi.mock('@/utils/projectManagementRead', () => ({
  readProjectManagementManifest: mocks.manifest,
}))
vi.mock('@/utils/projectHistory', () => ({ loadProjectHistory: async () => [] }))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    workspace: { frontendRtlHistory: mocks.history },
    dialog: { pickFiles: mocks.files },
  }),
}))
vi.mock('@/api/frontendCatalog', () => ({
  listFrontendCatalogApi: vi.fn(),
  validateFrontendConfigApi: vi.fn(),
}))

const root = '/projects/FIFO'
const context = {
  mode: 'select' as const,
  project_name: 'FIFO',
  project_root: root,
  project_json_path: root + '/project.json',
}
const revision = {
  id: 'abcdef12'.repeat(5),
  message: '修复满标识',
  author: 'Tester',
  date: '2026-01-01',
}
const base = {
  frontend_design_kind: 'generic_rtl',
  top_module: 'fifo_top',
  clock: 'clk',
  rtl_list: ['/external/fifo.sv', '/external/fifo.svh'],
  parameters: { frequency_max: 125 },
}

beforeEach(() => {
  mocks.history.mockReset().mockResolvedValue([revision])
  mocks.manifest.mockReset().mockResolvedValue({
    ...createProjectManifestDraft({
      name: 'FIFO',
      designName: 'fifo',
      rootPath: root,
      projectType: 'frontend',
    }),
    base_design: base,
  })
})

async function wizard(initial: Partial<WorkspaceConfig> = {}) {
  const wrapper = mount(FrontendProjectWizard, {
    props: {
      initialConfig: {
        designTool: 'frontend',
        frontend_design_kind: 'generic_rtl',
        directory: root + '/100MHz_rvcore',
        project_context: context,
        ...initial,
      },
      lockWorkspaceDirectory: !!initial.replaceExistingWorkspace,
    },
  })
  const click = async (label: string) => {
    const button = wrapper.findAll('button').find((b) => b.text() === label)!
    expect(button.attributes('disabled')).toBeUndefined()
    await button.trigger('click')
    await flushPromises()
  }
  await flushPromises()
  await click('Continue')
  return {
    wrapper,
    click,
    created: () => wrapper.emitted('create')![0][0] as WorkspaceConfig,
  }
}

it('pins the full revision, keeps live inputs in the project and retains independent parameters', async () => {
  const { wrapper, click, created } = await wizard()
  expect(mocks.history).toHaveBeenCalledWith(root)
  const select = wrapper.get('select[aria-label="RTL Version"]')
  expect(select.text()).toContain('abcdef12 · 修复满标识')
  expect(wrapper.text()).not.toContain('Choose RTL Files')
  expect(wrapper.get('input[placeholder="e.g. simple_counter"]').element).toHaveProperty(
    'value',
    'fifo_top',
  )
  expect(wrapper.get('input[type=number]').element).toHaveProperty('value', '125')
  await wrapper.get('input[type=number]').setValue('100')
  await select.setValue(revision.id)
  expect(wrapper.text()).toContain('read-only')
  await click('Continue')
  expect(wrapper.text()).toContain(revision.id)
  expect(wrapper.text()).not.toContain('/external/')
  await click('Create Workspace')
  const draft = created()
  expect(frontendWorkspaceOptions(draft, draft.directory)).toMatchObject({
    directory: root + '/100MHz_rvcore',
    rtl_list: base.rtl_list,
    filelist: '',
    parameters: {
      rtl_project_root: root,
      rtl_revision: revision.id,
      clock: 'clk',
      frequency_max: 100,
    },
  })
  expect(base.parameters).toEqual({ frequency_max: 125 })
  wrapper.unmount()
})

it('offers a retry and keeps the working tree selectable when history is unavailable', async () => {
  mocks.history.mockRejectedValueOnce(new Error('Cannot read versions'))
  const { wrapper, click, created } = await wizard({
    parameters: {
      input_filelist: '/old/workspace/filelist.f',
      rtl_revision: revision.id,
    },
  })
  expect(wrapper.get('[role=alert]').text()).toContain('Cannot read versions')
  await click('Retry')
  await wrapper.get('select').setValue(revision.id)
  await wrapper.get('select').setValue('')
  await click('Continue')
  await click('Create Workspace')
  expect(created().parameters).toMatchObject({ rtl_project_root: root, rtl_revision: '' })
  expect(created().parameters).not.toHaveProperty('input_filelist')
  wrapper.unmount()
})

it('keeps a fixed workspace pinned when reconfiguring parameters', async () => {
  const { wrapper, click, created } = await wizard({
    replaceExistingWorkspace: true,
    rtl_list: [root + '/100MHz_rvcore/origin/rtl/fifo.sv'],
    parameters: {
      rtl_revision: revision.id,
      rtl_project_root: root,
      top_module: 'experimental',
    },
  })
  expect(wrapper.get('select').attributes('disabled')).toBeDefined()
  await click('Continue')
  await click('Save Changes')
  expect(created().rtl_list).toEqual(base.rtl_list)
  expect(created().parameters).toMatchObject({
    rtl_revision: revision.id,
    top_module: 'experimental',
  })
  wrapper.unmount()
})

it('initializes managed RTL on project creation without creating a revision', async () => {
  const { wrapper, click, created } = await wizard({
    project_context: { ...context, mode: 'create' },
    parameters: { design: 'fifo' },
    rtl_list: ['/external/fifo.sv'],
  })
  expect(mocks.history).not.toHaveBeenCalled()
  expect(wrapper.text()).toContain('Choose RTL Files')
  await click('Continue')
  await click('Create Workspace')
  expect(created().parameters).toMatchObject({ rtl_project_root: root, rtl_revision: '' })
  wrapper.unmount()
})

it('keeps filelist-based projects outside revision management', async () => {
  const { wrapper, click, created } = await wizard({
    project_context: { ...context, mode: 'create' },
    parameters: { design: 'fifo' },
    filelist: '/external/design.f',
  })
  expect(mocks.history).not.toHaveBeenCalled()
  await click('Continue')
  await click('Create Workspace')
  expect(created().parameters).not.toHaveProperty('rtl_project_root')
  expect(created().parameters).not.toHaveProperty('rtl_revision')
  wrapper.unmount()
})
