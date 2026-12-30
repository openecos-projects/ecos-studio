import { normalizeLocalPath } from '@ecos-studio/shared'
import { CMDEnum } from '@/api/type'
import {
  refreshConfigApi,
  resetFlowApi,
  startFlowOperationApi,
  startStepOperationApi,
} from '@/api/flow'
import { mutateProjectManifest } from '@/api/projectManifest'
import {
  beginWorkspaceOpen,
  claimWorkspaceHandle,
  finishWorkspaceOpen,
} from '@/composables/pendingWorkspaceHandles'
import { useWorkspaceLifecycle } from '@/composables/useWorkspaceLifecycle'
import { getDesktopApi } from '@/platform/desktop'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'

interface Handle {
  workspaceHandle: string
  workspaceRevision: number
}
export interface FlowOptions {
  rerun?: boolean
  resume?: boolean
  fromStep?: string
  toStep?: string
}
export interface StepOptions {
  step: string
  force?: boolean
}
export interface ForkOptions {
  target: string
  fromStep: string
  toStep?: string
}
export type RunOptions = FlowOptions | StepOptions

export async function withWorkspaceHandle<T extends { workspaceRevision?: number }>(
  directory: string,
  fn: (handle: Handle) => Promise<T>,
) {
  const lifecycle = useWorkspaceLifecycle()
  const session = lifecycle.session.value
  const valid = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  async function execute(handle: Handle) {
    const result = await fn(handle)
    const current = lifecycle.session.value
    if (
      current.state === 'active' &&
      current.sessionId === session.sessionId &&
      current.workspaceId === handle.workspaceHandle &&
      valid(result.workspaceRevision) &&
      result.workspaceRevision > (current.workspaceRevision ?? -1)
    )
      lifecycle.updateWorkspaceRevision(result.workspaceRevision, current.sessionId)
    return result
  }
  if (
    session.state === 'active' &&
    session.workspaceId &&
    normalizeLocalPath(session.projectRoot) === normalizeLocalPath(directory) &&
    valid(session.workspaceRevision)
  )
    return execute({
      workspaceHandle: session.workspaceId,
      workspaceRevision: session.workspaceRevision,
    })
  const pending = beginWorkspaceOpen(directory, 'backend')
  try {
    const result = await getDesktopApi().runtime.workspace.open({
      designTool: 'backend',
      directory,
    })
    const { workspaceHandle } = result
    if (!workspaceHandle) throw new Error('Missing workspace handle')
    claimWorkspaceHandle(pending, workspaceHandle, !result.reused)
    if (!valid(result.workspaceRevision)) throw new Error('Missing workspace revision')
    return await execute({ workspaceHandle, workspaceRevision: result.workspaceRevision })
  } finally {
    await finishWorkspaceOpen(pending)
  }
}

function operationRequest({ workspaceHandle, workspaceRevision }: Handle) {
  return {
    workspaceHandle,
    expectedWorkspaceRevision: workspaceRevision,
    idempotencyKey: crypto.randomUUID(),
  }
}

export async function runProjectHubWorkspaceFlow(path: string, options: FlowOptions) {
  await withWorkspaceHandle(path, (handle) =>
    startFlowOperationApi({ ...operationRequest(handle), ...options }),
  )
  await useBackgroundOperationStore().refresh()
}
export async function runProjectHubWorkspaceStep(
  path: string,
  { step, force }: StepOptions,
) {
  await withWorkspaceHandle(path, (handle) =>
    startStepOperationApi({ ...operationRequest(handle), step, rerun: Boolean(force) }),
  )
  await useBackgroundOperationStore().refresh()
}
export function resetProjectHubWorkspaceFlow(directory: string) {
  return withWorkspaceHandle(
    directory,
    async (handle) =>
      (await resetFlowApi({ cmd: CMDEnum.reset_flow, data: { directory, ...handle } }))
        .data,
  )
}
export function refreshProjectHubWorkspaceConfig(directory: string) {
  return withWorkspaceHandle(
    directory,
    async (handle) =>
      (
        await refreshConfigApi({
          cmd: CMDEnum.refresh_config,
          data: { directory, ...handle },
        })
      ).data,
  )
}
export async function exportProjectHubWorkspaceSignoff(
  path: string,
  workspaceId: string,
) {
  const api = getDesktopApi()
  const outputPath = await api.dialog.saveFile({
    defaultPath: workspaceId + '_signoff_package.tar.gz',
    filters: [{ name: 'Signoff Archive', extensions: ['tar.gz', 'tgz'] }],
  })
  if (!outputPath) return false
  await withWorkspaceHandle(path, async ({ workspaceHandle }) => {
    await api.productCommands.execute({
      command: 'workspace.exportSignoff',
      payload: { workspaceHandle, outputPath },
    })
    return {}
  })
  return true
}
export function archiveProjectHubWorkspace(projectRoot: string, workspaceId: string) {
  return mutateProjectManifest(projectRoot, { type: 'archive-workspace', workspaceId })
}

export function buildProjectHubCliPreview(
  workspace: string,
  options: RunOptions | ForkOptions,
) {
  const args =
    'target' in options
      ? ['ecc', 'workspace', 'fork', workspace, options.target]
      : ['ecc', 'run', '--workspace', workspace]
  if ('step' in options) {
    if (options.step) args.push('--only', options.step)
    if (options.force) args.push('--force')
  } else {
    if ('resume' in options && options.resume) args.push('--resume')
    if (options.fromStep) args.push('--from', options.fromStep)
    if (options.toStep) args.push('--to', options.toStep)
  }
  return args
    .map((arg) =>
      /^[a-zA-Z0-9_.-]+$/.test(arg) ? arg : "'" + arg.replace(/'/g, "'\\''") + "'",
    )
    .join(' ')
}
