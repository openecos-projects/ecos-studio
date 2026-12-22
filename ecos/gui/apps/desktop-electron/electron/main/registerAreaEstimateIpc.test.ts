import { dialog } from 'electron'
import { TimingEstimateService } from '../services/timingEstimateService'
import { expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { registerAreaEstimateIpc } from './registerAreaEstimateIpc'
import { AreaEstimateService } from '../services/areaEstimateService'

vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn(async () => ({ canceled: true })) },
}))

it('binds the project to the sender, disallows renderer-picked paths and cancels by window', async () => {
  const api = new AreaEstimateService({
    executable: () => '/unused',
    environment: () => ({}),
  })
  const handlers = new Map<
    string,
    Parameters<Parameters<typeof registerAreaEstimateIpc>[0]>[1]
  >()
  const discover = vi.fn(async () => ({ projectRoot: '/project' }))
  registerAreaEstimateIpc(
    (channel, handler) => handlers.set(channel, handler),
    api,
    (id) => (id === 3 ? '/w' : undefined),
    discover,
  )
  const invoke = async (channel: string, ...args: unknown[]) =>
    handlers.get('areaEstimate:' + channel)!(
      { sender: { id: 3 } } as IpcMainInvokeEvent,
      ...args,
    )
  await expect(
    invoke('run', { targetProfile: 'free', workspacePath: '/other' }),
  ).rejects.toThrow('当前窗口')
  expect(discover).not.toHaveBeenCalled()
  await expect(invoke('pickFiles', ['/other'])).rejects.toThrow('参数')
  await expect(invoke('pickFiles')).resolves.toEqual([])
  const cancel = vi.spyOn(api, 'cancel')
  await invoke('cancel')
  expect(cancel).toHaveBeenCalledWith(3)
})

it('authorizes a picked directory for one sender and wires all timing operations', async () => {
  const runtime = { executable: () => '/unused', environment: () => ({}) }
  const timing = new TimingEstimateService(runtime)
  const handlers = new Map<
    string,
    Parameters<Parameters<typeof registerAreaEstimateIpc>[0]>[1]
  >()
  registerAreaEstimateIpc(
    (channel, fn) => handlers.set(channel, fn),
    new AreaEstimateService(runtime),
    () => undefined,
    async () => null,
    timing,
  )
  const sender = { id: 4 }
  const invoke = async (channel: string, ...args: unknown[]) =>
    handlers.get(channel)!({ sender } as IpcMainInvokeEvent, ...args)
  vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({
    canceled: false,
    filePaths: [process.cwd()],
  })
  const workspacePath = await invoke('areaEstimate:pickDirectory')
  const input = { workspacePath, targetProfile: 'free' }
  const cancel = vi.spyOn(timing, 'cancel')
  await invoke('timingEstimate:cancel')
  expect(cancel).toHaveBeenCalledWith(4)
  await expect(
    invoke('timingEstimate:whatIf', {
      targetProfile: 'free',
      snapshotId: 'a'.repeat(36),
    }),
  ).rejects.toThrow('快照')
  await expect(
    invoke('timingEstimate:run', { ...input, workspacePath: '/other' }),
  ).rejects.toThrow('当前窗口')
  await expect(
    handlers.get('timingEstimate:run')!(
      { sender: { id: 5 } } as IpcMainInvokeEvent,
      input,
    ),
  ).rejects.toThrow('当前窗口')
  const stop = new Error('authorized')
  vi.spyOn(timing, 'run').mockImplementation(async (id, request, resolve) => {
    expect(id).toBe(4)
    expect(request).toEqual(input)
    expect(await resolve(process.cwd())).toBe(process.cwd())
    throw stop
  })
  await expect(invoke('timingEstimate:run', input)).rejects.toBe(stop)
})

it('authorizes project-management read roots directly without picking a directory and persists project core_util', async () => {
  const runtime = { executable: () => '/unused', environment: () => ({}) }
  const area = new AreaEstimateService(runtime)
  const timing = new TimingEstimateService(runtime)
  const handlers = new Map<
    string,
    Parameters<Parameters<typeof registerAreaEstimateIpc>[0]>[1]
  >()
  const authorizeProject = vi.fn(async (path: string) => {
    if (path === '/projects/alu') return '/projects/alu'
    throw new Error('denied')
  })
  const applyProjectCoreUtil = vi.fn(async () => undefined)
  registerAreaEstimateIpc(
    (channel, fn) => handlers.set(channel, fn),
    area,
    () => undefined,
    async (path) =>
      path === '/projects/alu/ws_0001' ? { projectRoot: '/projects/alu' } : null,
    timing,
    { authorizeProject, applyProjectCoreUtil },
  )
  const event = { sender: { id: 9 } } as IpcMainInvokeEvent
  const invoke = async (channel: string, ...args: unknown[]) =>
    handlers.get(channel)!(event, ...args)

  const stop = new Error('authorized-project')
  vi.spyOn(timing, 'run').mockImplementation(async (_id, _request, resolve) => {
    expect(await resolve('/projects/alu')).toBe('/projects/alu')
    expect(await resolve('/projects/alu/ws_0001')).toBe('/projects/alu')
    throw stop
  })
  await expect(
    invoke('timingEstimate:run', {
      workspacePath: '/projects/alu',
      targetProfile: 'free',
    }),
  ).rejects.toBe(stop)

  await expect(
    invoke('areaEstimate:applyProjectCoreUtil', {
      projectRoot: '/projects/other',
      coreUtil: 0.55,
    }),
  ).rejects.toThrow(/授权/)
  await expect(
    invoke('areaEstimate:applyProjectCoreUtil', {
      projectRoot: '/projects/alu',
      coreUtil: 1.5,
    }),
  ).rejects.toThrow(/core_util/)

  await expect(
    invoke('areaEstimate:applyProjectCoreUtil', {
      projectRoot: '/projects/alu',
      coreUtil: 0.523456,
    }),
  ).resolves.toEqual({ projectRoot: '/projects/alu', coreUtil: 0.5235 })
  expect(applyProjectCoreUtil).toHaveBeenCalledWith(event, '/projects/alu', 0.5235)
})
