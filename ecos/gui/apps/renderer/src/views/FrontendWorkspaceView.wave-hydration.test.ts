// @vitest-environment happy-dom
import { flushPromises, shallowMount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, markRaw, nextTick, reactive, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FrontendWorkspaceView from './FrontendWorkspaceView.vue'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

interface SimulationCase {
  name: string
  ok: boolean
  wave: string
}

interface SimulationDetail {
  artifacts: unknown[]
  cases: SimulationCase[]
  logs: unknown[]
  reports: unknown[]
  runtime: string
  state: string
  step: string
  summary: Record<string, unknown>
  tool: string
}

const testState = vi.hoisted(() => ({
  authorizeWaveform: vi.fn(),

  config: { frontend: { designKind: 'generic_rtl' }, topModule: 'design_top' },
  getWorkspaceResourceIndexApi: vi.fn(),
  loadFrontendStepDetailApi: vi.fn(),
  onRuntimeEvent: vi.fn(() => vi.fn()),
  resolveWorkspaceStepInfoApi: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  currentProject: undefined as unknown,
  parametersLoaded: undefined as unknown,
  parametersLoading: undefined as unknown,
  resourceVersions: undefined as unknown,
  route: undefined as unknown,
  runtimeEvents: undefined as unknown,
  workspaceSession: undefined as unknown,
}))

vi.mock('@/api/workspaceResources', () => ({
  getWorkspaceResourceIndexApi: testState.getWorkspaceResourceIndexApi,
  resolveWorkspaceStepInfoApi: testState.resolveWorkspaceStepInfoApi,
}))

vi.mock('@/api/frontendDetail', () => ({
  loadFrontendStepDetailApi: testState.loadFrontendStepDetailApi,
}))

vi.mock('@/composables/useFlowRunner', () => ({
  isFlowExecutionActiveForWorkspace: () => false,
}))

vi.mock('@/composables/useParameters', () => ({
  useParameters: () => ({
    config: reactive(testState.config),
    isLoaded: testState.parametersLoaded,
    isLoading: testState.parametersLoading,
  }),
}))

vi.mock('@/composables/useSubflow', () => ({
  useSubflow: () => ({
    isLoading: ref(false),
    subflowSteps: ref([]),
  }),
}))

vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    currentProject: testState.currentProject,
    invalidateWorkspaceResources: vi.fn(),
    resourceVersions: testState.resourceVersions,
    runtimeEvents: testState.runtimeEvents,
    showToast: vi.fn(),
    workspaceSession: testState.workspaceSession,
  }),
}))

vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    runtime: {
      events: { onEvent: testState.onRuntimeEvent },
    },
    workspace: {
      authorizeWaveform: testState.authorizeWaveform,
      openWaveformExternal: vi.fn(),
    },
  }),
}))

vi.mock('vue-router', () => ({
  useRoute: () => testState.route,
  useRouter: () => ({
    push: testState.routerPush,
    replace: testState.routerReplace,
  }),
}))

const WaveWorkspaceStub = defineComponent({
  name: 'FrontendWaveWorkspace',
  props: {
    activeWaveform: { type: Object, default: null },
    waveItems: { type: Array, default: () => [] },
    waveStatusMessage: { type: String, default: '' },
    waveformError: { type: String, default: '' },
    viewerReloadKey: { type: Number, default: 0 },
  },
  template: '<div data-testid="wave-workspace" />',
})

let wrapper: VueWrapper | null = null

describe('FrontendWorkspaceView waveform hydration', () => {
  beforeEach(() => {
    testState.config.frontend.designKind = 'generic_rtl'
    testState.authorizeWaveform.mockResolvedValue(
      'ecos-surfer://viewer/waveform/test.vcd',
    )
    testState.currentProject = ref(project('/workspace/a', 'A'))
    testState.parametersLoaded = ref(true)
    testState.parametersLoading = ref(false)
    testState.resourceVersions = ref({
      all: 0,
      flow: 0,
      logs: 0,
      step: 0,
    })
    testState.route = reactive({
      params: { step: 'wave' },
      path: '/workspace/wave',
      query: {},
    })
    testState.runtimeEvents = ref([])
    testState.workspaceSession = ref(session('session-a', 'workspace-a', '/workspace/a'))

    testState.getWorkspaceResourceIndexApi.mockReset()
    testState.getWorkspaceResourceIndexApi.mockResolvedValue({
      flow: { steps: [] },
      status: 'available',
    })
    testState.loadFrontendStepDetailApi.mockReset()
    testState.resolveWorkspaceStepInfoApi.mockReset()
    testState.onRuntimeEvent.mockClear()
    testState.routerPush.mockReset()
    testState.routerReplace.mockReset()
    testState.routerPush.mockResolvedValue(undefined)
    testState.routerReplace.mockResolvedValue(undefined)
  })

  afterEach(() => {
    wrapper?.unmount()
    vi.unstubAllGlobals()
    wrapper = null
    vi.unstubAllGlobals()
  })

  it('opens and closes the source split while keeping the Wave view mounted', async () => {
    wrapper = mountView()
    await flushPromises()
    const wave = wrapper.getComponent(WaveWorkspaceStub)
    const src = wrapper.get<HTMLElement>('frontend-src-workspace-stub').element
    expect(src.style.display).toBe('none')
    wave.vm.$emit('toggle-split')
    await nextTick()
    expect(wrapper.find('.frontend-inspection--split').exists()).toBe(true)
    expect(src.style.display).toBe('')
    wave.vm.$emit('toggle-split')
    await nextTick()
    expect(src.style.display).toBe('none')
    expect(wrapper.getComponent(WaveWorkspaceStub).vm).toBe(wave.vm)
  })

  it('ignores delayed A and B acknowledgements when A is loaded again in the same iframe', async () => {
    const authorize = testState.authorizeWaveform
    authorize
      .mockReset()
      .mockImplementation(
        async () => `ecos-surfer://viewer/wave?token=${authorize.mock.calls.length}`,
      )
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true })),
    )
    const route = testState.route as { query: { path?: string } }
    route.query.path = '/workspace/a/a.vcd'
    testState.loadFrontendStepDetailApi.mockResolvedValue(simDetail('A'))
    testState.resolveWorkspaceStepInfoApi.mockResolvedValue(waveResponse(caseFor('A')))
    wrapper = mountView()
    await flushPromises()
    const wave = wrapper.getComponent(WaveWorkspaceStub)
    const postMessage = vi.fn()
    const frameWindow = { postMessage }
    wave.vm.$emit('frame-change', markRaw({ contentWindow: frameWindow }))
    const receive = (command: string, loadId?: string) =>
      window.dispatchEvent(
        new MessageEvent('message', {
          source: frameWindow as unknown as Window,
          data: { source: 'ecos-surfer', command, loadId, message: 'stale error' },
        }),
      )
    receive('SurferReady')
    await flushPromises()
    route.query.path = '/workspace/a/b.vcd'
    await flushPromises()
    route.query.path = '/workspace/a/a.vcd'
    await flushPromises()

    const loads = postMessage.mock.calls
      .map(([message]) => message)
      .filter((message) => message.command === 'LoadUrl')
    expect(loads).toHaveLength(3)
    const [first, second, current] = loads.map((load) => load.loadId)
    expect(first).toMatch(/a\.vcd#\d+$/)
    expect(second).toMatch(/b\.vcd#\d+$/)
    expect(current).toMatch(/a\.vcd#\d+$/)
    expect(Number(current.split('#')[1])).toBeGreaterThan(Number(second.split('#')[1]))
    expect(loads[2]?.url).not.toBe(loads[0]?.url)
    // A successful authorization and fetch still leave the view loading.
    expect(wave.props('waveStatusMessage')).toContain('Loading')

    receive('SurferWaveformLoaded', first)
    receive('SurferError', second)
    await nextTick()
    expect(wave.props('waveStatusMessage')).toContain('Loading')
    expect(wave.props('waveformError')).toBe('')
    receive('SurferWaveformLoaded', current)
    await nextTick()
    expect(wave.props('waveStatusMessage')).toBe('')
  })

  it('reloads once for the active Surfer load and ignores stale reload requests', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true })),
    )
    const route = testState.route as { query: { path?: string } }
    route.query.path = '/workspace/a/a.vcd'
    testState.loadFrontendStepDetailApi.mockResolvedValue(simDetail('A'))
    testState.resolveWorkspaceStepInfoApi.mockResolvedValue(waveResponse(caseFor('A')))
    wrapper = mountView()
    await flushPromises()
    const wave = wrapper.getComponent(WaveWorkspaceStub)
    const connectFrame = async () => {
      const frameWindow = { postMessage: vi.fn() }
      const receive = (command: string, loadId?: string) =>
        window.dispatchEvent(
          new MessageEvent('message', {
            source: frameWindow as unknown as Window,
            data: { source: 'ecos-surfer', command, loadId },
          }),
        )
      wave.vm.$emit('frame-change', markRaw({ contentWindow: frameWindow }))
      receive('SurferReady')
      await flushPromises()
      const load = frameWindow.postMessage.mock.calls
        .map(([message]) => message)
        .find((message) => message.command === 'LoadUrl')
      expect(load?.loadId).toMatch(/a\.vcd#\d+$/)
      return { receive, loadId: load!.loadId }
    }

    const first = await connectFrame()
    first.receive('SurferReloadRequired', 'stale')
    await nextTick()
    expect(wave.props('viewerReloadKey')).toBe(0)
    first.receive('SurferReloadRequired', first.loadId)
    await nextTick()
    expect(wave.props('viewerReloadKey')).toBe(1)

    const fresh = await connectFrame()
    expect(fresh.loadId).not.toBe(first.loadId)
    first.receive('SurferReloadRequired', first.loadId)
    fresh.receive('SurferReloadRequired', fresh.loadId)
    await nextTick()
    expect(wave.props('viewerReloadKey')).toBe(1)
    expect(wave.props('waveformError')).toContain('after reloading')
  })

  it('loads the testbench for each waveform even when case names match', async () => {
    const first = { ...caseFor('A'), top: 'first_tb' }
    const second = { ...caseFor('A'), wave: '/workspace/a/other.vcd', top: 'second_tb' }
    testState.loadFrontendStepDetailApi.mockResolvedValue({
      ...simDetail('A'),
      cases: [first, second],
    })
    const viewer = await openViewer()
    expect(viewer.lastLoad()).toMatchObject({ initialScope: 'first_tb' })

    const route = testState.route as { query: { path: string } }
    route.query = { path: second.wave }
    await flushPromises()
    expect(viewer.lastLoad()).toMatchObject({ initialScope: 'second_tb' })
  })

  it('matches secondary wave files by normalized path and ignores unrelated cases', async () => {
    testState.loadFrontendStepDetailApi.mockResolvedValue({
      ...simDetail('A'),
      cases: [{ ...caseFor('A'), waves: ['out/extra.fst'], top: 'suite_tb' }],
    })
    const viewer = await openViewer()
    const route = testState.route as { query: { path: string } }
    route.query = { path: 'out\\extra.fst' }
    await flushPromises()
    expect(viewer.lastLoad()).toMatchObject({ initialScope: 'suite_tb' })
    route.query = { path: 'other/extra.fst' }
    await flushPromises()
    expect(viewer.lastLoad()).toMatchObject({ initialScope: 'design_top' })
  })

  it('uses the recorded SoC wrapper when the CPU case omits the top', async () => {
    testState.config.frontend.designKind = 'cpu_core'
    testState.loadFrontendStepDetailApi.mockResolvedValue({
      ...simDetail('A'),
      cases: [caseFor('A')],
      provenance: { inputs: { source: { soc_wrapper_top: 'soc_harness' } } },
    })
    const viewer = await openViewer()
    expect(viewer.lastLoad()).toMatchObject({ initialScope: 'soc_harness' })
  })

  it('updates the scope if the report arrives after the requested wave was loaded', async () => {
    const pending = deferred<SimulationDetail>()
    const wave = caseFor('A')
    testState.loadFrontendStepDetailApi.mockReturnValue(pending.promise)
    const viewer = await openViewer()
    const route = testState.route as { query: { path: string } }
    route.query = { path: wave.wave }
    await flushPromises()
    const initial = viewer.lastLoad()
    expect(initial).toMatchObject({ initialScope: 'design_top' })
    viewer.send('SurferWaveformLoaded', initial.loadId)
    const reported = { ...wave, top: 'late_tb' }
    pending.resolve({ ...simDetail('A'), cases: [reported] })
    await flushPromises()
    expect(viewer.lastLoad()).toMatchObject({ initialScope: 'late_tb' })
    expect(viewer.lastLoad().loadId).not.toEqual(initial.loadId)
  })

  it('keeps workspace B state when workspace A detail resolves last', async () => {
    const detailA = deferred<SimulationDetail>()
    const detailB = deferred<SimulationDetail>()
    testState.loadFrontendStepDetailApi.mockImplementation(
      ({ directory }: { directory: string }) =>
        directory === '/workspace/a' ? detailA.promise : detailB.promise,
    )
    testState.resolveWorkspaceStepInfoApi.mockResolvedValue(waveResponse(caseFor('B')))

    wrapper = mountView()
    await flushPromises()
    switchWorkspace('b')
    await nextTick()
    await flushPromises()

    detailB.resolve(simDetail('B'))
    await flushPromises()
    detailA.resolve(simDetail('A'))
    await flushPromises()

    expect(testState.loadFrontendStepDetailApi).toHaveBeenCalledTimes(2)
    expectCurrentWaveState('B')
  })

  it('shows the configuration loading state before the authoritative snapshot arrives', async () => {
    const parametersLoaded = testState.parametersLoaded as { value: boolean }
    const parametersLoading = testState.parametersLoading as { value: boolean }
    parametersLoaded.value = false
    parametersLoading.value = true
    testState.route = reactive({ params: {}, path: '/workspace/home', query: {} })

    wrapper = mountView()
    await flushPromises()

    expect(wrapper.find('.frontend-config-state').text()).toContain(
      'Loading configuration...',
    )
  })

  it('ignores workspace A fallback cases that resolve after workspace B', async () => {
    const detailA = deferred<SimulationDetail>()
    const detailB = deferred<SimulationDetail>()
    const fallbackA = deferred<ReturnType<typeof waveResponse>>()
    const fallbackB = deferred<ReturnType<typeof waveResponse>>()
    testState.loadFrontendStepDetailApi.mockImplementation(
      ({ directory }: { directory: string }) =>
        directory === '/workspace/a' ? detailA.promise : detailB.promise,
    )
    testState.resolveWorkspaceStepInfoApi
      .mockImplementationOnce(() => fallbackA.promise)
      .mockImplementationOnce(() => fallbackB.promise)

    wrapper = mountView()
    await flushPromises()
    detailA.resolve(simDetail('A'))
    await flushPromises()
    expect(testState.resolveWorkspaceStepInfoApi).toHaveBeenCalledTimes(1)

    switchWorkspace('b')
    await nextTick()
    await flushPromises()
    detailB.resolve(simDetail('B'))
    await flushPromises()
    expect(testState.resolveWorkspaceStepInfoApi).toHaveBeenCalledTimes(2)

    fallbackB.resolve(waveResponse(caseFor('B')))
    await flushPromises()
    expectCurrentWaveState('B')

    fallbackA.resolve(waveResponse(caseFor('A')))
    await flushPromises()
    expectCurrentWaveState('B')
  })
})

async function openViewer() {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))
  wrapper = mountView()
  await flushPromises()
  const postMessage = vi.fn()
  const contentWindow = markRaw({ postMessage })
  const send = (command: string, loadId?: string) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        source: contentWindow as unknown as Window,
        data: { source: 'ecos-surfer', command, loadId },
      }),
    )
  wrapper.findComponent(WaveWorkspaceStub).vm.$emit('frame-change', { contentWindow })
  send('SurferReady')
  await flushPromises()
  return {
    send,
    lastLoad: () =>
      postMessage.mock.calls.filter(([data]) => data.command === 'LoadUrl').pop()?.[0],
  }
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((promiseResolve) => {
    resolve = promiseResolve
  })
  return { promise, resolve }
}

function mountView(): VueWrapper {
  const SlotStub = defineComponent({ template: '<div><slot /></div>' })
  return shallowMount(FrontendWorkspaceView, {
    global: {
      stubs: {
        FrontendWaveWorkspace: WaveWorkspaceStub,
        Splitter: SlotStub,
        SplitterPanel: SlotStub,
      },
    },
  })
}

function switchWorkspace(id: string): void {
  const currentProject = testState.currentProject as {
    value: ReturnType<typeof project>
  }
  const workspaceSession = testState.workspaceSession as {
    value: ReturnType<typeof session>
  }
  currentProject.value = project(`/workspace/${id}`, id.toUpperCase())
  workspaceSession.value = session(`session-${id}`, `workspace-${id}`, `/workspace/${id}`)
}

function expectCurrentWaveState(id: string): void {
  if (!wrapper) throw new Error('View is not mounted')
  const expectedCase = caseFor(id)
  const setupState = (
    wrapper.vm as unknown as {
      $: { setupState: Record<string, unknown> }
    }
  ).$.setupState as {
    activeWaveform: { caseName?: string; path: string } | null
    detail: SimulationDetail | null
    selectedCase: SimulationCase | null
  }
  expect(setupState.detail?.summary).toEqual({ workspace: id })
  expect(setupState.detail?.runtime).toBe(`${id} runtime`)
  expect(setupState.detail?.cases).toEqual([expectedCase])
  expect(setupState.selectedCase).toEqual(expectedCase)
  expect(setupState.activeWaveform).toEqual({
    caseName: id,
    path: expectedCase.wave,
  })

  const waveWorkspace = wrapper.findComponent(WaveWorkspaceStub)
  expect(waveWorkspace.props('waveItems')).toEqual([
    { caseName: id, path: expectedCase.wave },
  ])
  expect(waveWorkspace.props('activeWaveform')).toEqual({
    caseName: id,
    path: expectedCase.wave,
  })
}

function project(path: string, name: string) {
  return { designTool: 'frontend', name, path }
}

function session(sessionId: string, workspaceId: string, projectRoot: string) {
  return {
    projectRoot,
    resourceVersions: {},
    sessionId,
    state: 'active',
    workspaceId,
  }
}

function simDetail(id: string): SimulationDetail {
  return {
    artifacts: [],
    cases: [],
    logs: [],
    reports: [],
    runtime: `${id} runtime`,
    state: 'Success',
    step: 'sim',
    summary: { workspace: id },
    tool: 'verilator',
  }
}

function caseFor(id: string): SimulationCase {
  return {
    name: id,
    ok: true,
    wave: `/workspace/${id.toLowerCase()}/${id}.vcd`,
  }
}

function waveResponse(testCase: SimulationCase) {
  return {
    id: 'frontend_detail',
    info: { cases: [testCase] },
    message: [],
    missing: [],
    response: 'available',
    step: 'sim',
  }
}
