import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import {
  resolveSurferAssetsPath,
  SurferProtocolService,
  surferViewerUrl,
} from './surferProtocolService'
import { ProjectScopeService } from './projectScopeService'
import { runWithWindowScope } from './windowScopeContext'

const tempDirectories: string[] = []

async function createTempDir(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  tempDirectories.push(directory)
  return directory
}

async function createSurferAssets(): Promise<string> {
  const root = await createTempDir('ecos-surfer-assets-')
  await writeFile(
    join(root, 'index.html'),
    [
      '<!doctype html>',
      '<html><head>',
      '<script type="module">',
      'import init from "./surfer.js";',
      'init(`./surfer_bg.wasm`);',
      'import { inject_message as injectMessage } from "./surfer.js";',
      'window.inject_message = injectMessage;',
      '</script>',
      '</head><body>',
      '<script>navigator.serviceWorker.register(`sw.js`);</script>',
      '</body></html>',
    ].join('\n'),
  )
  await writeFile(
    join(root, 'integration.js'),
    [
      'function register_message_listener() {',
      '  window.__listener_registered = true;',
      '}',
    ].join('\n'),
  )
  await writeFile(join(root, 'manifest.json'), '{"name":"Surfer"}')
  await writeFile(join(root, 'surfer.js'), 'export default async function init() {}')
  await writeFile(join(root, 'surfer_bg.wasm'), 'wasm')
  await writeFile(join(root, 'sw.js'), 'self.addEventListener("install", () => {})')
  return root
}

function createProtocolHarness() {
  let handler: ((request: Request) => Promise<Response>) | null = null
  const protocol = {
    handle: vi.fn((_scheme: string, next: (request: Request) => Promise<Response>) => {
      handler = next
    }),
  }
  return {
    protocol,
    request(url: string, init?: RequestInit) {
      if (!handler) throw new Error('protocol handler was not registered')
      return handler(new Request(url, init))
    },
  }
}

afterEach(async () => {
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  )
  vi.unstubAllGlobals()
})

describe('SurferProtocolService', () => {
  it('serves the Surfer viewer from local assets without runtime network fetch', async () => {
    const surferAssetsPath = await createSurferAssets()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const harness = createProtocolHarness()
    const service = new SurferProtocolService({
      projectScopeProvider: {
        requestProjectPathAccess: async (path) => path,
      },
      surferAssetsPath,
    })

    service.register(harness.protocol)
    const response = await harness.request(surferViewerUrl())
    const text = await response.text()

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toContain('text/html')
    expect(text).toContain('await init(`./surfer_bg.wasm`);')
    expect(text).toContain("case 'Ping':")
    expect(text).toContain("case 'LoadUrl':")
    expect(text).toContain('keep_unavailable: false')
    expect(text).toContain('keep_variables: false')
    expect(text).not.toContain("url,\n                'Clear'")
    expect(text).not.toContain("case 'LoadBlob':")
    expect(text).not.toContain('URL.createObjectURL')
    expect(text).toContain('surferModule.waves_loaded()')
    expect(text).toContain('JSON.stringify({ AddScope: scope })')
    expect(text).toContain("postHostMessage('SurferWaveformLoaded'")
    expect(text).toContain('injectWhenReady')
    expect(text).toContain('SurferReady')
    expect(text).toContain('Surfer service worker disabled inside ECOS Studio')
    expect(text).not.toContain('navigator.serviceWorker.register(`sw.js`)')
    expect(text).not.toContain('register_message_listener();')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'waits for waveform activation and ignores superseded loads (get_state: %s)',
    async (usesState) => {
      const harness = createProtocolHarness()
      const service = new SurferProtocolService({
        projectScopeProvider: { requestProjectPathAccess: async (path) => path },
        surferAssetsPath: await createSurferAssets(),
      })
      service.register(harness.protocol)
      const html = await (await harness.request(surferViewerUrl())).text()
      const script = html.slice(
        html.lastIndexOf('<script>') + '<script>'.length,
        html.lastIndexOf('</script>'),
      )
      expect(script).toBeDefined()

      const postMessage = vi.fn()
      const inject = vi.fn()
      const requests = new Map<string, Promise<unknown>>()
      const fetch = vi.fn((url: string) => requests.get(url))
      let dispatch!: (event: { data: unknown }) => void
      const frame = {
        parent: { postMessage },
        inject_message: inject,
        fetch,
        setTimeout,
        clearTimeout,
        addEventListener: (_event: string, handler: typeof dispatch) => {
          dispatch = handler
        },
      }
      let activeUrl = 'previous'
      let wavesLoaded = false
      const surferModule = {
        waves_loaded: vi.fn(() => wavesLoaded),
        ...(usesState ? { get_state: () => ({ url: activeUrl }) } : {}),
      }
      vi.useFakeTimers()
      try {
        frame.setTimeout = setTimeout
        frame.clearTimeout = clearTimeout
        runInNewContext(
          script!.replace("import('./surfer.js')", 'Promise.resolve(surferModule)'),
          {
            window: frame,
            surferModule,
          },
        )
        const events = () =>
          postMessage.mock.calls
            .map(([message]) => message)
            .filter((message) => message.command !== 'SurferReady')
        const launch = async (loadId: string, url: string) => {
          let resolveFetch!: (response: unknown) => void
          requests.set(
            url,
            new Promise((resolve) => {
              resolveFetch = resolve
            }),
          )
          dispatch({ data: { command: 'LoadUrl', loadId, url, initialScope: 'top' } })
          await vi.advanceTimersByTimeAsync(0)
          const response = frame.fetch(url)
          return { response, resolveFetch }
        }
        const a1 = await launch('A#1', 'ecos-surfer://viewer/wave/a?token=first')
        if (!usesState) {
          a1.resolveFetch({ ok: true })
          await a1.response
          wavesLoaded = true
          await vi.advanceTimersByTimeAsync(25)
          expect(events()).toEqual([
            expect.objectContaining({ command: 'SurferWaveformLoaded', loadId: 'A#1' }),
          ])
          dispatch({
            data: {
              command: 'LoadUrl',
              loadId: 'B#2',
              url: 'ecos-surfer://viewer/wave/b?token=second',
            },
          })
          await vi.advanceTimersByTimeAsync(0)
          wavesLoaded = false
          dispatch({
            data: {
              command: 'LoadUrl',
              loadId: 'C#3',
              url: 'ecos-surfer://viewer/wave/c?token=third',
            },
          })
          await vi.advanceTimersByTimeAsync(25)
          // The unlabelled flag could now change because B finishes.
          wavesLoaded = true
          await vi.advanceTimersByTimeAsync(100)
          expect(events().slice(1)).toEqual([
            expect.objectContaining({ command: 'SurferReloadRequired', loadId: 'B#2' }),
            expect.objectContaining({ command: 'SurferReloadRequired', loadId: 'C#3' }),
          ])
          expect(
            inject.mock.calls.filter(
              ([message]) => JSON.parse(message).LoadWaveformFileFromUrl,
            ),
          ).toHaveLength(1)
          return
        }
        const b2 = await launch('B#2', 'ecos-surfer://viewer/wave/b?token=second')
        const currentUrl = 'ecos-surfer://viewer/wave/a?token=third'
        const a3 = await launch('A#3', currentUrl)
        a1.resolveFetch({ ok: true })
        b2.resolveFetch({ ok: false, status: 404 })
        let finishBody!: (result: { done: boolean }) => void
        const originalResponse = {
          ok: true,
          clone: () => ({
            body: {
              getReader: () => ({
                read: () =>
                  new Promise((resolve) => {
                    finishBody = resolve
                  }),
                releaseLock: vi.fn(),
              }),
            },
          }),
        }
        a3.resolveFetch(originalResponse)
        await expect(a3.response).resolves.toBe(originalResponse)
        await vi.advanceTimersByTimeAsync(100)
        expect(events()).toEqual([])
        expect(inject).toHaveBeenCalledTimes(3)

        finishBody({ done: true })
        await vi.advanceTimersByTimeAsync(100)
        expect(events()).toEqual([])
        expect(inject).toHaveBeenCalledTimes(3)
        activeUrl = 'ecos-surfer://viewer/wave/b?token=second'
        wavesLoaded = true
        await vi.advanceTimersByTimeAsync(25)
        expect(events()).toEqual([])
        await vi.advanceTimersByTimeAsync(100)
        expect(events()).toEqual([])
        activeUrl = currentUrl
        await vi.advanceTimersByTimeAsync(25)
        expect(events()).toEqual([
          expect.objectContaining({
            command: 'SurferWaveformLoaded',
            loadId: 'A#3',
          }),
        ])
        expect(
          inject.mock.calls.slice(3).map(([message]) => JSON.parse(message)),
        ).toEqual([
          { SetActiveScope: { strs: ['top'] } },
          { AddScope: { strs: ['top'] } },
        ])

        const failure = await launch('C#4', 'ecos-surfer://viewer/wave/c?token=fourth')
        failure.resolveFetch({ ok: false, status: 404 })
        await failure.response
        expect(events().at(-1)).toMatchObject({ command: 'SurferError', loadId: 'C#4' })
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('serves local Surfer static assets from the configured asset directory', async () => {
    const surferAssetsPath = await createSurferAssets()
    const harness = createProtocolHarness()
    const service = new SurferProtocolService({
      projectScopeProvider: {
        requestProjectPathAccess: async (path) => path,
      },
      surferAssetsPath,
    })

    service.register(harness.protocol)
    const response = await harness.request('ecos-surfer://viewer/surfer.js')

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toContain('application/javascript')
    await expect(response.text()).resolves.toContain('init')
  })

  it('prefers Resource Manager-installed Surfer assets when available', async () => {
    const fallbackAssetsPath = await createSurferAssets()
    const resourceAssetsPath = await createSurferAssets()
    await writeFile(
      join(resourceAssetsPath, 'surfer.js'),
      'export default async function resourceManagedInit() {}',
    )
    const harness = createProtocolHarness()
    const service = new SurferProtocolService({
      projectScopeProvider: {
        requestProjectPathAccess: async (path) => path,
      },
      surferAssetsPath: fallbackAssetsPath,
      surferAssetsPathProvider: async () => resourceAssetsPath,
    })

    service.register(harness.protocol)
    const response = await harness.request('ecos-surfer://viewer/surfer.js')

    expect(response.status).toBe(200)
    await expect(response.text()).resolves.toContain('resourceManagedInit')
  })

  it('keeps waveform files local and scoped through the project scope provider', async () => {
    const surferAssetsPath = await createSurferAssets()
    const projectRoot = await createTempDir('ecos-wave-project-')
    const waveform = join(projectRoot, 'trace.vcd')
    await writeFile(waveform, '$date today $end\n')
    const requestProjectPathAccess = vi.fn(async (path: string) => {
      if (path !== waveform) throw new Error('unexpected path')
      return path
    })
    const harness = createProtocolHarness()
    const service = new SurferProtocolService({
      projectScopeProvider: { requestProjectPathAccess },
      surferAssetsPath,
    })

    service.register(harness.protocol)
    const waveformUrl = await service.authorizeWaveform(waveform)
    const response = await harness.request(waveformUrl, {
      method: 'HEAD',
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Length')).toBe(
      String('$date today $end\n'.length),
    )
    expect(requestProjectPathAccess).toHaveBeenCalledWith(waveform)
    expect(waveformUrl).not.toContain(encodeURIComponent(waveform))
    const waveformResponse = await harness.request(waveformUrl)
    await expect(waveformResponse.text()).resolves.toBe('$date today $end\n')
  })

  it('authorizes in the IPC window scope and serves outside that async context', async () => {
    const surferAssetsPath = await createSurferAssets()
    const projectRoot = await createTempDir('ecos-wave-scoped-project-')
    const waveform = join(projectRoot, 'trace.vcd')
    await writeFile(waveform, '$date today $end\n')
    const projectScopeProvider = new ProjectScopeService()
    await runWithWindowScope(17, async () => {
      await projectScopeProvider.registerProjectRoot(projectRoot)
    })
    const harness = createProtocolHarness()
    const service = new SurferProtocolService({
      projectScopeProvider,
      surferAssetsPath,
    })

    service.register(harness.protocol)
    const waveformUrl = await runWithWindowScope(17, async () => {
      return await service.authorizeWaveform(waveform)
    })
    const response = await harness.request(waveformUrl, { method: 'HEAD' })

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Length')).toBe(
      String('$date today $end\n'.length),
    )
  })

  it('resolves Resource Manager and development Surfer asset locations', () => {
    expect(
      resolveSurferAssetsPath({
        env: { ECOS_SURFER_ASSETS_PATH: '/data/ecos/tools/surfer/0.4.0' },
        isPackaged: true,
        resourcesPath: '/opt/ecos/resources',
      }),
    ).toBe('/data/ecos/tools/surfer/0.4.0')
    expect(
      resolveSurferAssetsPath({
        isPackaged: true,
        resourcesPath: '/opt/ecos/resources',
      }),
    ).not.toBe('/opt/ecos/resources/surfer')
    expect(
      resolveSurferAssetsPath({
        appPath: '/repo/ecos/gui/apps/desktop-electron',
        isPackaged: false,
      }),
    ).toBe('/repo/ecos/gui/apps/desktop-electron/resources/surfer')
  })
})
