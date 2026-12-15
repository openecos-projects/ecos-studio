import { describe, expect, it, vi } from 'vitest'
import { ECC_FLOW_STEPS, type DesktopApi } from '@ecos-studio/shared'
import type { WorkspaceConfig } from '@/types'
import { createProgrammaticQuickStart } from './quickStartProgrammatic'
import { mutateProjectManifest } from '@/api/projectManifest'
import { runQuickStartFlow } from './quickStartFlow'

vi.mock('@/utils/projectHistory', () => ({ rememberProjectHistoryEntry: vi.fn() }))
vi.mock('@/api/projectManifest', () => ({ mutateProjectManifest: vi.fn() }))
vi.mock('./quickStartFlow', () => ({ runQuickStartFlow: vi.fn() }))

const installedPdk = {
  id: 'pdk:ics55',
  type: 'pdk',
  path: '/resources/ics55',
  installed_version: '2.0.0',
  status: 'installed',
  health: { status: 'ok' },
}
const installedMpc = {
  id: 'mpc:mpc-frame',
  type: 'mpc',
  path: '/resources/frame',
  display_name: 'MPC Frame',
  installed_version: '0.1.0',
  status: 'installed',
  health: { status: 'ok', managed: true },
}

function fixture() {
  const files = new Map<string, string>()
  const attempts = new Map<string, string>()
  const api = {
    app: {
      getVersions: vi.fn(async () => ({ gui: '1.0.0' })),
      getQuickStartRoot: vi.fn(async () => '/runs'),
      prepareQuickStartProject: vi.fn(async (name: string, token: string) => {
        const path = `/runs/${name}`
        if (attempts.has(path)) throw new Error('Project already exists')
        attempts.set(path, token)
        return path
      }),
      cleanupQuickStartProject: vi.fn(
        async (path: string, token: string) =>
          attempts.get(path) === token && attempts.delete(path),
      ),
      finalizeQuickStartProject: vi.fn(async () => undefined),
      getQuickStartResources: vi.fn(async () => ({
        design: { id: 'example:gcd', path: '/builtins/gcd.v', version: '1.0.0' },
        pdk: null,
      })),
    },
    resources: {
      list: vi.fn(async () => ({ resources: [installedPdk, installedMpc] })),
      get: vi.fn(async () => installedPdk),
      readMpcSpec: vi.fn(async () => ({
        spec: {
          number: 1,
          designs: [{ design_name: 'frame', core_template: { minimum_area: 10 } }],
        },
      })),
    },
    workspace: {
      pathExists: vi.fn(
        async (path: string) =>
          path === '/builtins/gcd.v' || path === '/runs/gcd' || attempts.has(path),
      ),
      registerProjectRoot: vi.fn(async () => undefined),
      readOptionalProjectTextFile: vi.fn(async (path: string) => files.get(path)),
      writeProjectTextFile: vi.fn(async (path: string, content: string) => {
        files.set(path, content)
      }),
    },
  }
  const actions = {
    api: api as unknown as DesktopApi,
    router: { push: vi.fn(async () => undefined) },
    t: (key: string) => key,
    newProject: vi.fn(
      async (_config: WorkspaceConfig, _options: { shouldActivate: () => boolean }) =>
        true,
    ),
    isOwnerStillActive: () => true,
    workspaceCreationError: () => 'Workspace creation failed',
    syncProjectManagedWorkspace: vi.fn(async () => undefined),
    openWorkspaceAgent: vi.fn(),
    workspaceHandle: () => 'workspace-handle',
    startFlow: vi.fn(async () => null),
  }
  vi.mocked(mutateProjectManifest)
    .mockReset()
    .mockImplementation(async (_root, mutation) => {
      if (mutation.type !== 'create') throw new Error('Unexpected project mutation')
      return {
        project_id: 'proj_gcd_uuid',
        mpc: { ...mutation.mpc, display_name: 'Persisted MPC Frame' },
      } as Awaited<ReturnType<typeof mutateProjectManifest>>
    })
  vi.mocked(runQuickStartFlow)
    .mockReset()
    .mockImplementation(async ({ workspacePath, onStarted }) => {
      await onStarted({ operationId: 'operation' } as Parameters<typeof onStarted>[0])
      return { workspacePath, operationId: 'operation', state: 'succeeded' }
    })
  return { api, actions, files, run: createProgrammaticQuickStart(actions) }
}

describe('programmatic Quick Start', () => {
  it('creates the managed project and workspace, records snapshots, and starts the flow', async () => {
    const { api, actions, files, run } = fixture()
    const events = vi.fn()
    await expect(run(events)).resolves.toMatchObject({ state: 'succeeded' })
    expect(actions.router.push).toHaveBeenNthCalledWith(1, {
      path: '/projects',
      query: { quickStart: '1' },
    })
    expect(api.app.prepareQuickStartProject).toHaveBeenCalledWith(
      'gcd_2',
      expect.any(String),
    )
    expect(mutateProjectManifest).toHaveBeenCalledWith('/runs/gcd_2', {
      type: 'create',
      name: 'gcd_2',
      designName: 'gcd',
      projectType: 'backend',
      rtlImport: { verilog: ['/builtins/gcd.v'] },
      mpc: {
        resource_id: 'mpc:mpc-frame',
        display_name: 'MPC Frame',
        installed_version: '0.1.0',
        path: '/resources/frame',
        spec_path: '/resources/frame/spec/spec.json.in',
        design: { index: 0, design_name: 'frame' },
        core_template: { minimum_area: 10 },
      },
    })
    expect(api.workspace.registerProjectRoot).toHaveBeenCalledWith('/runs/gcd_2')
    const config = actions.newProject.mock.calls[0]![0]
    expect(config).toMatchObject({
      mpc: { display_name: 'Persisted MPC Frame' },
      parameters: {
        design: 'gcd',
        top_module: 'gcd',
        clock: 'clk',
        die_area_mode: 'utilization_margin',
        utilization: 0.3,
      },
      pdk_installation_id: 'pdk:ics55',
      pdk_requirement: { familyId: 'ics55', version: '2.0.0', manualConfig: null },
      flow_config: { start_step: 'Synthesis', end_step: 'Harden', steps: ECC_FLOW_STEPS },
      project_context: {
        project_id: 'proj_gcd_uuid',
        project_json_path: '/runs/gcd_2/project.json',
      },
    })
    expect(actions.syncProjectManagedWorkspace).toHaveBeenCalledWith(
      config,
      config.directory,
    )
    expect(actions.router.push).toHaveBeenNthCalledWith(2, {
      path: '/workspace/home',
      query: { projectRoot: '/runs/gcd_2', projectName: 'gcd_2' },
    })
    expect(actions.openWorkspaceAgent).toHaveBeenCalledWith(config.directory)
    expect(JSON.parse(files.get('/runs/gcd_2/quick_start_run.json')!)).toMatchObject({
      status: 'project_created',
    })
    expect(
      JSON.parse(files.get(`${config.directory}/quick_start_run.json`)!),
    ).toMatchObject({
      status: 'flow_running',
      snapshot: { workspace: config },
      flow: { operation_id: 'operation' },
    })
    expect(events).toHaveBeenCalledWith(
      expect.objectContaining({ stepId: 'run-flow', status: 'completed' }),
    )
  })

  it('stops at the next boundary while recording a workspace that already finished creating', async () => {
    const { actions, files, run } = fixture()
    const controller = new AbortController()
    let activeWorkspace = '/work/previous'
    actions.newProject.mockImplementationOnce(async (config, { shouldActivate }) => {
      expect(shouldActivate()).toBe(true)
      controller.abort()
      expect(shouldActivate()).toBe(false)
      if (shouldActivate()) activeWorkspace = config.directory
      return true
    })
    await expect(run(undefined, controller.signal)).rejects.toThrow(/aborted/i)
    expect(activeWorkspace).toBe('/work/previous')
    expect(actions.syncProjectManagedWorkspace).toHaveBeenCalledWith(
      expect.any(Object),
      '/runs/gcd_2/ws_0001',
    )
    expect(actions.router.push).toHaveBeenCalledTimes(1)
    expect(runQuickStartFlow).not.toHaveBeenCalled()
    expect(
      JSON.parse(files.get('/runs/gcd_2/ws_0001/quick_start_run.json')!),
    ).toMatchObject({ status: 'workspace_created' })
  })
})

it('validates the design, MPC snapshot, and abort signal before allocation', async () => {
  const { api, run } = fixture()
  api.workspace.pathExists.mockResolvedValueOnce(false)
  await expect(run()).rejects.toThrow('quickStartDesignFileUnavailable')
  api.resources.readMpcSpec.mockRejectedValueOnce(new Error('Invalid MPC spec'))
  await expect(run()).rejects.toThrow('Invalid MPC spec')

  const controller = new AbortController()
  api.resources.readMpcSpec.mockImplementationOnce(async () => {
    controller.abort()
    return {
      spec: {
        number: 1,
        designs: [{ design_name: 'frame', core_template: { minimum_area: 10 } }],
      },
    }
  })
  await expect(run(undefined, controller.signal)).rejects.toThrow(/aborted/i)
  expect(api.app.getQuickStartRoot).not.toHaveBeenCalled()
  expect(api.app.prepareQuickStartProject).not.toHaveBeenCalled()
})

it.each(['init failure', 'RTL import failure', 'abort'] as const)(
  'rolls back the owned project after %s and retries with gcd',
  async (failure) => {
    const { api, run } = fixture()
    api.workspace.pathExists.mockImplementation(
      async (path) => path === '/builtins/gcd.v',
    )
    const controller = new AbortController()
    vi.mocked(mutateProjectManifest).mockImplementationOnce(async () => {
      if (failure === 'abort') controller.abort()
      throw new Error(failure)
    })
    await expect(run(undefined, controller.signal)).rejects.toThrow(failure)
    const token = api.app.prepareQuickStartProject.mock.calls[0]?.[1]
    expect(api.app.cleanupQuickStartProject).toHaveBeenCalledWith('/runs/gcd', token)
    expect(api.app.finalizeQuickStartProject).not.toHaveBeenCalled()
    await expect(run()).resolves.toMatchObject({ state: 'succeeded' })
    expect(api.app.prepareQuickStartProject).toHaveBeenNthCalledWith(
      2,
      'gcd',
      expect.any(String),
    )
    expect(api.app.finalizeQuickStartProject).toHaveBeenCalledWith(
      '/runs/gcd',
      api.app.prepareQuickStartProject.mock.calls[1]?.[1],
    )
  },
)

it('passes the owner tab stop registration through to the ECC flow', async () => {
  const { run } = fixture()
  const registerStop = vi.fn()
  await run(undefined, undefined, undefined, registerStop)
  expect(runQuickStartFlow).toHaveBeenCalledWith(
    expect.objectContaining({ registerStop }),
  )
})

it('warns when Quick Start storage refuses to remove the pending project', async () => {
  const { api, run } = fixture()
  api.workspace.pathExists.mockImplementation(async (path) => path === '/builtins/gcd.v')
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    api.app.cleanupQuickStartProject.mockResolvedValueOnce(false)
    vi.mocked(mutateProjectManifest).mockRejectedValueOnce(new Error('Init failed'))
    await expect(run()).rejects.toThrow('Init failed')
    expect(warning).toHaveBeenCalledWith(
      expect.stringContaining('could not remove the pending directory'),
      '/runs/gcd',
    )
  } finally {
    warning.mockRestore()
  }
})
