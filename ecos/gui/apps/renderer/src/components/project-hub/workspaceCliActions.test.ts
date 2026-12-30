import { beforeEach, expect, it, vi } from 'vitest'
import { useWorkspaceLifecycle } from '@/composables/useWorkspaceLifecycle'
import * as actions from './workspaceCliActions'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  open: vi.fn(),
  close: vi.fn(),
  refresh: vi.fn(),
  saveFile: vi.fn(),
  mutate: vi.fn(),
  refreshConfig: vi.fn(),
}))
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    productCommands: { execute: mocks.execute },
    runtime: {
      workspace: {
        open: mocks.open,
        close: mocks.close,
        refreshConfig: mocks.refreshConfig,
      },
    },
    dialog: { saveFile: mocks.saveFile },
    projectManifest: { mutate: mocks.mutate },
  }),
}))
vi.mock('@/stores/backgroundOperationStore', () => ({
  useBackgroundOperationStore: () => ({ refresh: mocks.refresh }),
}))
const lifecycle = useWorkspaceLifecycle()
beforeEach(() => {
  vi.resetAllMocks()
  lifecycle.closeSession()
  mocks.open.mockResolvedValue({ workspaceHandle: 'temporary', workspaceRevision: 3 })
  mocks.execute.mockResolvedValue({ workspaceRevision: 4 })
})
it('starts bounded and single-step operations with the temporary revision, then refreshes background operations', async () => {
  await actions.runProjectHubWorkspaceFlow('/target', { resume: true, toStep: 'drc' })
  await actions.runProjectHubWorkspaceStep('/target', { step: 'placement', force: true })
  expect(mocks.open).toHaveBeenCalledWith({ directory: '/target', designTool: 'backend' })
  const common = {
    workspaceHandle: 'temporary',
    expectedWorkspaceRevision: 3,
    idempotencyKey: expect.any(String),
  }
  expect(mocks.execute.mock.calls.map(([r]) => r)).toEqual([
    { command: 'workspace.run', payload: { ...common, resume: true, toStep: 'drc' } },
    {
      command: 'workspace.runStep',
      payload: { ...common, step: 'placement', rerun: true },
    },
  ])
  expect(mocks.close).toHaveBeenCalledTimes(2)
  expect(mocks.refresh).toHaveBeenCalledTimes(2)
})
it('keeps the active handle open and advances its revision across reset and refresh', async () => {
  const session = lifecycle.beginSession({
    projectRoot: '/target/',
    workspaceId: 'active',
    workspaceRevision: 2,
  })
  lifecycle.activateSession(session.sessionId)
  await actions.resetProjectHubWorkspaceFlow('/target')
  expect(mocks.execute).toHaveBeenCalledExactlyOnceWith({
    command: 'workspace.reset',
    payload: { workspaceHandle: 'active', expectedWorkspaceRevision: 2 },
  })
  mocks.refreshConfig.mockResolvedValue({ workspaceRevision: 5 })
  await actions.refreshProjectHubWorkspaceConfig('/target')
  expect(mocks.refreshConfig).toHaveBeenCalledWith({
    designTool: 'backend',
    workspaceHandle: 'active',
    expectedWorkspaceRevision: 4,
  })
  expect(lifecycle.session.value.workspaceRevision).toBe(5)
  expect(mocks.close).not.toHaveBeenCalled()
})
it('does not release a reused handle owned outside Project Hub', async () => {
  mocks.open.mockResolvedValueOnce({
    workspaceHandle: 'borrowed',
    workspaceRevision: 1,
    reused: true,
  })
  await actions.resetProjectHubWorkspaceFlow('/target')
  expect(mocks.close).not.toHaveBeenCalled()
})
it('releases temporary handles on command failure and invalid revisions', async () => {
  mocks.open.mockResolvedValueOnce({ workspaceHandle: 'temp', workspaceRevision: 1 })
  mocks.execute.mockRejectedValueOnce(Error('failed'))
  await expect(actions.resetProjectHubWorkspaceFlow('/target')).rejects.toThrow('failed')
  mocks.open.mockResolvedValueOnce({ workspaceHandle: 'temp' })
  await expect(actions.resetProjectHubWorkspaceFlow('/target')).rejects.toThrow(
    'revision',
  )
  expect(mocks.close).toHaveBeenCalledTimes(2)
})
it('opens a handle only after a destination is chosen for signoff', async () => {
  expect(await actions.exportProjectHubWorkspaceSignoff('/target', 'ws')).toBe(false)
  expect(mocks.execute).not.toHaveBeenCalled()
  mocks.saveFile.mockResolvedValue('/archive.tgz')
  await actions.exportProjectHubWorkspaceSignoff('/target', 'ws')
  expect(mocks.saveFile).toHaveBeenCalledWith({
    defaultPath: 'ws_signoff_package.tar.gz',
    filters: [{ name: 'Signoff Archive', extensions: ['tar.gz', 'tgz'] }],
  })
  expect(mocks.execute).toHaveBeenLastCalledWith({
    command: 'workspace.exportSignoff',
    payload: { workspaceHandle: 'temporary', outputPath: '/archive.tgz' },
  })
  expect(mocks.close).toHaveBeenCalledOnce()
})
it('archives the requested project manifest entry', async () => {
  mocks.mutate.mockResolvedValue({ manifest: {} })
  await actions.archiveProjectHubWorkspace('/project', 'target')
  expect(mocks.mutate).toHaveBeenCalledWith({
    projectRoot: '/project',
    mutation: { type: 'archive-workspace', workspaceId: 'target' },
  })
})

it('keeps revision updates scoped to the session that dispatched the action', async () => {
  const initial = lifecycle.beginSession({
    workspaceId: 'active',
    projectRoot: '/target',
    workspaceRevision: 2,
  })
  lifecycle.activateSession(initial.sessionId)
  mocks.execute.mockImplementation(async () => {
    const next = lifecycle.beginSession({
      workspaceId: 'new',
      projectRoot: '/other',
      workspaceRevision: 1,
    })
    lifecycle.activateSession(next.sessionId)
    return { workspaceRevision: 3 }
  })
  await actions.resetProjectHubWorkspaceFlow('/target')
  expect(lifecycle.session.value.workspaceRevision).toBe(1)
  expect(mocks.close).not.toHaveBeenCalled()
})
