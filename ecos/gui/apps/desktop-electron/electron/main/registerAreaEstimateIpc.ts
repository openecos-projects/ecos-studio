import { dialog, type IpcMainInvokeEvent } from 'electron'
import { desktopApiIpcChannels as channels } from '@ecos-studio/shared'
import type { AreaEstimateService } from '../services/areaEstimateService'
import { readAreaFiles } from '../services/areaEstimateCli'

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

export function registerAreaEstimateIpc(
  handle: (channel: string, handler: Handler) => void,
  service: AreaEstimateService | undefined,
  activePath: (id: number) => string | undefined,
  discover: (path: string) => Promise<{ projectRoot: string } | null>,
) {
  function register(
    channel: string,
    arity: number,
    invoke: (api: AreaEstimateService, id: number, input: unknown) => unknown,
  ) {
    handle(channel, ({ sender }, ...args) => {
      if (!service || args.length !== arity) throw Error('面积预估服务不可用或参数不正确')
      return invoke(service, sender.id, args[0])
    })
  }
  register(channels.areaEstimateRun, 1, (api, id, input) =>
    api.run(id, input, async (path) => {
      if (path !== activePath(id)) throw Error('请选择当前窗口已打开的工作区。')
      const project = await discover(path)
      if (path !== activePath(id)) throw Error('工作区已切换，请重新预估。')
      return project?.projectRoot ?? path
    }),
  )
  register(channels.areaEstimateWhatIf, 1, (api, id, input) => api.whatIf(id, input))
  register(channels.areaEstimateCancel, 0, (api, id) => api.cancel(id))
  register(channels.areaEstimatePickFiles, 0, async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Verilog / SystemVerilog', extensions: ['v', 'sv'] }],
    })
    return result.canceled ? [] : readAreaFiles(result.filePaths)
  })
}
