// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { settings, open, isOpen } = vi.hoisted(() => ({
  settings: vi.fn(),
  open: vi.fn(),
  isOpen: vi.fn(),
}))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({ chipViewer: { replaySettings: settings, open, isOpen } }),
}))
const versions = ref({ parameters: 0, all: 0 })
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    currentProject: ref({ path: '/work/demo' }),
    resourceVersions: versions,
  }),
}))
const session = ref({ generation: 0 })
vi.mock('@/stores/backendWorkspaceSession', () => ({
  useBackendWorkspaceSession: () => session.value,
}))
import ReplayControl from './ReplayControl.vue'

const options = {
  global: {
    stubs: {
      Dialog: { props: ['visible'], template: '<div v-if="visible"><slot /></div>' },
    },
  },
}
enableAutoUnmount(afterEach)
const loading = {
  state: 'loading',
  phase: 'Finding layout changes',
  name: 'route',
  step: 12,
  steps: 22,
  frame: 18,
  frames: 69,
}
beforeEach(() => {
  vi.useFakeTimers()
  settings.mockReset().mockResolvedValue({ enabled: false })
  open.mockReset().mockResolvedValue({ spawned: true })
  isOpen
    .mockReset()
    .mockResolvedValue({ open: true, replayLoading: { ...loading, state: 'ready' } })
})
afterEach(() => {
  vi.useRealTimers()
})

it('hides the entry when capture was not enabled', async () => {
  const wrapper = mount(ReplayControl, options)
  await flushPromises()
  expect(wrapper.find('.replay-entry').exists()).toBe(false)
})

it('launches Replay for the active workspace when enabled', async () => {
  settings.mockResolvedValue({ enabled: true })
  const wrapper = mount(ReplayControl, options)
  await flushPromises()
  await wrapper.get('.replay-entry').trigger('click')
  await flushPromises()
  expect(open).toHaveBeenCalledWith({
    projectPath: '/work/demo',
    step: 'replay',
    mode: 'replay',
  })
})

it('explains why an enabled workspace has no capture yet', async () => {
  settings.mockResolvedValue({ enabled: true })
  open.mockRejectedValue(new Error('Enable capture and rerun'))
  const wrapper = mount(ReplayControl, options)
  await flushPromises()
  await wrapper.get('.replay-entry').trigger('click')
  await flushPromises()
  expect(wrapper.get('[role="alert"]').text()).toBe('Enable capture and rerun')
  expect(wrapper.text()).toContain('Replay becomes available')
})

it('shows immediate loading feedback and blocks duplicate launches until startup returns', async () => {
  settings.mockResolvedValue({ enabled: true })
  let finish!: (value: { spawned: boolean }) => void
  open.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const wrapper = mount(ReplayControl, options)
  await flushPromises()
  await wrapper.get('.replay-entry').trigger('click')
  expect(wrapper.get('[role="status"]').text()).toContain('Preparing your workspace')
  expect(wrapper.get('.replay-entry').attributes('disabled')).toBeDefined()
  await wrapper.get('.replay-entry').trigger('click')
  expect(open).toHaveBeenCalledTimes(1)
  finish({ spawned: true })
  await flushPromises()
  expect(wrapper.find('[role="status"]').exists()).toBe(false)
  expect(wrapper.get('.replay-entry').attributes('disabled')).toBeUndefined()
})

it('replaces the startup dialog with an actionable error on launch failure', async () => {
  settings.mockResolvedValue({ enabled: true })
  open.mockRejectedValue(new Error('Chip Viewer is not built. Run cargo build.'))
  const wrapper = mount(ReplayControl, options)
  await flushPromises()
  await wrapper.get('.replay-entry').trigger('click')
  await flushPromises()
  expect(wrapper.find('[role="status"]').exists()).toBe(false)
  expect(wrapper.get('[role="alert"]').text()).toContain('Run cargo build')
  expect(wrapper.text()).not.toContain('Replay becomes available')
  let rejectRefresh!: (error: Error) => void
  settings.mockImplementation(
    () =>
      new Promise((_, reject) => {
        rejectRefresh = reject
      }),
  )
  versions.value.all++
  await flushPromises()
  expect(wrapper.find('.replay-entry').exists()).toBe(true)
  expect(wrapper.get('[role="alert"]').text()).toContain('Run cargo build')
  rejectRefresh(new Error('Settings temporarily unavailable'))
  await flushPromises()
  expect(wrapper.find('.replay-entry').exists()).toBe(true)
})

it('keeps the same dialog through process startup, frame preparation and first-layout loading', async () => {
  settings.mockResolvedValue({ enabled: true })
  isOpen.mockResolvedValue({ open: true, replayLoading: loading })
  const wrapper = mount(ReplayControl, options)
  await flushPromises()
  await wrapper.get('.replay-entry').trigger('click')
  const dialog = wrapper.get('[role="status"]').element
  await flushPromises()
  expect(wrapper.get('[role="status"]').element).toBe(dialog)
  expect(wrapper.text()).toContain('Step 12 / 22')
  expect(wrapper.text()).toContain('Frame 18 / 69')
  await vi.advanceTimersByTimeAsync(1000)
  expect(wrapper.text()).toContain('Elapsed 1s')
  const percent = wrapper.get('[role="progressbar"]').attributes('aria-valuenow')
  isOpen.mockResolvedValue({
    open: true,
    replayLoading: { ...loading, phase: 'Loading the first layout', frame: 0, frames: 0 },
  })
  await vi.advanceTimersByTimeAsync(200)
  expect(wrapper.get('[role="status"]').element).toBe(dialog)
  expect(wrapper.text()).toContain('Frames: —')
  expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe(percent)
  expect(wrapper.get('.replay-entry').attributes('disabled')).toBeDefined()
  isOpen.mockResolvedValue({ open: true, replayLoading: { ...loading, state: 'ready' } })
  await vi.advanceTimersByTimeAsync(200)
  expect(wrapper.find('[role="status"]').exists()).toBe(false)
  expect(wrapper.get('.replay-entry').attributes('disabled')).toBeUndefined()
  const calls = isOpen.mock.calls.length
  await vi.advanceTimersByTimeAsync(1000)
  expect(isOpen).toHaveBeenCalledTimes(calls)
})

it('releases the loading dialog if the viewer exits during preparation', async () => {
  settings.mockResolvedValue({ enabled: true })
  isOpen.mockResolvedValue({ open: true, replayLoading: loading })
  const wrapper = mount(ReplayControl, options)
  await flushPromises()
  await wrapper.get('.replay-entry').trigger('click')
  await flushPromises()
  isOpen.mockResolvedValue({ open: false })
  await vi.advanceTimersByTimeAsync(200)
  expect(wrapper.find('[role="status"]').exists()).toBe(false)
  expect(wrapper.get('[role="alert"]').text()).toContain(
    'closed before loading completed',
  )
})

it('stops status polling when the component unmounts', async () => {
  settings.mockResolvedValue({ enabled: true })
  isOpen.mockResolvedValue({ open: true, replayLoading: loading })
  const wrapper = mount(ReplayControl, options)
  await flushPromises()
  await wrapper.get('.replay-entry').trigger('click')
  await flushPromises()
  wrapper.unmount()
  const calls = isOpen.mock.calls.length
  await vi.advanceTimersByTimeAsync(1000)
  expect(isOpen).toHaveBeenCalledTimes(calls)
})

it('retries an initial settings failure when the workspace session advances', async () => {
  settings.mockRejectedValueOnce(new Error('Workspace is still opening'))
  settings.mockResolvedValue({ enabled: true })
  const wrapper = mount(ReplayControl, options)
  await flushPromises()
  expect(wrapper.find('.replay-entry').exists()).toBe(false)
  session.value.generation++
  await flushPromises()
  expect(wrapper.get('.replay-entry').text()).toBe('Replay')
  expect(settings).toHaveBeenCalledTimes(2)
})

it('starts the stall timer once native progress polling begins', async () => {
  settings.mockResolvedValue({ enabled: true })
  isOpen.mockResolvedValue({ open: true, replayLoading: loading })
  let finish!: () => void
  open.mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve
    }),
  )
  const wrapper = mount(ReplayControl, options)
  await flushPromises()
  await wrapper.get('.replay-entry').trigger('click')

  await vi.advanceTimersByTimeAsync(35_000)
  expect(wrapper.text()).toContain('Elapsed 35s')
  expect(wrapper.text()).not.toContain('No new loading progress')
  expect(isOpen).not.toHaveBeenCalled()

  finish()
  await flushPromises()
  await vi.advanceTimersByTimeAsync(29_000)
  expect(wrapper.text()).not.toContain('No new loading progress')
  await vi.advanceTimersByTimeAsync(1000)
  expect(wrapper.text()).toContain('No new loading progress')
})

it('warns on stalled progress and dismisses the loading dialog', async () => {
  settings.mockResolvedValue({ enabled: true })
  isOpen.mockResolvedValue({ open: true, replayLoading: loading })
  const wrapper = mount(ReplayControl, options)
  await flushPromises()
  await wrapper.get('.replay-entry').trigger('click')
  await flushPromises()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(wrapper.text()).toContain('No new loading progress')
  await wrapper.get('.replay-dismiss').trigger('click')
  expect(wrapper.find('[role="status"]').exists()).toBe(false)
  expect(wrapper.get('.replay-entry').attributes('disabled')).toBeDefined()
  await wrapper.get('.replay-entry').trigger('click')
  expect(open).toHaveBeenCalledOnce()
  isOpen.mockResolvedValue({ open: true, replayLoading: { ...loading, state: 'ready' } })
  await vi.advanceTimersByTimeAsync(200)
  expect(wrapper.get('.replay-entry').attributes('disabled')).toBeUndefined()
  expect(wrapper.find('[role="status"]').exists()).toBe(false)
})
