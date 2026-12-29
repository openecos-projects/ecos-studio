// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'
import type { FrontendInputs, FrontendRtlProject } from '@ecos-studio/shared'
import FrontendSrcWorkspace from './FrontendSrcWorkspace.vue'

const workspace = vi.hoisted(() => ({
  frontendInputs: vi.fn(),
  listFrontendDirectory: vi.fn(),
  openFrontendDirectory: vi.fn(),
  saveFrontendSources: vi.fn(),
  frontendRtlProject: vi.fn(),
  commitFrontendRtl: vi.fn(),
  listFrontendArtifacts: vi.fn(),
  openFrontendArtifacts: vi.fn(),
  readFrontendArtifact: vi.fn(),
  frontendRevisionFiles: vi.fn(),
  readFrontendRevision: vi.fn(),
  exportFrontendRevision: vi.fn(),
  restoreFrontendRevision: vi.fn(),
}))
vi.mock('@/platform/desktop', () => ({ getDesktopApi: () => ({ workspace }) }))
const live = '/chip/100MHz'
const fixed = '/chip/frozen'
const commit = {
  id: 'abcd1234'.repeat(5),
  message: 'Initial',
  author: 'Tester',
  date: '2026-01-01T00:00:00Z',
}
const project: FrontendRtlProject = {
  root: '/chip',
  name: 'Chip',
  changes: [{ status: 'M', path: 'rtl/top.sv' }],
  history: [commit],
  workspaces: [
    { name: '100MHz', root: live, status: 'outdated', revision: '' },
    { name: 'frozen', root: fixed, status: 'current', revision: commit.id },
  ],
}
const top = '/chip/rtl/top.sv'
const inputs: FrontendInputs = {
  root: live,
  sourceRoot: '/chip',
  project,
  kind: 'project_inputs',
  layout: 'workspace',
  design_kind: 'generic_rtl',
  design: 'Chip',
  top: 'top',
  clock: 'clk',
  files: [{ role: 'source', path: top, origin: 'design.f' }],
  selection: { revision: 'rev', paths: [top] },
  runs: [],
  extensions: [],
  defines: [],
  unsupported: [],
}

beforeEach(() => {
  vi.resetAllMocks()
  workspace.frontendInputs.mockResolvedValue(inputs)
  workspace.frontendRtlProject.mockResolvedValue(project)
  workspace.listFrontendDirectory.mockImplementation(async (_root, folder) =>
    folder === '/chip'
      ? [{ name: 'rtl', path: folder + '/rtl', directory: true }]
      : [{ name: 'top.sv', path: top, directory: false }],
  )
  workspace.listFrontendArtifacts.mockImplementation(async (_root, folder) => {
    if (folder === fixed)
      return [{ name: 'origin', path: fixed + '/origin', directory: true }]
    if (folder === fixed + '/origin')
      return [{ name: 'rtl', path: fixed + '/origin/rtl', directory: true }]
    return ['old.sv', 'other.sv'].map((name) => ({
      name,
      path: folder + '/' + name,
      directory: false,
    }))
  })
})

async function show(root = live) {
  const w = mount(FrontendSrcWorkspace, {
    props: {
      genericRtl: true,
      activeSource: null,
      sourceFocusTarget: null,
      sourceItems: [],
      sourceArtifacts: [],
      projectPath: root,
      fileIcon: () => '',
      shortPath: (p) => p,
      sourceDiagnosticLabel: () => '',
      sourceDisplayName: (i) => i.label,
    },
    global: {
      stubs: {
        FrontendSourceEditor: {
          name: 'FrontendSourceEditor',
          props: { readOnly: Boolean },
          emits: ['saved'],
          template: '<div />',
        },
        FrontendInputCode: true,
      },
    },
  })
  await flushPromises()
  return w
}

it('keeps the project, editable sources and workspace directories distinct', async () => {
  const w = await show()
  expect(w.get('.directory').text()).toBe('Chip')
  expect(w.text()).toContain('Working tree')
  expect(w.text()).toContain('Outdated')
  expect(w.text()).toContain(commit.id.slice(0, 7))
  expect(workspace.listFrontendDirectory).toHaveBeenCalledWith(live, '/chip/rtl')
  expect(workspace.listFrontendArtifacts).not.toHaveBeenCalled()
  await w.get('[aria-label="Open folder"]').trigger('click')
  expect(workspace.openFrontendArtifacts).toHaveBeenCalledWith(live, project.root)
  await w.get('[aria-label="Open folder Sources"]').trigger('click')
  expect(workspace.openFrontendDirectory).toHaveBeenCalledWith(live, project.root)
  await w.get('[title="/chip/frozen"]').trigger('click')
  await flushPromises()
  expect(workspace.listFrontendArtifacts).toHaveBeenCalledWith(live, fixed)
  const folderLabels = (kind: string) =>
    w.findAll(`[data-folder-kind="${kind}"]`).map((row) => row.get('span').text())
  expect(folderLabels('sources')).toEqual(['Sources'])
  expect(folderLabels('workspace')).toEqual(['100MHz', 'frozen'])
  await w.get('[aria-label="Open folder origin"]').trigger('click')
  expect(workspace.openFrontendArtifacts).toHaveBeenCalledWith(live, fixed + '/origin')
  await w.get('.directory button').trigger('click')
  expect(w.find('[title="/chip/frozen"]').exists()).toBe(false)
  await w.get('.directory button').trigger('click')
  await flushPromises()
  expect(w.get('[title="/chip/frozen"]').attributes('aria-expanded')).toBe('true')
  await w
    .findAll('button')
    .find((b) => b.text() === 'New file')!
    .trigger('click')
  await w.get('.new input').setValue('local.svh')
  await w.get('.new .primary').trigger('click')
  workspace.saveFrontendSources.mockResolvedValueOnce(inputs)
  await w.get('footer .primary').trigger('click')
  await flushPromises()
  expect(workspace.frontendRtlProject).toHaveBeenCalledWith(live)
  expect(workspace.saveFrontendSources).toHaveBeenCalledWith(
    expect.objectContaining({ root: live, paths: [top, '/chip/include/local.svh'] }),
  )
  w.unmount()
})

it('commits only by explicit submission with a message, head and no pending edits', async () => {
  const w = await show()
  await w.get('[aria-label="Source control"]').trigger('click')
  await flushPromises()
  expect(w.get('.changes').text()).toContain('rtl/top.sv')
  expect(w.get('article').text()).toContain('Initial')
  const message = w.get('[aria-label="Commit message"]')
  await message.setValue('    ')
  await w.get('form').trigger('submit')
  expect(workspace.commitFrontendRtl).not.toHaveBeenCalled()
  await message.setValue('  修复时序  ')
  await w.setProps({ inputsBlocked: true })
  expect(w.get('button[type=submit]').attributes('disabled')).toBeDefined()
  await w.setProps({ inputsBlocked: false })
  expect(workspace.commitFrontendRtl).not.toHaveBeenCalled()
  workspace.commitFrontendRtl.mockRejectedValueOnce(new Error('Head changed'))
  await w.get('form').trigger('submit')
  await flushPromises()
  expect(w.get('[role=alert]').text()).toContain('Head changed')
  expect((message.element as HTMLTextAreaElement).value.trim()).toBe('修复时序')
  const next = { ...commit, id: 'b'.repeat(40), message: '修复时序' }
  workspace.commitFrontendRtl.mockResolvedValueOnce({
    ...project,
    changes: [],
    history: [next, commit],
  })
  await w.get('form').trigger('submit')
  await flushPromises()
  expect(workspace.commitFrontendRtl).toHaveBeenCalledWith(live, '修复时序', commit.id)
  expect(w.get('article').text()).toContain('修复时序')
  expect(w.get('button[type=submit]').attributes('disabled')).toBeDefined()
  expect((message.element as HTMLTextAreaElement).value).toBe('')
  w.unmount()
})

it('previews pinned files read only and ignores a late read of an older file', async () => {
  workspace.frontendInputs.mockResolvedValueOnce({
    ...inputs,
    root: fixed,
    selection: { reason: 'Locked' },
  })
  const w = await show(fixed)
  expect(w.text()).not.toContain('New file')
  expect(w.getComponent({ name: 'FrontendSourceEditor' }).props('readOnly')).toBe(true)
  expect(workspace.listFrontendDirectory).not.toHaveBeenCalled()
  let resolve!: (text: string) => void
  workspace.readFrontendArtifact
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    .mockResolvedValueOnce('module other;')
  await w.get('[aria-label="Preview old.sv"]').trigger('click')
  await w.get('[aria-label="Preview other.sv"]').trigger('click')
  await flushPromises()
  resolve('module old;')
  await flushPromises()
  expect(workspace.readFrontendArtifact).toHaveBeenCalledWith(
    fixed,
    fixed + '/origin/rtl/other.sv',
  )
  expect(w.get('frontend-input-code-stub').attributes('text')).toBe('module other;')
  expect(w.emitted('open-source')).toBeUndefined()
  await w.get('[aria-label="Close preview"]').trigger('click')
  expect(w.find('frontend-input-code-stub').exists()).toBe(false)
  await w.get('[aria-label="Source control"]').trigger('click')
  await flushPromises()
  expect(w.text()).toContain('Pinned RTL')
  expect(w.text()).not.toContain('Restore…')
  expect(w.text()).toContain('Export…')
  expect(w.find('form').exists()).toBe(false)
  w.unmount()
})

it('refreshes projects after editor saves and window focus without reverting newer state', async () => {
  const w = await show()
  let resolve!: (value: FrontendRtlProject) => void
  workspace.frontendRtlProject
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    .mockResolvedValueOnce({
      ...project,
      workspaces: [{ ...project.workspaces[0], status: 'current' }],
    })
  window.dispatchEvent(new Event('focus'))
  w.getComponent({ name: 'FrontendSourceEditor' }).vm.$emit('saved')
  await flushPromises()
  resolve(project)
  await flushPromises()
  expect(w.text()).not.toContain('Outdated')
  expect(workspace.frontendRtlProject).toHaveBeenCalledTimes(2)
  expect(workspace.commitFrontendRtl).not.toHaveBeenCalled()
  w.unmount()
})

it('shows files from the selected commit and never redirects history clicks to live sources', async () => {
  const w = await show()
  workspace.frontendRevisionFiles.mockResolvedValueOnce(['rtl/first.sv', 'rtl/last.sv'])
  await w.get('[aria-label="Source control"]').trigger('click')
  await flushPromises()
  await w.get('article nav button').trigger('click')
  await flushPromises()
  expect(workspace.frontendRevisionFiles).toHaveBeenCalledWith(live, commit.id)
  const files = w.findAll('dialog aside button')
  expect(files.map((file) => file.text())).toEqual(['rtl/first.sv', 'rtl/last.sv'])
  let resolve!: (s: string) => void
  workspace.readFrontendRevision
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    .mockResolvedValueOnce('module last;')
  await files[0].trigger('click')
  await files[1].trigger('click')
  await flushPromises()
  resolve('module first;')
  await flushPromises()
  expect(workspace.readFrontendRevision).toHaveBeenCalledWith(
    live,
    commit.id,
    'rtl/last.sv',
  )
  expect(w.get('dialog frontend-input-code-stub').attributes('text')).toBe('module last;')
  expect(w.emitted('open-source')).toBeUndefined()
  await w.get('[aria-label="Close revision preview"]').trigger('click')
  await flushPromises()
  expect(w.find('dialog').exists()).toBe(false)
  w.unmount()
})

it('exports to a chosen folder, restores only clean editors and refreshes only after confirmation', async () => {
  const w = await show()
  await w.get('[aria-label="Source control"]').trigger('click')
  await flushPromises()
  workspace.exportFrontendRevision.mockResolvedValueOnce('/dest/src')
  const [, exportButton, restoreButton] = w.findAll('article nav button')
  await exportButton.trigger('click')
  await flushPromises()
  expect(workspace.exportFrontendRevision).toHaveBeenCalledWith(live, commit.id)
  expect(w.get('article [role="status"]').text()).toContain('/dest/src')
  await w.setProps({ inputsBlocked: true })
  expect(restoreButton.attributes('disabled')).toBeDefined()
  await w.setProps({ inputsBlocked: false })
  workspace.frontendRtlProject.mockClear()
  workspace.restoreFrontendRevision
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true)
  await restoreButton.trigger('click')
  await flushPromises()
  expect(workspace.frontendRtlProject).not.toHaveBeenCalled()
  expect(w.find('article [role="status"]').exists()).toBe(false)
  await restoreButton.trigger('click')
  await flushPromises()
  expect(workspace.restoreFrontendRevision).toHaveBeenCalledWith(live, commit.id)
  expect(workspace.frontendRtlProject).toHaveBeenCalledWith(live)
  expect(w.get('article [role="status"]').text()).toContain('backup')
  w.unmount()
})

it('reopens a collapsed project on source navigation, without switching workspaces', async () => {
  const w = await show()
  await w.get('.directory button').trigger('click')
  expect(w.find('.disk').exists()).toBe(false)
  await w.setProps({ activeSource: { path: top, label: 'top.sv' } })
  await flushPromises()
  expect(w.get('.file.active .disk').attributes('title')).toBe(top)
  expect(workspace.listFrontendArtifacts).not.toHaveBeenCalled()
  w.unmount()
})

it('follows a nested file inside a pinned workspace without expanding the live tree', async () => {
  const path = fixed + '/origin/rtl/logic/core.sv'
  workspace.frontendInputs.mockResolvedValueOnce({
    ...inputs,
    root: fixed,
    files: [{ role: 'source', path, origin: 'design.f' }],
    selection: { reason: 'Locked' },
  })
  workspace.listFrontendArtifacts.mockImplementation(async (_root, folder) => {
    const name = path.slice(folder.length + 1).split('/')[0]
    return [{ name, path: folder + '/' + name, directory: name !== 'core.sv' }]
  })
  const w = await show(fixed)
  await w.setProps({ activeSource: { path, label: 'core.sv' } })
  await flushPromises()
  expect(w.get('.file.active .disk').attributes('title')).toBe(path)
  expect(workspace.listFrontendDirectory).not.toHaveBeenCalled()
  w.unmount()
})
