import { realpath, stat } from 'node:fs/promises'
import { dialog, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { desktopApiIpcChannels as channels } from '@ecos-studio/shared'
import type { AreaEstimateService } from '../services/areaEstimateService'
import type { TimingEstimateService } from '../services/timingEstimateService'
import { readAreaFiles } from '../services/areaEstimateCli'

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

export function registerAreaEstimateIpc(
  handle: (channel: string, handler: Handler) => void,
  service: AreaEstimateService | undefined,
  activePath: (id: number) => string | undefined,
  discover: (path: string) => Promise<{ projectRoot: string } | null>,
  timing?: TimingEstimateService,
) {
  const picked = new WeakMap<WebContents, string>()
  function register(
    channel: string,
    arity: number,
    api: AreaEstimateService | TimingEstimateService | undefined,
    invoke: (
      api: AreaEstimateService | TimingEstimateService,
      sender: WebContents,
      input: unknown,
    ) => unknown,
  ) {
    handle(channel, ({ sender }, ...args) => {
      if (!api || args.length !== arity) throw Error('RTL 评估服务不可用或参数不正确')
      return invoke(api, sender, args[0])
    })
  }
  for (const [api, run, whatIf, cancel] of [
    [
      service,
      channels.areaEstimateRun,
      channels.areaEstimateWhatIf,
      channels.areaEstimateCancel,
    ],
    [
      timing,
      channels.timingEstimateRun,
      channels.timingEstimateWhatIf,
      channels.timingEstimateCancel,
    ],
  ] as const) {
    register(run, 1, api, (estimator, sender, input) =>
      estimator.run(sender.id, input, async (path) => {
        if (path === picked.get(sender)) {
          if (
            (await realpath(path)) !== path ||
            !(await stat(path)).isDirectory() ||
            path !== picked.get(sender)
          )
            throw Error('目录已改变，请重新选择。')
          return path
        }
        if (path !== activePath(sender.id)) throw Error('请选择当前窗口已打开的工作区。')
        const project = await discover(path)
        if (path !== activePath(sender.id)) throw Error('工作区已切换，请重新预估。')
        return project?.projectRoot ?? path
      }),
    )
    register(whatIf, 1, api, (estimator, sender, input) =>
      estimator.whatIf(sender.id, input),
    )
    register(cancel, 0, api, (estimator, sender) => estimator.cancel(sender.id))
  }
  register(channels.areaEstimatePickDirectory, 0, service, async (_, sender) => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory'] })
    if (result.canceled || !result.filePaths.length) return null
    const path = await realpath(result.filePaths[0])
    if (!(await stat(path)).isDirectory()) throw Error('请选择 RTL 项目目录')
    picked.set(sender, path)
    return path
  })
  register(channels.areaEstimatePickFiles, 0, service, async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Verilog / SystemVerilog', extensions: ['v', 'sv'] }],
    })
    return result.canceled ? [] : readAreaFiles(result.filePaths)
  })
}
