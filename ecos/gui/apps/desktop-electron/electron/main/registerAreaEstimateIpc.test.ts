import { expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { registerAreaEstimateIpc } from './registerAreaEstimateIpc'
import { AreaEstimateService } from '../services/areaEstimateService'

vi.mock('electron', () => ({
  dialog: { showOpenDialog: async () => ({ canceled: true }) },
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
