// @vitest-environment happy-dom
import { useConfirmDialog } from '@/composables/useConfirmDialog'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectSourceFileEntry } from '@ecos-studio/shared'
import ProjectSourcesPanel from './ProjectSourcesPanel.vue'
import ProjectSourceEditor from './ProjectSourceEditor.vue'

const mocks = vi.hoisted(() => ({
  listFiles: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
  searchFiles: vi.fn(),
  readManifest: vi.fn(),
  edit: vi.fn<(value: string) => void>(),
  reveal: vi.fn(),
  save: vi.fn<() => void>(),
}))
vi.mock('@/api/studioSources', () => ({ studioSourcesApi: mocks }))
vi.mock('@/utils/projectManagementRead', () => ({
  readProjectManagementManifest: mocks.readManifest,
}))
vi.mock('../monacoRuntime', () => ({
  getMonacoRuntime: () => ({
    KeyMod: { CtrlCmd: 1 },
    KeyCode: { KeyS: 2 },
    editor: {
      createModel: (initial: string) => {
        let value = initial
        return {
          getValue: () => value,
          setValue: (next: string) => {
            value = next
          },
          getLineCount: () => 20,
          getLineMaxColumn: () => 20,
          dispose: vi.fn(),
        }
      },
      create: (
        _host: HTMLElement,
        { model }: { model: { setValue: (value: string) => void } },
      ) => ({
        addCommand: (_keys: number, save: () => void) =>
          mocks.save.mockImplementation(save),
        onDidChangeModelContent: (change: () => void) =>
          mocks.edit.mockImplementation((content) => {
            model.setValue(content)
            change()
          }),
        createDecorationsCollection: () => ({ set: vi.fn() }),
        revealLineInCenter: mocks.reveal,
        setPosition: vi.fn(),
        updateOptions: vi.fn(),
        dispose: vi.fn(),
      }),
    },
  }),
}))

const root = '/projects/demo'
const path = 'rtl/top.sv'
const sdc = 'constraints/design.sdc'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.readManifest.mockResolvedValue(null)
  mocks.listFiles.mockResolvedValue({
    files: [
      { relativePath: path, name: 'top.sv', sizeBytes: 3, mtimeMs: 1, category: 'rtl' },
      {
        relativePath: sdc,
        name: 'design.sdc',
        sizeBytes: 3,
        mtimeMs: 1,
        category: 'constraints',
      },
    ],
    truncated: false,
  })
  mocks.readFile.mockImplementation(async (_root, relativePath) => ({
    relativePath,
    content: 'old',
    sizeBytes: 3,
    mtimeMs: 1,
    readonly: false,
  }))
  mocks.writeFile.mockResolvedValue({ relativePath: path, sizeBytes: 3, mtimeMs: 2 })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('ProjectSourcesPanel', () => {
  it.each([
    ['README.md', 'doc', 'markdown'],
    ['ecc.toml', 'config', 'ini'],
    [sdc, 'constraints', 'tcl'],
    [path, 'rtl', 'systemverilog'],
  ] as const)(
    'automatically opens %s at its category priority',
    async (file, category, language) => {
      const entries: Pick<ProjectSourceFileEntry, 'relativePath' | 'category'>[] = [
        { relativePath: 'README.md', category: 'doc' },
        { relativePath: 'ecc.toml', category: 'config' },
        { relativePath: sdc, category: 'constraints' },
        { relativePath: path, category: 'rtl' },
      ]
      mocks.listFiles.mockResolvedValue({
        files: entries
          .slice(0, entries.findIndex((entry) => entry.category === category) + 1)
          .map(
            ({ relativePath, category }): ProjectSourceFileEntry => ({
              relativePath,
              category,
              name: relativePath.split('/').pop()!,
              sizeBytes: 3,
              mtimeMs: 1,
            }),
          ),
        truncated: false,
      })
      const wrapper = mount(ProjectSourcesPanel, {
        props: { projectRoot: root },
        global: { stubs: { ProjectSourceEditor: true } },
      })
      try {
        await flushPromises()
        expect(mocks.readFile).toHaveBeenCalledExactlyOnceWith(root, file)
        expect(wrapper.getComponent(ProjectSourceEditor).props('language')).toBe(language)
        expect(wrapper.getComponent(ProjectSourceEditor).props('content')).toBe('old')
      } finally {
        wrapper.unmount()
      }
    },
  )

  it('offers RTL Studio in the source actions when enabled and emits the project action', async () => {
    const wrapper = mount(ProjectSourcesPanel, {
      props: { projectRoot: root },
      global: { stubs: { ProjectSourceEditor: true } },
    })
    try {
      await flushPromises()
      const buttons = () => wrapper.get('.source-actions').findAll('button')
      expect(buttons().some((button) => button.text().includes('RTL Studio'))).toBe(false)
      await wrapper.setProps({ showRtlStudio: true })
      await buttons()
        .find((button) => button.text() === 'RTL Studio generated sources')!
        .trigger('click')
      expect(wrapper.emitted('open-rtl-studio')).toEqual([[]])
    } finally {
      wrapper.unmount()
    }
  })

  it('opens a specified constraint before the default RTL file', async () => {
    const wrapper = mount(ProjectSourcesPanel, {
      props: { projectRoot: root, initialFile: sdc, initialLine: 8 },
      global: { stubs: { ProjectSourceEditor: true } },
    })
    try {
      await flushPromises()
      expect(mocks.readFile).toHaveBeenCalledExactlyOnceWith(root, sdc)
      expect(wrapper.getComponent(ProjectSourceEditor).props('location')).toEqual({
        line: 8,
      })
    } finally {
      wrapper.unmount()
    }
  })

  it('opens and reveals a deep-linked file and saves via the Monaco shortcut', async () => {
    const wrapper = mount(ProjectSourcesPanel, {
      props: {
        projectRoot: root,
        initialFile: path,
        initialLine: 8,
        selectedWorkspacePath: root + '/ws_01',
      },
    })
    await flushPromises()
    await vi.dynamicImportSettled()
    expect(mocks.reveal).toHaveBeenCalledWith(8)
    expect(mocks.readFile).toHaveBeenCalledExactlyOnceWith(root, path)
    expect(wrapper.getComponent(ProjectSourceEditor).props('language')).toBe(
      'systemverilog',
    )
    mocks.edit('new')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('Modified')
    mocks.save()
    await flushPromises()
    expect(mocks.writeFile).toHaveBeenCalledExactlyOnceWith(root, path, 'new')
    expect(wrapper.emitted('saved')).toEqual([[path]])
    expect(wrapper.text()).not.toContain('Modified')
    expect(
      wrapper.findAll('.source-actions button').map((button) => button.text()),
    ).toEqual(['Save (Ctrl+S)', 'Reload'])
    wrapper.unmount()
  })

  it('filters files and jumps to the line and column of a cross-file match', async () => {
    vi.useFakeTimers()
    mocks.searchFiles.mockResolvedValue({
      hits: [{ relativePath: sdc, line: 7, column: 4, preview: 'create_clock' }],
      truncated: false,
    })
    const wrapper = mount(ProjectSourcesPanel, { props: { projectRoot: root } })
    await flushPromises()
    await wrapper.get('input').setValue('top')
    expect(wrapper.findAll('.source-item').map((item) => item.text())).toEqual([
      expect.stringContaining(path),
    ])
    await wrapper.get('.source-modes button:last-child').trigger('click')
    await wrapper.get('input').setValue('create_clock')
    await vi.advanceTimersByTimeAsync(220)
    await wrapper.get('.source-hit').trigger('click')
    await wrapper.vm.$nextTick()
    expect(mocks.searchFiles).toHaveBeenCalledWith(root, 'create_clock')
    expect(wrapper.getComponent(ProjectSourceEditor).props('location')).toEqual({
      line: 7,
      column: 4,
    })
    expect(mocks.readFile).toHaveBeenCalledWith(root, sdc)
    wrapper.unmount()
  })

  it('scans on demand, skips oversized files, jumps to the diagnostic and refreshes after save', async () => {
    const duplicate = 'rtl/duplicate.sv'
    const oversized = 'constraints/timing_large.tcl'
    const contents: Record<string, string> = {
      [path]: 'module top; endmodule',
      [duplicate]: '// duplicate below\nmodule top; endmodule',
    }
    mocks.listFiles.mockResolvedValue({
      files: [
        { relativePath: path, name: 'top.sv', sizeBytes: 20, category: 'rtl' },
        { relativePath: duplicate, name: 'duplicate.sv', sizeBytes: 40, category: 'rtl' },
        {
          relativePath: oversized,
          name: 'timing_large.tcl',
          sizeBytes: 1024 * 1024,
          category: 'constraints',
        },
      ],
      truncated: false,
    })
    mocks.readManifest.mockResolvedValue({ base_design: { top_module: 'top' } })
    mocks.readFile.mockImplementation(async (_root, relativePath: string) => ({
      relativePath,
      content: contents[relativePath],
      sizeBytes: contents[relativePath]?.length,
      mtimeMs: 1,
      readonly: false,
    }))
    mocks.writeFile.mockImplementation(
      async (_root, relativePath: string, content: string) => {
        contents[relativePath] = content
        return { relativePath, sizeBytes: content.length, mtimeMs: 2 }
      },
    )
    const wrapper = mount(ProjectSourcesPanel, { props: { projectRoot: root } })
    try {
      await flushPromises()
      expect(mocks.readFile).toHaveBeenCalledExactlyOnceWith(root, path)
      expect(mocks.readManifest).not.toHaveBeenCalled()
      await wrapper.get('.hdl-check-toggle').trigger('click')
      await flushPromises()
      expect(wrapper.get('.hdl-check-toggle').text()).toBe(
        'HDL Check: 1 errors, 0 warnings',
      )
      expect(mocks.readFile).not.toHaveBeenCalledWith(root, oversized)
      await wrapper.get('.hdl-diagnostic').trigger('click')
      await flushPromises()
      await vi.dynamicImportSettled()
      expect(wrapper.getComponent(ProjectSourceEditor).props('path')).toBe(duplicate)
      expect(mocks.reveal).toHaveBeenCalledWith(2)
      mocks.edit('module helper; endmodule')
      await wrapper.vm.$nextTick()
      mocks.save()
      await flushPromises()
      expect(wrapper.get('.hdl-check-toggle').text()).toBe(
        'HDL Check: 2 modules · Partial',
      )
      expect(wrapper.find('.hdl-diagnostic').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('keeps a modified buffer when the user declines reload', async () => {
    const wrapper = mount(ProjectSourcesPanel, {
      props: { projectRoot: root, initialFile: path },
    })
    await vi.waitFor(() =>
      expect(wrapper.findComponent(ProjectSourceEditor).exists()).toBe(true),
    )
    const dialog = useConfirmDialog()
    wrapper.getComponent(ProjectSourceEditor).vm.$emit('edit', 'draft')
    await wrapper.vm.$nextTick()
    await wrapper.get('.source-actions button:last-child').trigger('click')
    expect(dialog.active.value?.options.confirmLabel).toBe('Discard edits')
    dialog.settle(dialog.active.value!, false)
    await flushPromises()
    expect(wrapper.getComponent(ProjectSourceEditor).props('content')).toBe('draft')
    expect(mocks.readFile).toHaveBeenCalledOnce()
    wrapper.unmount()
  })
})
