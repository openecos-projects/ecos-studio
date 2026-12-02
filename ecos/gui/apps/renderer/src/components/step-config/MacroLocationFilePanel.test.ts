// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { computed, nextTick, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'

const testState = vi.hoisted(() => ({
  pickFiles: vi.fn(),
  open: vi.fn(),
  running: false,
  importMacroLocationFile: vi.fn(),
  readOptionalProjectTextFile: vi.fn(),
}))

vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    chipViewer: { open: testState.open },
    dialog: { pickFiles: testState.pickFiles },
    workspace: { importMacroLocationFile: testState.importMacroLocationFile },
  }),
}))

vi.mock('@/composables/useFlowRunner', () => ({
  isFlowExecutionActiveForWorkspace: () => testState.running,
}))

vi.mock('@/utils/projectFiles', () => ({
  readOptionalProjectTextFile: testState.readOptionalProjectTextFile,
}))

vi.mock('@/composables/useWorkspaceLifecycle', () => ({
  useWorkspaceLifecycle: () => ({
    currentSessionId: computed(() => 'session-1'),
    session: ref({
      sessionId: 'session-1',
      workspaceId: 'workspace-1',
      projectRoot: '/work/gcd/ws_0001',
      state: 'active',
      resourceVersions: { 'step-config': 0 },
    }),
    resourceVersions: ref({ 'step-config': 0 }),
    isCurrentSession: () => true,
    runForSession: async (_sessionId: string, operation: () => unknown) =>
      await operation(),
  }),
}))

import MacroLocationFilePanel from './MacroLocationFilePanel.vue'

describe('MacroLocationFilePanel', () => {
  it('reads the fixed target and refreshes after replacing it', async () => {
    testState.readOptionalProjectTextFile
      .mockReset()
      .mockResolvedValueOnce('placeInstance OLD 1 2 R0\n')
      .mockResolvedValueOnce('placeInstance NEW 3 4 R90\n')
    testState.pickFiles.mockReset().mockResolvedValue(['/tmp/custom.tcl'])
    testState.importMacroLocationFile.mockReset().mockResolvedValue(undefined)

    const wrapper = mount(MacroLocationFilePanel, {
      global: {
        stubs: {
          Textarea: {
            props: ['modelValue'],
            template: '<textarea :value="modelValue" />',
          },
        },
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('config/macro_location.tcl')
    expect(wrapper.find('textarea').element.value).toBe('placeInstance OLD 1 2 R0\n')

    await wrapper.get('.macro-location-update').trigger('click')
    await flushPromises()
    await nextTick()

    expect(testState.importMacroLocationFile).toHaveBeenCalledWith('/tmp/custom.tcl')
    expect(wrapper.find('textarea').element.value).toBe('placeInstance NEW 3 4 R90\n')
  })
  it('opens preFloorplan in edit mode, handles errors, and blocks active flows', async () => {
    testState.readOptionalProjectTextFile.mockResolvedValue(null)
    testState.open.mockReset().mockRejectedValueOnce(new Error('viewer unavailable'))
    const wrapper = mount(MacroLocationFilePanel)
    await flushPromises()
    const action = wrapper
      .findAll('button')
      .find((button) => button.text() === 'Open in Chip Viewer')!
    await action.trigger('click')
    await flushPromises()
    expect(testState.open).toHaveBeenCalledWith(
      expect.objectContaining({
        projectPath: '/work/gcd/ws_0001',
        step: 'preFloorplan',
        mode: 'edit',
      }),
    )
    expect(wrapper.get('[role="alert"]').text()).toContain('viewer unavailable')
    await wrapper.setProps({ disabled: true })
    expect(action.attributes('disabled')).toBeDefined()
    testState.running = true
    await wrapper.setProps({ disabled: false })
    expect(action.attributes('disabled')).toBeDefined()
    await action.trigger('click')
    expect(testState.open).toHaveBeenCalledTimes(1)
    testState.running = false
  })
  it('surfaces a degraded macro staging warning returned by Chip Viewer', async () => {
    testState.readOptionalProjectTextFile.mockResolvedValue(null)
    testState.open.mockResolvedValueOnce({
      macroStaging: {
        enabled: false,
        warning: 'Macro staging unavailable. Move-only mode is active.',
      },
    })
    const wrapper = mount(MacroLocationFilePanel)
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Open in Chip Viewer')!
      .trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="status"]').text()).toContain('Move-only mode is active')
    wrapper.unmount()
  })
})
