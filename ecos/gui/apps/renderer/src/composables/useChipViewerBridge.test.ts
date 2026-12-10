// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ChipViewerOpenStatus,
  ChipViewerSelectionEvent,
  ChipViewerStateEvent,
} from '@ecos-studio/shared'
import { useChipViewerBridge } from './useChipViewerBridge'

const api = vi.hoisted(() => ({
  isOpen: vi.fn(),
  onStateChanged: vi.fn(),
  onSelectionChanged: vi.fn(),
  onResumeFlow: vi.fn(),
  focusTarget: vi.fn(),
  setTheme: vi.fn(),
  notifySnapshotUpdating: vi.fn(),
  reloadSnapshot: vi.fn(),
  compareLayout: vi.fn(),
}))
vi.mock('@/platform/desktop', () => ({
  getOptionalDesktopApi: () => ({ chipViewer: api }),
}))

const state: ChipViewerStateEvent = {
  workspacePath: '/work/demo',
  step: 'Route',
  mode: 'view',
  theme: 'dark',
  open: true,
  editOpen: false,
  saving: false,
  busy: false,
  dirty: false,
  snapshotUpdating: false,
  compareActive: false,
  snapshotEpoch: 1,
}
const selection: ChipViewerSelectionEvent = {
  workspacePath: state.workspacePath,
  step: state.step,
  mode: state.mode,
  shapeId: 1,
  layerId: 2,
  layerName: 'met1',
  instanceName: null,
  netName: 'clk',
  pinName: null,
  bbox: [1, 2, 3, 4],
}

function mountBridge(step?: string, options?: Parameters<typeof useChipViewerBridge>[2]) {
  const path = ref(state.workspacePath)
  let bridge!: ReturnType<typeof useChipViewerBridge>
  const wrapper = mount(
    defineComponent({
      setup() {
        bridge = useChipViewerBridge(path, step, options)
        return () => null
      },
    }),
  )
  return { path, bridge, wrapper }
}

describe('useChipViewerBridge', () => {
  const disposeState = vi.fn()
  const disposeSelection = vi.fn()
  const disposeResumeFlow = vi.fn()

  beforeEach(() => {
    vi.resetAllMocks()
    api.onStateChanged.mockReturnValue(disposeState)
    api.onSelectionChanged.mockReturnValue(disposeSelection)
    api.onResumeFlow.mockReturnValue(disposeResumeFlow)
    api.isOpen.mockResolvedValue({ open: true, state, selection })
  })

  it('hydrates once, reacts to workspace-scoped state and selection, and unsubscribes', async () => {
    const { bridge, wrapper, path } = mountBridge()
    await flushPromises()
    expect(api.isOpen).toHaveBeenCalledExactlyOnceWith({
      projectPath: state.workspacePath,
      step: 'Home',
      includeWorkspaceState: true,
    })
    expect(bridge.open.value).toBe(true)
    expect(bridge.selection.value).toEqual(selection)
    const publishState = api.onStateChanged.mock.calls[0][0]
    const publishSelection = api.onSelectionChanged.mock.calls[0][0]
    publishState({ ...state, workspacePath: '/work/other', busy: true })
    expect(bridge.busy.value).toBe(false)
    publishState({ ...state, snapshotUpdating: true, busy: true })
    expect(bridge.updating.value).toBe(true)
    expect(bridge.busy.value).toBe(true)
    publishSelection({ ...selection, netName: 'reset' })
    expect(bridge.selection.value?.netName).toBe('reset')
    publishState({ ...state, open: false })
    expect(bridge.open.value).toBe(false)
    expect(bridge.selection.value).toBeUndefined()

    path.value = '/work/other'
    api.isOpen.mockResolvedValueOnce({ open: false })
    await flushPromises()
    expect(api.isOpen).toHaveBeenCalledTimes(2)
    expect(disposeState).toHaveBeenCalledTimes(1)
    expect(disposeSelection).toHaveBeenCalledTimes(1)
    publishState({ ...state, dirty: true })
    expect(bridge.dirty.value).toBe(false)
    wrapper.unmount()
    expect(disposeState).toHaveBeenCalledTimes(2)
    expect(disposeSelection).toHaveBeenCalledTimes(2)
  })

  it('protects a dirty layout when another open editor publishes a clean state', async () => {
    const { bridge, wrapper } = mountBridge()
    await flushPromises()
    const publish = api.onStateChanged.mock.calls[0][0]
    publish({ ...state, mode: 'edit', step: 'routing', dirty: false })
    publish({ ...state, mode: 'edit', step: 'filler', dirty: true })
    publish({ ...state, mode: 'edit', step: 'routing', dirty: false })
    expect(bridge.dirty.value).toBe(true)
    publish({ ...state, mode: 'edit', step: 'filler', dirty: false })
    expect(bridge.dirty.value).toBe(false)
    wrapper.unmount()
  })

  it('keeps view selections separate from an open editor on another step', async () => {
    const { bridge, wrapper } = mountBridge('place')
    await flushPromises()
    const publishState = api.onStateChanged.mock.calls[0][0]
    const publishSelection = api.onSelectionChanged.mock.calls[0][0]
    const place = { ...state, mode: 'edit', step: 'place' }
    publishState(place)
    publishState(state)
    publishSelection(selection)
    expect(bridge.state.value).toEqual(place)
    expect(bridge.selection.value).toBeUndefined()
    const placeSelection = {
      ...selection,
      mode: 'edit',
      step: 'place',
      netName: 'placed',
    }
    publishSelection(placeSelection)
    publishSelection(selection)
    expect(bridge.selection.value).toEqual(placeSelection)
    publishState({ ...place, open: false })
    expect(bridge.selection.value).toBeUndefined()
    wrapper.unmount()
  })

  it('keeps push state when hydration returns an older value and forwards actions', async () => {
    let hydrate!: (status: ChipViewerOpenStatus) => void
    api.isOpen.mockReturnValue(
      new Promise((resolve) => {
        hydrate = resolve
      }),
    )
    const { bridge, wrapper } = mountBridge()
    api.onStateChanged.mock.calls[0][0]({
      ...state,
      mode: 'edit',
      saving: true,
      dirty: true,
    })
    hydrate({ open: false })
    await bridge.whenHydrated()
    expect(bridge.mode.value).toBe('edit')
    expect(bridge.dirty.value).toBe(true)
    expect(bridge.saving.value).toBe(true)
    await bridge.syncTheme('light')
    expect(api.setTheme).toHaveBeenCalledExactlyOnceWith({ theme: 'light' })
    const focus = {
      workspacePath: state.workspacePath,
      step: 'Route',
      kind: 'net',
      name: 'clk',
    } as const
    await bridge.focusTarget(focus)
    expect(api.focusTarget).toHaveBeenCalledExactlyOnceWith(focus)
    await bridge.notifySnapshotUpdating({
      workspacePath: state.workspacePath,
      step: 'Route',
    })
    await bridge.reloadSnapshot({ workspacePath: state.workspacePath })
    await bridge.compareLayout({
      workspacePath: state.workspacePath,
      step: 'Route',
      baselineStep: 'Place',
    })
    expect(api.notifySnapshotUpdating).toHaveBeenCalledExactlyOnceWith({
      workspacePath: state.workspacePath,
      step: 'Route',
    })
    expect(api.reloadSnapshot).toHaveBeenCalledExactlyOnceWith({
      workspacePath: state.workspacePath,
    })
    expect(api.compareLayout).toHaveBeenCalledExactlyOnceWith({
      workspacePath: state.workspacePath,
      step: 'Route',
      baselineStep: 'Place',
    })
    wrapper.unmount()
  })

  it('forwards workspace-scoped resume_flow events and unsubscribes cleanly', async () => {
    const onResumeFlow = vi.fn()
    const { wrapper } = mountBridge(undefined, { onResumeFlow })
    await flushPromises()
    const publishResume = api.onResumeFlow.mock.calls[0][0]
    publishResume({ workspacePath: '/work/other', step: 'preFloorplan' })
    expect(onResumeFlow).not.toHaveBeenCalled()
    publishResume({ workspacePath: state.workspacePath, step: 'preFloorplan' })
    expect(onResumeFlow).toHaveBeenCalledExactlyOnceWith({
      workspacePath: state.workspacePath,
      step: 'preFloorplan',
    })
    wrapper.unmount()
    expect(disposeResumeFlow).toHaveBeenCalledTimes(1)
  })
})
