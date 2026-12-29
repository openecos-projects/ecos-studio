import { EccCliCommandError } from '../eccCli/cliProcess'
import { desktopText } from '../errorEnvelope'
import { redactSecrets } from '../copilot/copilotRedaction'
import { createPpaPreflight, type PpaPreflight } from '../ai/ppaPreflight'
import { validateStart } from './runnerValidation'
import { sha256 } from '../rtlPatch'
import { runIdFor } from './runnerIds'
import { setTimeout as delay } from 'node:timers/promises'
import { DesktopAgentPriorsLoader } from './agentPriorsLoader'
import {
  EccCliAdapter,
  type EccExecutionAdapter,
  type EccStep,
  type EccOutcome,
} from './eccExecutionAdapter'
import type { EccAgentTuningAdapter } from './eccAgentTuningAdapter'
import type { RunnerTask, RunnerTaskExecutor } from './runnerSessions'
import type { RunnerJob } from './runnerJobs'
import { autopilotExecutor } from './autopilotExecutor'
import { tuningExecutor } from './tuningExecutor'
import { checkPendingSettings } from './floorplanSettings'
import type { TuningParameters } from './tuningParameters'

export interface ExecutionOptions {
  assess?: PpaPreflight
  ecc?: EccExecutionAdapter
  agent?: EccAgentTuningAdapter
  priorsLoader?: Pick<DesktopAgentPriorsLoader, 'getActivePriors'>
  pollMs?: number
}
type StepInput = Omit<EccStep, 'projectRoot' | 'runId' | 'launched'> & {
  attachRunId?: string
}
export interface ExecutionContext extends RunnerTask {
  assess?: PpaPreflight
  job: RunnerJob
  ecc: EccExecutionAdapter
  tuningScope?: { source: string; parameters: TuningParameters }
  run(input: StepInput): Promise<EccOutcome>
}
async function executeStep(ctx: ExecutionContext, input: StepInput, pollMs: number) {
  const { job, ecc, signal, checkpoint, session } = ctx
  signal.throwIfAborted()
  const previous = job.outcomes[input.key]
  if (previous) return previous
  const record = job.autopilot ?? job.tuning!
  const recovering = !!job.step
  let step = job.step
  if (!step) {
    if (input.attach) {
      if (!input.attachRunId) throw Error('No active run to attach')
      step = job.step = {
        key: input.key,
        workspaceId: input.workspaceId,
        ...(input.sourceWorkspaceId
          ? { sourceWorkspaceId: input.sourceWorkspaceId }
          : {}),
        ...(input.fromStep ? { fromStep: input.fromStep } : {}),
        toStep: input.toStep,
        sets: [...input.sets],
        attach: true,
        projectRoot: session.projectRoot,
        runId: input.attachRunId,
        launched: true,
        ...(input.expectedRevision !== undefined
          ? { expectedRevision: input.expectedRevision }
          : {}),
      }
    } else {
      const { attachRunId: _attachRunId, ...rest } = input
      step = job.step = {
        ...rest,
        projectRoot: session.projectRoot,
        runId: runIdFor(session.sessionId, input.key),
      }
    }
  }
  if (step.key !== input.key) throw Error('Unexpected checkpoint')
  record.eccRunId = step.runId
  if (job.autopilot) job.autopilot.activeJobId = step.runId
  checkpoint('intent ' + step.key)
  let state = await ecc.inspect(step)
  if (!state && !step.launched && !step.attach) {
    // A detached CLI may still be registering after a crash. ECC also enforces unique run IDs.
    if (recovering) {
      await delay(pollMs, undefined, { signal })
      state = await ecc.inspect(step)
    }
    if (!state) {
      signal.throwIfAborted()
      await checkPendingSettings(ctx, step)
      signal.throwIfAborted()
      await ecc.prepare(step)
      signal.throwIfAborted()
      await ecc.launch(step)
      step.launched = true
      checkpoint('launched ' + step.key)
    }
  }
  const registration = Date.now() + 60000
  while (!state || state === 'running') {
    signal.throwIfAborted()
    if (!state && Date.now() > registration) throw Error('Missing ECC run receipt')
    await delay(pollMs, undefined, { signal })
    state = await ecc.inspect(step)
  }
  job.outcomes[input.key] = state
  delete job.step
  if (job.autopilot) job.autopilot.activeJobId = null
  checkpoint('observed ' + step.key)
  return state
}

export function safeOperationalErrorMessage(error: unknown, key?: string): string | null {
  const message = error instanceof Error ? error.message : ''
  if (!message) return null
  const reason = error instanceof EccCliCommandError ? (error.code ?? message) : message
  if (reason.includes('flow_range_invalid'))
    return 'ECC 流程范围无效，请检查工作区的流程步骤与跳过配置。'
  if (reason.includes('unsupported_tuning_setting'))
    return '待执行方案包含当前工具不支持的参数，请重新生成调优方案。'
  if (reason.includes('unsafe_floorplan_setting'))
    return '待执行方案与当前布图配置或拥塞证据不符，请重新生成调优方案。'
  if (reason.includes('missing_tuning_catalog'))
    return '当前 ECC 参数目录不可用，请检查 ECC 版本与工程配置。'
  if (reason.includes('no_supported_tuning_setting'))
    return '当前步骤范围没有可用的调参方案，请核对参数支持情况与最早生效步骤。'
  if (reason.includes('revision_conflict'))
    return '工作区版本已变化，请刷新工作区后重试。'
  if (reason.includes('workspace_busy') || /workspace busy/i.test(message))
    return '工作区正有其他 ECC 任务在运行，请等待完成或取消后重试。'
  if (
    message.includes('Invalid ECC workspace') ||
    message.includes('Workspace unavailable')
  )
    return '当前工作区不可用或已归档，请重新选择有效工作区。'
  if (message.includes('Invalid ECC process registry'))
    return 'ECC 工程进程登记状态异常，请先检查或清理工作区运行状态。'
  if (message.includes('Missing ECC revision'))
    return '未找到工作区版本快照，请重新打开该工作区后重试。'
  if (message.includes('Missing ECC run receipt'))
    return 'ECC 后台进程未在 60 秒内写入运行回执，请检查本机 ECC 环境与工作区日志。'
  if (message.includes('No active run to attach'))
    return '当前工作区没有正在运行的 ECC 任务可供接管，请改用「从当前进度续接」或「全新托管」。'
  if (message.includes('Project moved'))
    return '工程目录路径已变化或包含符号链接，请重新打开该工程。'
  if (message.includes('RTL selection too large'))
    return '所选 RTL 源码总大小超过 16 MB 预检上限。'
  if (
    message.includes('Protected or unsupported RTL file') ||
    message.includes('Workspace must be inside the project root')
  )
    return '工程 RTL 路径校验未通过，请检查工程配置中的 rtl_list。'
  return error instanceof EccCliCommandError
    ? 'ECC 命令执行失败：' + desktopText(redactSecrets(message, key ?? null))
    : null
}

export function createRunnerExecutor(options: ExecutionOptions): RunnerTaskExecutor {
  const assess =
    options.assess ??
    (options.ecc
      ? undefined
      : createPpaPreflight({
          executable: () => process.env.ECOS_RUNNER_ECC ?? 'ecc',
          environment: () => process.env,
        }))
  const ecc = options.ecc ?? new EccCliAdapter()
  const loader = options.priorsLoader ?? new DesktopAgentPriorsLoader()
  return async (task) => {
    const job = task.session.job!
    const record = job.autopilot ?? job.tuning!
    const timeout = AbortSignal.timeout(Math.max(0, job.deadline - Date.now()))
    const signal = AbortSignal.any([task.signal, timeout])
    const ctx: ExecutionContext = {
      ...task,
      assess,
      signal,
      job,
      ecc,
      run: (input) => executeStep(ctx, input, options.pollMs ?? 1000),
    }
    try {
      if (job.cancelRequested) {
        if (job.step) await ecc.cancel(job.step)
        record.status = 'cancelled'
        return
      }
      if (Date.now() >= job.deadline) throw Error('Budget exhausted')
      if (!job.priors) {
        const path = task.session.profile?.agentPriorsPath
        const project = await ecc.project?.(
          record.projectRoot,
          !!(path || process.env.ECOS_AGENT_PRIORS_PATH),
        )
        if (project) {
          record.projectId = project.id
          const config = job.autopilot?.config
          if (config) {
            if (!config.rtlFiles.length && project.rtlFiles)
              config.rtlFiles = project.rtlFiles
            config.topModule ??= project.top || null
            config.clockPort ??= project.clock || null
            if (
              task.session.autopilot?.config?.noClock === undefined &&
              !config.clockPort
            )
              config.noClock = true
            config.frequencyMhz ??= project.frequencyMhz ?? null
            validateStart(
              {
                ...task.session.autopilot!,
                config: {
                  topModule: config.topModule,
                  rtlFiles: config.rtlFiles,
                  clockPort: config.clockPort,
                  frequencyMhz: config.frequencyMhz,
                },
              },
              'autopilot',
            )
          }
        }
        job.priors = await loader.getActivePriors({
          ...project?.runtime,
          path,
        })
        record.priorsVersion =
          job.priors.sourceReleaseId ??
          job.priors.generatedAt ??
          'builtin-' + sha256(JSON.stringify(job.priors)).slice(0, 12)
        if (job.tuning && (await options.agent?.available()))
          job.tuning.orchestratorBackend = 'ecc_agent_tuning'
        task.checkpoint('priors pinned')
      }
      signal.throwIfAborted()
      if (job.autopilot) await autopilotExecutor(ctx)
      else if (job.tuning?.orchestratorBackend === 'ecc_agent_tuning') {
        if (!options.agent) throw Error('Original orchestrator unavailable')
        await options.agent.runOrAttach(ctx)
      } else await tuningExecutor(ctx)
      signal.throwIfAborted()
    } catch (e) {
      if (task.signal.reason === 'detached') return
      if (job.step && (signal.aborted || Date.now() >= job.deadline))
        await ecc.cancel(job.step)
      if (timeout.aborted || Date.now() >= job.deadline) {
        record.status = 'stopped_budget'
        record.stopReason = 'wall_budget_exceeded'
      } else {
        const safeMessage = safeOperationalErrorMessage(e, task.ephemeralKey)
        if (safeMessage) {
          record.status = 'failed'
          record.errorMessage ??= safeMessage
          return
        }
        throw e
      }
    }
  }
}
