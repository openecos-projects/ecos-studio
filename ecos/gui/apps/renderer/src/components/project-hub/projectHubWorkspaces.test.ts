import { expect, it, vi } from 'vitest'
import { CMDEnum } from '@/api/type'
import { createWorkspaceApi } from '@/api/workspace'
import { createProjectManifestDraft } from '@ecos-studio/shared'
import {
  buildProjectManagementProject,
  type ProjectWorkspace,
} from '@/utils/projectManagement'
import { createProjectHubFork } from './projectHubWorkspaces'

const desktop = vi.hoisted(() => ({
  settings: { set: vi.fn() },
  productCommands: { execute: vi.fn() },
}))
vi.mock('@/platform/desktop', () => ({ getDesktopApi: () => desktop }))

vi.mock('@/api/workspace', () => ({
  createWorkspaceApi: vi.fn(async () => ({ data: {} })),
}))

it.each([
  ['Floor', 'Harden', 'pre_floorplan', 'harden'],
  ['preFloorplan', 'harden', 'pre_floorplan', 'harden'],
  ['macro_placement', 'Floor', 'macro_placement', 'post_floorplan'],
])(
  'forks %s through %s with canonical ECC step IDs',
  async (from, endStep, expectedFrom, expectedThrough) => {
    const manifest = createProjectManifestDraft({
      rootPath: '/project',
      name: 'gcd',
      designName: 'gcd',
    })
    await createProjectHubFork(
      buildProjectManagementProject(null, manifest),
      { id: 'ws_active', endStep } as ProjectWorkspace,
      from,
      { id: 'snapshot', sets: [] },
    )
    expect(createWorkspaceApi).toHaveBeenLastCalledWith(
      expect.objectContaining({
        projectRoot: manifest.root_path,
        projectId: manifest.project_id,
        deriveFrom: { workspaceId: 'ws_active' },
        workspaceBindings: { inputs: {} },
        workspaceSpec: expect.objectContaining({
          flow: {
            flowId: 'rtl2gds',
            fromStepId: expectedFrom,
            throughStepId: expectedThrough,
          },
        }),
      }),
    )
  },
)

it.each([
  ['/resolved/snapshot', '/resolved/snapshot'],
  ['', '/project/snapshot'],
])(
  'awaits recent_projects persistence before completing a fork (returned directory %j)',
  async (directory, expectedPath) => {
    const manifest = createProjectManifestDraft({
      rootPath: '/project',
      name: 'gcd',
      designName: 'gcd',
    })
    vi.mocked(createWorkspaceApi).mockResolvedValueOnce({
      cmd: CMDEnum.create_workspace,
      response: 'success',
      message: [],
      data: { directory, creationId: 'fork-creation' },
    })
    let finishWrite!: () => void
    desktop.settings.set.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishWrite = resolve
      }),
    )
    desktop.productCommands.execute.mockClear()
    desktop.settings.set.mockClear()
    const fork = createProjectHubFork(
      buildProjectManagementProject(null, manifest),
      { id: 'ws_active', endStep: 'Harden' } as ProjectWorkspace,
      'Floor',
      { id: 'snapshot', sets: [] },
    )
    await vi.waitFor(() =>
      expect(desktop.settings.set).toHaveBeenCalledWith(
        'recent_projects',
        expect.arrayContaining([expect.objectContaining({ path: expectedPath })]),
      ),
    )
    expect(desktop.productCommands.execute).not.toHaveBeenCalled()
    finishWrite()
    await fork
    expect(desktop.productCommands.execute).toHaveBeenCalledExactlyOnceWith({
      command: 'workspace.completeCreation',
      payload: { creationId: 'fork-creation' },
    })
  },
)

it('uses an explicit through step when forking a bounded workspace', async () => {
  const manifest = createProjectManifestDraft({
    rootPath: '/project',
    name: 'gcd',
    designName: 'gcd',
  })
  await createProjectHubFork(
    buildProjectManagementProject(null, manifest),
    { id: 'source', endStep: 'Harden' } as ProjectWorkspace,
    'placement',
    { id: 'bounded', sets: [] },
    'drc',
  )
  expect(createWorkspaceApi).toHaveBeenLastCalledWith(
    expect.objectContaining({
      targetDirectory: '/project/bounded',
      workspaceSpec: expect.objectContaining({
        flow: { flowId: 'rtl2gds', fromStepId: 'placement', throughStepId: 'drc' },
      }),
    }),
  )
})
