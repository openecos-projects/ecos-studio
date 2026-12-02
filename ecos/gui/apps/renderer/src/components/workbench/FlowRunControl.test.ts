// @vitest-environment happy-dom

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { StateEnum } from '@/api/type'
import type { ChipViewerStateEvent } from '@ecos-studio/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const episodeForParent = vi.hoisted(() => vi.fn())
const dynamicFlowStages = vi.hoisted(() => ({ value: [] as Array<{ state: string }> }))
const runStep = vi.hoisted(() => vi.fn())
const {
  viewerStatus,
  onStateChanged,
  notifySnapshotUpdating,
  reloadSnapshot,
  showToast,
} = vi.hoisted(() => ({
  viewerStatus: vi.fn(),
  onStateChanged: vi.fn(),
  notifySnapshotUpdating: vi.fn(),
  reloadSnapshot: vi.fn(),
  showToast: vi.fn(),
}))

vi.mock('@/platform/desktop', () => ({
  getOptionalDesktopApi: () => ({
    chipViewer: {
      isOpen: viewerStatus,
      onStateChanged,
      notifySnapshotUpdating,
      reloadSnapshot,
    },
  }),
}))

vi.mock('@/stores/optimizationEpisodeStore', () => ({
  useOptimizationEpisodeStore: () => ({ episodeForParent }),
}))

vi.mock('@/composables/useCurrentStage', () => ({
  useCurrentStage: () => ({ currentStage: ref('home') }),
}))

vi.mock('@/composables/useFlowRunner', () => ({
  useFlowRunner: () => ({ isRunning: ref(false), runAllFlow: vi.fn(), runFlow: runStep }),
}))

vi.mock('@/composables/useBackendFlowStages', () => ({
  useBackendFlowStages: () => ({
    dynamicFlowStages,
    refreshFlowStages: vi.fn(),
    setFirstRunStepOngoing: () => setOptimisticStage(),
    setRunStepOngoingByPath: () => setOptimisticStage(),
  }),
}))

function setOptimisticStage() {
  dynamicFlowStages.value = [{ state: 'Ongoing' }]
  return () => {
    dynamicFlowStages.value = []
  }
}

vi.mock('@/composables/useSubflow', () => ({
  useSubflow: () => ({ overallStatus: ref('pending') }),
}))

vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    backendRuntimeEvents: ref([]),
    currentProject: ref({ path: '/work/demo' }),
    ensureApiReady: vi.fn().mockResolvedValue(true),
    showToast,
    workspaceSession: ref({ workspaceId: 'workspace-parent' }),
  }),
}))

import FlowRunControl from './FlowRunControl.vue'

const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'FlowRunControl.vue'),
  'utf8',
)

const viewerState: ChipViewerStateEvent = {
  open: true,
  workspacePath: '/work/demo',
  step: 'RCX',
  mode: 'view',
  theme: 'dark',
  editOpen: false,
  dirty: false,
  saving: false,
  busy: false,
  snapshotUpdating: false,
  compareActive: false,
  snapshotEpoch: 1,
}

describe('FlowRunControl', () => {
  beforeEach(() => {
    dynamicFlowStages.value = []
    episodeForParent.mockReset()
    onStateChanged.mockReset()
    showToast.mockReset()
    notifySnapshotUpdating.mockReset()
    reloadSnapshot.mockReset()
    viewerStatus.mockReset().mockResolvedValue({ open: false, saving: false })
    runStep.mockReset().mockResolvedValue(null)
  })

  it('starts the flow without owning Agent artifact capture', () => {
    expect(source).not.toContain('startFlowRunArtifactCapture')
    expect(source).not.toContain('useFlowRunArtifacts')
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
    expect(viewerStatus).toHaveBeenCalledExactlyOnceWith({
      projectPath: '/work/demo',
      step: 'Home',
      includeWorkspaceState: true,
    })
    expect(runStep).toHaveBeenCalledWith({
      step: 'RCX',
      rerun: true,
      resetDependents: true,
    })
    wrapper.unmount()
  })

  it('uses push events for saving state without polling', async () => {
    const setInterval = vi.spyOn(globalThis, 'setInterval')
    const wrapper = mount(FlowRunControl, { global: { stubs: { Dialog: true } } })
    try {
      await flushPromises()
      const publish = onStateChanged.mock.calls[0][0]
      const button = wrapper.get('button.flow-run-start-button')
      publish({ ...viewerState, mode: 'edit', editOpen: true, saving: true })
      await nextTick()
      expect(button.attributes('disabled')).toBeDefined()
      expect(button.attributes('title')).toBe('Chip Viewer is saving layout edits')
      publish({ ...viewerState, open: false })
      await nextTick()
      expect(button.attributes('disabled')).toBeUndefined()
      expect(viewerStatus).toHaveBeenCalledTimes(1)
      expect(setInterval).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
      setInterval.mockRestore()
    }
  })

  it.each([null, { step: 'RCX', state: StateEnum.Invalid }])(
    'leaves Run enabled without publishing a stage for rejected start %j',
    async (result) => {
      let finishStart!: (response: typeof result) => void
      runStep.mockReturnValueOnce(
        new Promise((resolve) => {
          finishStart = resolve
        }),
      )
      const wrapper = mount(FlowRunControl, {
        props: { step: 'RCX' },
        global: { stubs: { Dialog: true } },
      })
      const button = wrapper.get('button.flow-run-start-button')
      await button.trigger('click')
      await flushPromises()
      expect(dynamicFlowStages.value).toEqual([])
      expect(button.attributes('aria-busy')).toBe('true')
      finishStart(result)
      await flushPromises()
      expect(dynamicFlowStages.value).toEqual([])
      expect(button.attributes('disabled')).toBeUndefined()
      expect(button.attributes('aria-busy')).toBe('false')
      expect(notifySnapshotUpdating).not.toHaveBeenCalled()
      expect(reloadSnapshot).not.toHaveBeenCalled()
      wrapper.unmount()
    },
  )

  it('publishes the optimistic card once a stage start returns Ongoing', async () => {
    runStep.mockResolvedValueOnce({ step: 'RCX', state: StateEnum.Ongoing })
    const wrapper = mount(FlowRunControl, {
      props: { step: 'RCX' },
      global: { stubs: { Dialog: true } },
    })
    await wrapper.get('button.flow-run-start-button').trigger('click')
    await flushPromises()
    expect(dynamicFlowStages.value).toEqual([{ state: 'Ongoing' }])
    wrapper.unmount()
  })

  it('allows Run immediately after a dirty editor exits and its save ends', async () => {
    const wrapper = mount(FlowRunControl, {
      props: { step: 'RCX' },
      global: { stubs: { Dialog: true } },
    })
    const publish = onStateChanged.mock.calls[0][0]
    const button = wrapper.get('button.flow-run-start-button')
    publish({ ...viewerState, mode: 'edit', editOpen: true, dirty: true })
    await button.trigger('click')
    await flushPromises()
    expect(runStep).not.toHaveBeenCalled()
    const closed = { ...viewerState, mode: 'edit', open: false, dirty: false }
    publish({ ...closed, saving: true })
    await nextTick()
    expect(button.attributes('disabled')).toBeDefined()
    publish(closed)
    await nextTick()
    expect(button.attributes('disabled')).toBeUndefined()
    await button.trigger('click')
    await flushPromises()
    expect(runStep).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it.each([
    { mode: 'edit', editOpen: true },
    { mode: 'edit', open: false, editOpen: true },
    { dirty: true },
    { saving: true },
  ])('protects layout edits after a viewer state change %j', async (protection) => {
    const wrapper = mount(FlowRunControl, {
      props: { step: 'RCX', status: 'succeeded' },
      global: {
        stubs: {
          Dialog: { props: ['visible'], template: '<div v-if="visible"><slot /></div>' },
        },
      },
    })
    await wrapper.get('button.flow-run-start-button').trigger('click')
    onStateChanged.mock.calls[0][0]({ ...viewerState, ...protection })
    await wrapper
      .findAll('button')
      .find((button) => button.text() === 'Run again')!
      .trigger('click')
    await flushPromises()
    expect(runStep).not.toHaveBeenCalled()
    expect(notifySnapshotUpdating).not.toHaveBeenCalled()
    if (!('saving' in protection)) {
      expect(showToast).toHaveBeenCalledWith(
        expect.objectContaining({ summary: 'Close Chip Viewer First' }),
      )
    }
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
})
