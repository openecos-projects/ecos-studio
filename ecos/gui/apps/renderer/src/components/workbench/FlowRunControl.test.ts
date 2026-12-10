// @vitest-environment happy-dom

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import { StateEnum } from '@/api/type'
import type { ChipViewerStateEvent, EccBackgroundOperation } from '@ecos-studio/shared'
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

const cancelOperation = vi.hoisted(() => vi.fn())
const currentProject = ref({ path: '/work/demo' })
const workspaceSession = ref({
  workspaceId: 'workspace-parent',
  sessionId: 'demo-session',
})
const running = ref(false)
const operations = ref<Partial<EccBackgroundOperation>[]>([])
vi.mock('@/stores/backgroundOperationStore', () => ({
  useBackgroundOperationStore: () => ({
    get operations() {
      return operations.value
    },
    cancelOperation,
  }),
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
  useFlowRunner: () => ({ isRunning: running, runAllFlow: vi.fn(), runFlow: runStep }),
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
    currentProject,
    ensureApiReady: vi.fn().mockResolvedValue(true),
    showToast,
    workspaceSession,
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
    operations.value = []
    running.value = false
    currentProject.value = { path: '/work/demo' }
    workspaceSession.value = {
      workspaceId: 'workspace-parent',
      sessionId: 'demo-session',
    }
    cancelOperation.mockReset()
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

  it('stops only an active, cancelable operation in the selected workspace', async () => {
    const operation = {
      workspaceDirectory: '/work/demo/',
      operationId: 'current',
      workspaceHandle: 'workspace-parent',
      state: 'running',
    } as const
    operations.value = [
      { ...operation, workspaceDirectory: '/work/other', workspaceHandle: 'other' },
      { ...operation, interruptibility: 'forbidden' },
      { ...operation, state: 'succeeded' },
    ]
    const wrapper = mount(FlowRunControl, { global: { stubs: { Dialog: true } } })
    expect(wrapper.find('.flow-run-stop-button').exists()).toBe(false)
    operations.value.push(operation)
    await nextTick()
    let finish!: () => void
    cancelOperation.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const stop = wrapper.get('[aria-label="Stop flow run"]')
    await stop.trigger('click')
    expect(cancelOperation).toHaveBeenCalledExactlyOnceWith(operation)
    expect(stop.attributes('disabled')).toBeDefined()
    finish()
    operations.value[3] = { ...operation, cancelRequested: true }
    await flushPromises()
    expect(stop.attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('keeps Run uniquely selectable, requires a cancelable handle, and supports directory fallback before session hydration', async () => {
    running.value = true
    currentProject.value = { path: '/proj-a/ws_0001' }
    workspaceSession.value.workspaceId = 'handle-a'
    const sameDirectoryWrongHandle = {
      operationId: 'op-old',
      workspaceDirectory: '/proj-a/ws_0001',
      workspaceHandle: 'handle-old',
      state: 'running',
    } as const
    const otherProject = {
      operationId: 'op-other',
      workspaceDirectory: '/proj-b/ws_0001',
      workspaceHandle: 'handle-b',
      state: 'running',
    } as const
    const handleless = {
      operationId: 'op-handleless',
      workspaceDirectory: '/proj-a/ws_0001/.',
      workspaceHandle: '',
      state: 'queued',
    } as const
    operations.value = [sameDirectoryWrongHandle, otherProject, handleless]
    const wrapper = mount(FlowRunControl, { global: { stubs: { Dialog: true } } })
    expect(wrapper.find('.flow-run-stop-button').exists()).toBe(false)

    const exact = {
      operationId: 'op-exact',
      workspaceDirectory: '/proj-a/ws_0001',
      workspaceHandle: 'handle-a',
      state: 'running',
    } as const
    operations.value.push(exact)
    await nextTick()
    expect(wrapper.findAll('.flow-run-icon-button')).toHaveLength(1)
    const run = wrapper.get('.flow-run-icon-button')
    expect(run.classes()).toContain('flow-run-start-button')
    expect(run.attributes('aria-busy')).toBe('true')
    expect(run.attributes('disabled')).toBeDefined()
    const stop = wrapper.get('.flow-run-stop-button')
    expect(stop.attributes('disabled')).toBeUndefined()
    await stop.trigger('click')
    expect(cancelOperation).toHaveBeenLastCalledWith(exact)

    // A blank operationId must never render Stop on either exact-handle or directory match.
    const blankOperationId = {
      operationId: '   ',
      workspaceDirectory: '/proj-a/ws_0001',
      workspaceHandle: 'handle-dir',
      state: 'running',
    } as const
    workspaceSession.value.workspaceId = 'handle-dir'
    operations.value = [blankOperationId]
    await flushPromises()
    expect(wrapper.find('.flow-run-stop-button').exists()).toBe(false)

    // Without a hydrated session handle, directory fallback still requires non-empty
    // workspaceHandle and operationId and must ignore another project sharing ws_0001.
    workspaceSession.value.workspaceId = ''
    operations.value = [otherProject, handleless, blankOperationId]
    await flushPromises()
    expect(wrapper.find('.flow-run-stop-button').exists()).toBe(false)

    const directoryMatch = {
      operationId: 'op-dir',
      workspaceDirectory: '/proj-a/ws_0001/.',
      workspaceHandle: 'handle-dir',
      state: 'queued',
    } as const
    operations.value.push(directoryMatch)
    await nextTick()
    await wrapper.get('.flow-run-stop-button').trigger('click')
    expect(cancelOperation).toHaveBeenLastCalledWith(directoryMatch)
    expect(directoryMatch.workspaceHandle).toBeTruthy()
    expect(directoryMatch.operationId).toBeTruthy()
    wrapper.unmount()
  })

  it('localizes full-flow rerun confirmation labels in Chinese', async () => {
    const { useI18n } = await import('@/i18n')
    const { setLocale } = useI18n()
    dynamicFlowStages.value = [{ state: 'Success' }]
    const wrapper = mount(FlowRunControl, {
      global: {
        stubs: {
          Dialog: {
            props: ['visible', 'header'],
            template:
              '<div v-if="visible" class="rerun-dialog"><h3>{{ header }}</h3><slot /></div>',
          },
        },
      },
    })
    try {
      setLocale('zh-CN')
      await wrapper.get('.flow-run-start-button').trigger('click')
      const text = wrapper.get('.rerun-dialog').text()
      expect(text).toContain('重新运行 完整流程？')
      expect(text).toContain('完整流程 已完成')
      expect(text).not.toContain('the full flow')
    } finally {
      setLocale('en')
      wrapper.unmount()
    }
  })

  it.each(['workspace', 'session', 'step'] as const)(
    'dismisses rerun confirmation after a %s change',
    async (change) => {
      const wrapper = mount(FlowRunControl, {
        props: { step: 'RCX', status: 'succeeded' },
        global: {
          stubs: {
            Dialog: {
              props: ['visible'],
              template:
                '<div :data-visible="visible" class="rerun-dialog"><slot /></div>',
            },
          },
        },
      })
      await wrapper.get('.flow-run-start-button').trigger('click')
      const dialog = wrapper.get('.rerun-dialog')
      const confirm = dialog.get('.is-primary')
      expect(dialog.attributes('data-visible')).toBe('true')
      switch (change) {
        case 'workspace':
          currentProject.value = { path: '/proj-b/ws_0001' }
          break
        case 'session':
          workspaceSession.value.sessionId = 'new-session'
          break
        case 'step':
          await wrapper.setProps({ step: 'sta' })
          break
      }
      await nextTick()
      expect(dialog.attributes('data-visible')).toBe('false')
      await confirm.trigger('click')
      await flushPromises()
      expect(runStep).not.toHaveBeenCalled()
      wrapper.unmount()
    },
  )

  it('reports rejected cancellation and allows retry', async () => {
    operations.value = [
      {
        operationId: 'op-retry',
        workspaceHandle: 'workspace-parent',
        workspaceDirectory: '/work/demo',
        state: 'queued',
      },
    ]
    cancelOperation.mockRejectedValue(new Error('Runtime busy'))
    const wrapper = mount(FlowRunControl, { global: { stubs: { Dialog: true } } })
    await wrapper.get('.flow-run-stop-button').trigger('click')
    await flushPromises()
    expect(showToast).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'error', detail: 'Runtime busy' }),
    )
    expect(wrapper.get('.flow-run-stop-button').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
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

  it('allows Run immediately after an open editor completes its save', async () => {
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
    const closed = {
      ...viewerState,
      mode: 'edit',
      open: true,
      editOpen: true,
      dirty: false,
    }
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

  it.each([{ dirty: true }, { saving: true }])(
    'protects layout edits after a viewer state change %j',
    async (protection) => {
      const wrapper = mount(FlowRunControl, {
        props: { step: 'RCX', status: 'succeeded' },
        global: {
          stubs: {
            Dialog: {
              props: ['visible'],
              template: '<div v-if="visible"><slot /></div>',
            },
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
          expect.objectContaining({ summary: 'Unsaved Layout Edits' }),
        )
      }
      wrapper.unmount()
    },
  )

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
