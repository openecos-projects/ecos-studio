import { dialog, type IpcMainInvokeEvent } from 'electron'
import { desktopApiIpcChannels as c } from '@ecos-studio/shared'
import { expect, it, vi } from 'vitest'
import {
  registerAiWorkspaceIpc,
  type AiWorkspaceServices,
} from './registerAiWorkspaceIpc'
vi.mock('electron', () => ({ dialog: { showOpenDialog: vi.fn() } }))
function setup() {
  const handlers = new Map<
    string,
    (event: IpcMainInvokeEvent, input: unknown) => unknown
  >()
  const services = {
    policy: vi.fn(async () => 'candidate'),
    authorize: vi.fn(),
    defaultPdk: vi.fn(async () => undefined),
    studio: { generateDraft: vi.fn() },
    closure: { launch: vi.fn() },
  } as unknown as AiWorkspaceServices
  registerAiWorkspaceIpc((channel, handler) => handlers.set(channel, handler), services)
  const sender = {}
  const call = async (channel: string, input: unknown, from = sender) =>
    handlers.get(channel)!({ sender: from } as IpcMainInvokeEvent, input)
  return { call, services, handlers }
}
it('scopes native selections to the requesting window and honors cancellation', async () => {
  const { call, handlers } = setup()
  expect(handlers.size).toBe(10)
  vi.mocked(dialog.showOpenDialog)
    .mockResolvedValueOnce({ canceled: false, filePaths: ['/local/src'] })
    .mockResolvedValueOnce({ canceled: true, filePaths: [] })
  expect(await call(c.aiWorkspacePickLocalRtl, { kind: 'directory' })).toEqual({
    canceled: false,
    paths: ['/local/src'],
  })
  expect(await call(c.aiWorkspacePickLocalRtl, { kind: 'target' })).toEqual({
    canceled: true,
    paths: [],
  })
  await expect(
    call(c.aiWorkspaceInspectLocalRtl, { sourcePaths: ['/local/src'] }, {}),
  ).rejects.toThrow(/Choose/)
  await expect(
    call(c.aiWorkspaceCreateProjectFromIntake, {
      sourcePaths: ['/local/src'],
      targetDirectory: '/tmp',
    }),
  ).rejects.toThrow(/destination/)
})
it('fails closed on malformed picks, unauthorized apply and policy escalation', async () => {
  const { call, services } = setup()
  await expect(call(c.aiWorkspacePickLocalRtl, { kind: 'secret' })).rejects.toThrow(
    /picker/,
  )
  await expect(
    call(c.aiWorkspaceApplyDraft, { projectRoot: '/tmp', files: [] }),
  ).rejects.toThrow(/Unauthorized/)
  await expect(
    call(c.aiWorkspaceLaunchAutoClosure, { policy: 'workspace-write' }),
  ).rejects.toThrow(/policy/)
  await expect(
    call(c.aiWorkspaceSelectBaseline, { workspaceId: 'victim' }),
  ).rejects.toThrow(/workspace-write/)
  expect(services.closure.launch).not.toHaveBeenCalled()
})

it('requires a window-specific target grant for draft project creation', async () => {
  const { call } = setup()
  vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({
    canceled: false,
    filePaths: ['/tmp'],
  })
  await call(c.aiWorkspacePickLocalRtl, { kind: 'target' })
  await expect(
    call(c.aiWorkspaceApplyDraft, { projectRoot: '/tmp', newProject: {} }, {}),
  ).rejects.toThrow(/destination/)
  await expect(
    call(c.aiWorkspaceApplyDraft, { projectRoot: '/tmp', newProject: {}, files: [] }),
  ).rejects.toThrow(/file count/)
})
