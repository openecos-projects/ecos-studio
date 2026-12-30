// @vitest-environment happy-dom
const confirm = vi.hoisted(() => vi.fn())
vi.mock('@/composables/useConfirmDialog', () => ({
  useConfirmDialog: () => ({ requestConfirmation: confirm }),
}))

import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { StateEnum } from '@/api/type'
import { frontendSourceLanguageForPath } from './frontendSourceLanguage'
import { attachRtlMonaco } from './rtlLanguage/rtlMonaco'
import { clearAllFrontendSourceDrafts } from './frontendSourceDraftStore'

const {
  runStepApi,
  getInfoApi,
  readText,
  writeText,
  editSource,
  editorContent,
  workspaceContext,
} = vi.hoisted(() => ({
  runStepApi: vi.fn(),
  workspaceContext: { path: '/work/demo', sessionId: 0 },
  getInfoApi: vi.fn(),
  readText: vi.fn(),
  writeText: vi.fn(),
  editSource: vi.fn<(text: string) => void>(),
  editorContent: vi.fn<() => string>(),
}))
vi.mock('@/api/flow', () => ({ runStepApi, getInfoApi }))
vi.mock('@/utils/projectFiles', () => ({
  readOptionalProjectTextFileTail: readText,
  writeProjectTextFile: writeText,
}))
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    currentProject: { value: { path: workspaceContext.path } },
    workspaceSession: {
      value: {
        workspaceId: 'workspace-demo',
        sessionId: String(workspaceContext.sessionId),
      },
    },
    showToast: vi.fn(),
    invalidateWorkspaceResources: vi.fn(),
  }),
}))
vi.mock('@/stores/themeStore', () => ({ useThemeStore: () => ({ isDark: false }) }))
vi.mock('./rtlLanguage/rtlMonaco', () => ({
  attachRtlMonaco: vi.fn(() => ({ dispose: vi.fn() })),
}))
vi.mock('./rtlLanguage/rtlLiveDiagnostics', () => ({
  attachRtlDiagnostics: vi.fn(() => ({ dispose: vi.fn() })),
  isRtlWarning: (issue: { code: string }) => issue.code === 'blocking-clocked',
}))
vi.mock('./monacoRuntime', () => ({
  nextMonacoEditorId: () => 1,
  setMonacoTheme: vi.fn(),
  getMonacoRuntime: () => ({
    MarkerSeverity: { Error: 8, Warning: 4 },
    KeyMod: { CtrlCmd: 1 },
    KeyCode: { KeyS: 1 },
    Uri: { from: vi.fn() },
    editor: {
      setModelMarkers: vi.fn(),
      create: () => {
        let model: { getValue(): string; setValue(value: string): void } | null = null
        let handleChange: (() => void) | undefined
        editorContent.mockImplementation(() => model?.getValue() ?? '')
        editSource.mockImplementation((value) => {
          model?.setValue(value)
          handleChange?.()
        })
        return {
          addCommand: vi.fn(),
          getPosition: () => ({ lineNumber: 1, column: 4 }),
          focus: vi.fn(),
          setPosition: vi.fn(),
          revealPositionInCenter: vi.fn(),
          setModel: (nextModel: typeof model) => {
            model = nextModel
          },
          updateOptions: vi.fn(),
          dispose: vi.fn(),
          onDidChangeModelContent: (handler: () => void) => {
            handleChange = handler
            return {
              dispose: () => {
                handleChange = undefined
              },
            }
          },
        }
      },
      createModel: () => {
        let content = ''
        return {
          getValue: () => content,
          setValue: (value: string) => {
            content = value
          },
          dispose: vi.fn(),
          getLineCount: () => 1,
          getLineMaxColumn: () => 40,
        }
      },
    },
  }),
}))

import FrontendSourceEditor from './FrontendSourceEditor.vue'
import { useResourceStalenessGuard } from '@/composables/useResourceStalenessGuard'

describe('Source drafts', () => {
  const core = { label: 'core.sv', path: 'core.sv' }
  const other = { label: 'other.v', path: 'other.v' }
  const coreDraft = 'module edited_core; endmodule'

  beforeEach(() => {
    clearAllFrontendSourceDrafts()
    workspaceContext.path = '/work/demo'
    workspaceContext.sessionId += 1
    const files = new Map([
      [core.path, 'module core; endmodule'],
      [other.path, 'module other; endmodule'],
    ])
    readText.mockReset().mockImplementation(async (path: string) => ({
      content: files.get(path),
      truncated: false,
    }))
    writeText.mockReset().mockImplementation(async (path: string, value: string) => {
      files.set(path, value)
    })
  })

  it('jumps and returns to the exact cursor without saving the draft and clears history on workspace changes', async () => {
    const rtlSources = { paths: [core.path, other.path], defines: [] }
    const wrapper = mount(FrontendSourceEditor, { props: { source: core, rtlSources } })
    await vi.dynamicImportSettled()
    await flushPromises()
    const [, instance, bridge] = vi.mocked(attachRtlMonaco).mock.calls.at(-1)!
    expect(instance.updateOptions).toHaveBeenCalledWith(
      expect.objectContaining({ occurrencesHighlight: 'off' }),
    )
    editSource(coreDraft)
    expect(bridge.path()).toBe(core.path)
    const there = { path: other.path, line: 1, column: 8, endColumn: 13 }
    bridge.navigate(there)
    expect(wrapper.emitted('navigate')).toEqual([[there]])
    await wrapper.setProps({ source: other, focusTarget: { ...there, token: 1 } })
    await flushPromises()
    expect(instance.setPosition).toHaveBeenCalledWith({ lineNumber: 1, column: 8 })
    await wrapper.get('button[aria-label="Go Back"]').trigger('click')
    expect(wrapper.emitted('navigate')?.at(-1)).toEqual([
      { path: core.path, line: 1, column: 4, endColumn: 4 },
    ])
    await wrapper.setProps({ source: core, focusTarget: null })
    await flushPromises()
    expect(editorContent()).toBe(coreDraft)
    expect(writeText).not.toHaveBeenCalled()
    const forward = () =>
      wrapper.get('button[aria-label="Go Forward"]').attributes('disabled')
    expect(forward()).toBeUndefined()
    await wrapper.setProps({ rtlSources: { paths: [core.path], defines: [] } })
    expect(forward()).toBeDefined()
    wrapper.unmount()
  })

  it('keeps navigation available in read-only RTL and disabled for truncated tails', async () => {
    const rtlSources = { paths: [core.path, other.path], defines: [] }
    const wrapper = mount(FrontendSourceEditor, {
      props: { source: core, rtlSources, readOnly: true },
    })
    await vi.dynamicImportSettled()
    await flushPromises()
    const [, , bridge] = vi.mocked(attachRtlMonaco).mock.calls.at(-1)!
    expect(bridge.path()).toBe(core.path)
    readText.mockResolvedValueOnce({ content: 'endmodule', truncated: true })
    await wrapper.setProps({ source: other })
    await flushPromises()
    expect(bridge.path()).toBeUndefined()
    wrapper.unmount()
  })

  it('explains denied external reads and re-enables the editor after a successful reload', async () => {
    const message =
      'Refusing to grant access outside current project root: /outside/core.sv'
    readText.mockRejectedValueOnce(new Error(message))
    const wrapper = mount(FrontendSourceEditor, { props: { source: core } })
    await vi.dynamicImportSettled()
    await flushPromises()
    expect(wrapper.get('.source-state').text()).toBe('Not loaded')
    expect(wrapper.get('.source-error summary').text()).toContain('Allow Access')
    expect(wrapper.get('.source-error').text()).toContain(message)
    expect(wrapper.get('button[title="Save"]').attributes('disabled')).toBeDefined()
    await wrapper.get('button[title="Reload"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.source-error').exists()).toBe(false)
    expect(wrapper.get('.source-state').text()).toBe('Saved')
    wrapper.unmount()
  })

  it('restores per-file drafts and clears a draft after reloading or saving', async () => {
    const wrapper = mount(FrontendSourceEditor, { props: { source: core } })
    await vi.dynamicImportSettled()
    await flushPromises()
    editSource(coreDraft)
    await wrapper.setProps({ source: other })
    await flushPromises()
    expect(editorContent()).toBe('module other; endmodule')
    expect(wrapper.get('.source-state').text()).toBe('Saved')
    editSource('module edited_other; endmodule')
    await wrapper.setProps({ source: null })
    await wrapper.setProps({ source: core })
    await flushPromises()
    expect(editorContent()).toBe(coreDraft)
    expect(wrapper.get('.source-state').text()).toBe('Unsaved')
    expect(wrapper.get('button[title="Save"]').attributes('disabled')).toBeUndefined()
    await wrapper.get('button[title="Save"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith(core.path, coreDraft, {
      projectPath: '/work/demo',
    })

    await wrapper.setProps({ source: other })
    await flushPromises()
    expect(editorContent()).toBe('module edited_other; endmodule')
    expect(wrapper.get('.source-state').text()).toBe('Unsaved')
    confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    confirm.mockClear()
    try {
      await wrapper.get('button[title="Reload"]').trigger('click')
      expect(editorContent()).toBe('module edited_other; endmodule')
      expect(wrapper.get('.source-state').text()).toBe('Unsaved')
      await wrapper.get('button[title="Reload"]').trigger('click')
      expect(confirm).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
    }
    await flushPromises()
    expect(editorContent()).toBe('module other; endmodule')
    expect(wrapper.get('.source-state').text()).toBe('Saved')

    await wrapper.setProps({ source: core })
    await flushPromises()
    expect(editorContent()).toBe(coreDraft)
    expect(wrapper.get('.source-state').text()).toBe('Saved')
    await wrapper.setProps({ source: other })
    await flushPromises()
    expect(editorContent()).toBe('module other; endmodule')
    expect(wrapper.get('.source-state').text()).toBe('Saved')
    wrapper.unmount()
  })

  it('displays draft indicators and confirms closing a dirty tab', async () => {
    const wrapper = mount(FrontendSourceEditor, { props: { source: core } })
    try {
      await vi.dynamicImportSettled()
      await flushPromises()
      editSource(coreDraft)
      await wrapper.setProps({ source: other })
      await flushPromises()
      expect(wrapper.get('.source-tab-dirty').text()).toBe('●')
      await wrapper.get('.source-tab button[title="core.sv"]').trigger('click')
      await flushPromises()
      expect(editorContent()).toBe(coreDraft)
      confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
      confirm.mockClear()
      const close = wrapper.get('button[aria-label="Close core.sv"]')
      await close.trigger('click')
      expect(wrapper.findAll('.source-tab')).toHaveLength(2)
      await close.trigger('click')
      await flushPromises()
      expect(wrapper.findAll('.source-tab')).toHaveLength(1)
      expect(editorContent()).toBe('module other; endmodule')
      expect(confirm).toHaveBeenCalledTimes(2)
    } finally {
      wrapper.unmount()
      vi.unstubAllGlobals()
    }
  })

  it('restores open tabs and both dirty files across a route remount and clears them for a different workspace', async () => {
    const first = mount(FrontendSourceEditor, { props: { source: core } })
    await vi.dynamicImportSettled()
    await flushPromises()
    editSource(coreDraft)
    await first.setProps({ source: other })
    await flushPromises()
    editSource('module edited_other; endmodule')
    first.unmount()

    const remount = mount(FrontendSourceEditor, { props: { source: null } })
    await flushPromises()
    expect(remount.findAll('.source-tab')).toHaveLength(2)
    expect(editorContent()).toBe('module edited_other; endmodule')
    await remount.get('.source-tab button[title="core.sv"]').trigger('click')
    await flushPromises()
    expect(editorContent()).toBe(coreDraft)
    remount.unmount()

    workspaceContext.path = '/work/other'
    const otherWorkspace = mount(FrontendSourceEditor, { props: { source: null } })
    expect(otherWorkspace.findAll('.source-tab')).toHaveLength(0)
    await otherWorkspace.setProps({ source: core })
    await flushPromises()
    expect(editorContent()).toBe('module core; endmodule')
    expect(otherWorkspace.get('.source-state').text()).toBe('Saved')
    otherWorkspace.unmount()
  })

  it('clears the saved draft when the write finishes after a source switch', async () => {
    const wrapper = mount(FrontendSourceEditor, { props: { source: core } })
    await vi.dynamicImportSettled()
    await flushPromises()
    let finishWrite!: () => void
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishWrite = resolve
        }),
    )
    editSource(coreDraft)
    await wrapper.vm.$nextTick()
    await wrapper.get('button[title="Save"]').trigger('click')
    await wrapper.setProps({ source: other })
    await flushPromises()
    readText.mockResolvedValueOnce({ content: coreDraft, truncated: false })
    finishWrite()
    await flushPromises()
    await wrapper.setProps({ source: core })
    await flushPromises()
    expect(editorContent()).toBe(coreDraft)
    expect(wrapper.get('.source-state').text()).toBe('Saved')
    wrapper.unmount()
  })

  it('updates the remounted editor baseline when an in-flight save resolves', async () => {
    const originalContent = 'module core; endmodule'
    const first = mount(FrontendSourceEditor, { props: { source: core } })
    await vi.dynamicImportSettled()
    await flushPromises()
    let finishWrite!: () => void
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishWrite = resolve
        }),
    )
    editSource(coreDraft)
    await first.vm.$nextTick()
    await first.get('button[title="Save"]').trigger('click')
    first.unmount()

    const remount = mount(FrontendSourceEditor, { props: { source: core } })
    await flushPromises()
    expect(editorContent()).toBe(coreDraft)
    expect(remount.get('.source-state').text()).toBe('Saving')
    finishWrite()
    await flushPromises()
    expect(remount.get('.source-state').text()).toBe('Saved')

    editSource(originalContent)
    await remount.vm.$nextTick()
    expect(remount.get('.source-state').text()).toBe('Unsaved')
    expect(remount.get('button[title="Save"]').attributes('disabled')).toBeUndefined()

    editSource(coreDraft)
    await remount.vm.$nextTick()
    expect(remount.get('.source-state').text()).toBe('Saved')
    remount.unmount()
  })
})

describe('Lint resource confirmation', () => {
  beforeEach(() => {
    useResourceStalenessGuard().dismiss()
    runStepApi.mockReset().mockResolvedValue({ data: { state: StateEnum.Success } })
    getInfoApi.mockReset().mockResolvedValue({
      response: 'success',
      data: { info: { logs: [{ label: 'Lint log', path: '/work/demo/lint.log' }] } },
    })
    readText.mockReset().mockImplementation(async (path: string) => ({
      content: path.endsWith('.log')
        ? '%Warning-WIDTH: core.sv:1:1: previous diagnostic'
        : 'module core; endmodule',
      truncated: false,
    }))
  })

  it.each([false, true])(
    'restores the previous lint result on refusal and cancellation (previous result: %s)',
    async (previousResult) => {
      const wrapper = mount(FrontendSourceEditor, {
        props: { source: { label: 'core.sv', path: 'core.sv' } },
      })
      await vi.dynamicImportSettled()
      await flushPromises()
      const lintButton = wrapper.get('button.text-action')
      await vi.waitFor(() => expect(lintButton.attributes('disabled')).toBeUndefined())
      if (previousResult) {
        await lintButton.trigger('click')
        await flushPromises()
        expect(wrapper.text()).toContain('Lint passed')
        expect(wrapper.text()).toContain('previous diagnostic')
      }
      const beforeConfirmation = wrapper.get('.lint-panel').text()
      runStepApi.mockRejectedValueOnce(
        Object.assign(new Error('stale'), { code: 'RESOURCE_UPDATE_AVAILABLE' }),
      )
      await lintButton.trigger('click')
      await flushPromises()

      expect(useResourceStalenessGuard().pendingRequest.value).not.toBeNull()
      expect(wrapper.get('.lint-panel').text()).toBe(beforeConfirmation)
      useResourceStalenessGuard().dismiss()
      await flushPromises()
      expect(wrapper.text()).not.toContain('Lint running')
      expect(wrapper.get('.lint-panel').text()).toBe(beforeConfirmation)
      wrapper.unmount()
    },
  )
})

describe('frontendSourceLanguageForPath', () => {
  it.each([
    ['rtl/core.v', 'verilog'],
    ['rtl/defs.VH', 'verilog'],
    ['rtl/core.sv', 'systemverilog'],
    ['rtl/defs.SVH', 'systemverilog'],
    ['src/main.c', 'c'],
    ['include/model.h', 'c'],
    ['src/model.CPP', 'cpp'],
    ['include/model.hpp', 'cpp'],
    ['scripts/check.py', 'python'],
    ['scripts/run.sh', 'shell'],
    ['scripts/setup.tcl', 'tcl'],
    ['firmware/start.S', 'ecos-disassembly'],
    ['firmware/trap.asm', 'ecos-disassembly'],
  ])('maps %s to %s', (path, language) => {
    expect(frontendSourceLanguageForPath(path)).toBe(language)
  })

  it('uses plaintext for file lists and unknown paths', () => {
    expect(frontendSourceLanguageForPath('rtl/files.f')).toBe('plaintext')
    expect(frontendSourceLanguageForPath('README')).toBe('plaintext')
  })

  it('ignores URL query and fragment suffixes', () => {
    expect(frontendSourceLanguageForPath('rtl/core.sv?revision=2#L10')).toBe(
      'systemverilog',
    )
  })
})
