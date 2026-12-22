import { realpath, stat } from 'node:fs/promises'
import { dialog, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { desktopApiIpcChannels as channels } from '@ecos-studio/shared'
import type { AreaEstimateService } from '../services/areaEstimateService'
import type { TimingEstimateService } from '../services/timingEstimateService'
import { readAreaFiles } from '../services/areaEstimateCli'

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

export interface AreaEstimateProjectAccess {
  authorizeProject(path: string): Promise<string>
  applyProjectCoreUtil?(
    event: IpcMainInvokeEvent,
    projectRoot: string,
    coreUtil: number,
  ): Promise<void>
}

export function registerAreaEstimateIpc(
  handle: (channel: string, handler: Handler) => void,
  service: AreaEstimateService | undefined,
  activePath: (id: number) => string | undefined,
  discover: (path: string) => Promise<{ projectRoot: string } | null>,
  timing?: TimingEstimateService,
  projectAccess?: AreaEstimateProjectAccess,
) {
  const picked = new WeakMap<WebContents, string>()
  async function resolveAuthorizedProject(
    sender: WebContents,
    path: string,
  ): Promise<string> {
    if (path === picked.get(sender)) {
      if (
        (await realpath(path)) !== path ||
        !(await stat(path)).isDirectory() ||
        path !== picked.get(sender)
      )
        throw Error('目录已改变，请重新选择。')
      return path
    }
    if (path === activePath(sender.id)) {
      const project = await discover(path)
      if (path !== activePath(sender.id)) throw Error('工作区已切换，请重新预估。')
      return project?.projectRoot ?? path
    }
    if (projectAccess) {
      try {
        return await projectAccess.authorizeProject(path)
      } catch {
        const project = await discover(path).catch(() => null)
        if (project?.projectRoot) {
          try {
            return await projectAccess.authorizeProject(project.projectRoot)
          } catch {
            // Fall through to the standard unauthorized error.
          }
        }
      }
    }
    throw Error('请选择当前窗口已打开的工作区。')
  }
  function register(
    channel: string,
    arity: number,
    api: AreaEstimateService | TimingEstimateService | undefined,
    invoke: (
      api: AreaEstimateService | TimingEstimateService,
      sender: WebContents,
      input: unknown,
      event: IpcMainInvokeEvent,
    ) => unknown,
  ) {
    handle(channel, (event, ...args) => {
      if (!api || args.length !== arity) throw Error('RTL 评估服务不可用或参数不正确')
      return invoke(api, event.sender, args[0], event)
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
      estimator.run(sender.id, input, (path) => resolveAuthorizedProject(sender, path)),
    )
    register(whatIf, 1, api, (estimator, sender, input) =>
      estimator.whatIf(sender.id, input),
    )
    register(cancel, 0, api, (estimator, sender) => estimator.cancel(sender.id))
  }
  register(
    channels.areaEstimateApplyProjectCoreUtil,
    1,
    service,
    async (_, sender, input, event) => {
      if (
        !projectAccess?.applyProjectCoreUtil ||
        !input ||
        typeof input !== 'object' ||
        Array.isArray(input)
      ) {
        throw Error('项目默认配置写入不可用或参数不正确')
      }
      const record = input as { projectRoot?: unknown; coreUtil?: unknown }
      const rawRoot =
        typeof record.projectRoot === 'string' ? record.projectRoot.trim() : ''
      const coreUtil = record.coreUtil
      if (
        !rawRoot ||
        typeof coreUtil !== 'number' ||
        !Number.isFinite(coreUtil) ||
        coreUtil <= 0 ||
        coreUtil > 1
      ) {
        throw Error('core_util 参数必须在 (0, 1] 范围内')
      }
      let authorizedRoot: string
      try {
        authorizedRoot = await projectAccess.authorizeProject(rawRoot)
      } catch {
        const active = activePath(sender.id)
        if (!active || active !== rawRoot) {
          throw Error('请选择当前窗口已授权的项目。')
        }
        const project = await discover(active)
        if (!project?.projectRoot) throw Error('未找到当前工作区所属的项目目录。')
        authorizedRoot = await projectAccess.authorizeProject(project.projectRoot)
      }
      const rounded = Number(coreUtil.toFixed(4))
      await projectAccess.applyProjectCoreUtil(event, authorizedRoot, rounded)
      return { projectRoot: authorizedRoot, coreUtil: rounded }
    },
  )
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
