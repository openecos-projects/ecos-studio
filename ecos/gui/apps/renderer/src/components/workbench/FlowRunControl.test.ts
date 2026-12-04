// @vitest-environment happy-dom

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const episodeForParent = vi.hoisted(() => vi.fn())
const dynamicFlowStages = vi.hoisted(() => ({ value: [] as Array<{ state: string }> }))
const activeRun = vi.hoisted(() => ({ value: null as any }))
const activeOperation = vi.hoisted(() => ({ value: undefined as any }))
const cancelOperation = vi.hoisted(() => vi.fn())
const runStep = vi.hoisted(() => vi.fn())
const viewerStatus = vi.hoisted(() => vi.fn())
const viewerStateSubscription = vi.hoisted(() => ({
  listener: undefined as
    | ((event: {
        projectPath: string
        step?: string
        open: boolean
        saving: boolean
      }) => void)
    | undefined,
  unsubscribe: vi.fn(),
}))

vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    chipViewer: {
      isOpen: viewerStatus,
      onStateChanged: (listener: typeof viewerStateSubscription.listener) => {
        viewerStateSubscription.listener = listener
        return viewerStateSubscription.unsubscribe
      },
    },
  }),
}))

vi.mock('@/stores/optimizationEpisodeStore', () => ({
  useOptimizationEpisodeStore: () => ({ episodeForParent }),
}))

vi.mock('@/stores/backgroundOperationStore', () => ({
  useBackgroundOperationStore: () => ({ cancelOperation }),
}))

vi.mock('@/composables/useCurrentStage', () => ({
  useCurrentStage: () => ({ currentStage: ref('home') }),
}))

vi.mock('@/composables/useFlowRunner', () => ({
  useFlowRunner: () => ({ isRunning: ref(false), runAllFlow: vi.fn(), runFlow: runStep }),
}))

vi.mock('@/composables/useBackendFlowStages', () => ({
  useBackendFlowStages: () => ({
    activeRun,
    activeOperation,
    dynamicFlowStages,
    refreshFlowStages: vi.fn(),
    setFirstRunStepOngoing: vi.fn(),
    setRunStepOngoingByPath: vi.fn(),
  }),
}))

vi.mock('@/composables/useSubflow', () => ({
  useSubflow: () => ({ overallStatus: ref('pending') }),
}))

vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    currentProject: ref({ path: '/work/demo' }),
    ensureApiReady: vi.fn().mockResolvedValue(true),
    showToast: vi.fn(),
    workspaceSession: ref({ workspaceId: 'workspace-parent' }),
  }),
}))

import FlowRunControl from './FlowRunControl.vue'

const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'FlowRunControl.vue'),
  'utf8',
)

describe('FlowRunControl Agent capture', () => {
  beforeEach(() => {
    dynamicFlowStages.value = []
    activeRun.value = null
    activeOperation.value = undefined
    episodeForParent.mockReset()
    cancelOperation.mockReset().mockResolvedValue(undefined)
    viewerStatus.mockReset().mockResolvedValue({ open: false, saving: false })
    runStep.mockReset().mockResolvedValue(null)
    viewerStateSubscription.listener = undefined
    viewerStateSubscription.unsubscribe.mockReset()
  })

  it('starts the flow without owning Agent artifact capture', () => {
    expect(source).not.toContain('startFlowRunArtifactCapture')
    expect(source).not.toContain('useFlowRunArtifacts')
    expect(source).not.toContain('setInterval')
  })

  it('syncs initial state and follows matching state events until unmount', async () => {
    const wrapper = mount(FlowRunControl, {
      global: { stubs: { Dialog: true } },
    })
    await flushPromises()

    expect(viewerStatus).toHaveBeenCalledWith({
      projectPath: '/work/demo',
      step: 'home',
    })
    expect(viewerStateSubscription.listener).toBeTypeOf('function')

    viewerStateSubscription.listener?.({
      projectPath: '/work/./demo',
      step: 'home',
      open: true,
      saving: true,
    })
    await flushPromises()
    expect(wrapper.get('button.flow-run-start-button').attributes('title')).toBe(
      'Chip Viewer is saving layout edits',
    )

    viewerStateSubscription.listener?.({
      projectPath: '/work/other',
      open: false,
      saving: false,
    })
    await flushPromises()
    expect(wrapper.get('button.flow-run-start-button').attributes('title')).toBe(
      'Chip Viewer is saving layout edits',
    )

    viewerStatus.mockResolvedValueOnce({ open: false, saving: true })
    await wrapper.setProps({ step: 'Route' })
    await flushPromises()
    expect(viewerStatus).toHaveBeenLastCalledWith({
      projectPath: '/work/demo',
      step: 'Route',
    })

    viewerStateSubscription.listener?.({
      projectPath: '/work/demo',
      step: 'Place',
      open: false,
      saving: false,
    })
    await flushPromises()
    expect(wrapper.get('button.flow-run-start-button').attributes('title')).toBe(
      'Chip Viewer is saving layout edits',
    )

    viewerStateSubscription.listener?.({
      projectPath: '/work/demo',
      step: 'Route',
      open: false,
      saving: false,
    })
    await flushPromises()
    expect(wrapper.get('button.flow-run-start-button').attributes('title')).toBe(
      'Run current step',
    )

    wrapper.unmount()
    expect(viewerStateSubscription.unsubscribe).toHaveBeenCalledOnce()
  })

  it('uses the dashboard target for rerun confirmation, viewer checks, and execution', async () => {
    const wrapper = mount(FlowRunControl, {
      props: { step: 'RCX', status: 'succeeded' },
      global: {
        stubs: {
          Dialog: { props: ['visible'], template: '<div v-if="visible"><slot /></div>' },
        },
      },
    })
    await flushPromises()
    await wrapper.get('button.flow-run-start-button').trigger('click')
    expect(runStep).not.toHaveBeenCalled()
    const confirm = wrapper
      .findAll('button')
      .find((button) => button.text() === 'Run again')!
    await confirm.trigger('click')
    await flushPromises()
    expect(viewerStatus).toHaveBeenCalledWith({ projectPath: '/work/demo', step: 'RCX' })
    expect(runStep).toHaveBeenCalledWith({
      step: 'RCX',
      rerun: true,
      resetDependents: true,
    })
    wrapper.unmount()
  })

  it('guards the Parent run control without presenting it as running', () => {
    episodeForParent.mockReturnValue({ episodeId: 'episode-1', state: 'running' })

    const wrapper = mount(FlowRunControl, {
      global: { stubs: { Dialog: true } },
    })
    const button = wrapper.get('button.flow-run-start-button')

    expect(episodeForParent).toHaveBeenCalledWith('workspace-parent', '/work/demo')
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.attributes('aria-busy')).toBe('false')
    expect(button.attributes('title')).toBe('Optimization is running in the background.')
    expect(button.get('i').classes()).toContain('ri-play-fill')
    expect(button.get('i').classes()).not.toContain('ri-loader-4-line')
  })

  it('presents an externally started flow as running', () => {
    dynamicFlowStages.value = [{ state: 'Ongoing' }]

    const wrapper = mount(FlowRunControl, {
      global: { stubs: { Dialog: true } },
    })
    const button = wrapper.get('button.flow-run-start-button')

    expect(button.attributes('disabled')).toBeDefined()
    expect(button.attributes('aria-busy')).toBe('true')
    expect(button.get('i').classes()).toContain('ri-loader-4-line')
    expect(button.get('i').classes()).not.toContain('ri-play-fill')
  })

  it('shows an inline Cancel button and cancels the active workspace operation', async () => {
    activeRun.value = {
      operationId: 'operation-1',
      state: 'running',
      cancellable: true,
    }
    activeOperation.value = {
      operationId: 'operation-1',
      workspaceHandle: 'workspace-handle',
      cancelRequested: false,
    }
    const wrapper = mount(FlowRunControl, {
      global: { stubs: { Dialog: true } },
    })

    const cancel = wrapper.get('button.flow-run-cancel-button')
    expect(cancel.text()).toBe('Cancel')
    expect(cancel.attributes('aria-label')).toBe('Cancel running flow')
    expect(
      wrapper.get('button.flow-run-start-button').attributes('disabled'),
    ).toBeDefined()

    await cancel.trigger('click')

    expect(cancelOperation).toHaveBeenCalledWith(activeOperation.value)
    wrapper.unmount()
  })

  it('shows a disabled cancelling state after cancellation is requested', () => {
    activeRun.value = {
      operationId: 'operation-1',
      state: 'cancelling',
      cancellable: false,
    }
    activeOperation.value = {
      operationId: 'operation-1',
      workspaceHandle: 'workspace-handle',
      cancelRequested: true,
    }
    const wrapper = mount(FlowRunControl, {
      global: { stubs: { Dialog: true } },
    })

    const cancel = wrapper.get('button.flow-run-cancel-button')
    expect(cancel.text()).toBe('Cancelling…')
    expect(cancel.attributes('disabled')).toBeDefined()
    expect(cancel.attributes('aria-label')).toBe('Cancelling flow')
    expect(cancelOperation).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
