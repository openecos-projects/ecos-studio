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

export interface ExecutionOptions {
  assess?: PpaPreflight
  ecc?: EccExecutionAdapter
  agent?: EccAgentTuningAdapter
  priorsLoader?: Pick<DesktopAgentPriorsLoader, 'getActivePriors'>
  pollMs?: number
}
type StepInput = Omit<EccStep, 'projectRoot' | 'runId' | 'launched'>
export interface ExecutionContext extends RunnerTask {
  assess?: PpaPreflight
  job: RunnerJob
  ecc: EccExecutionAdapter
  run(input: StepInput): Promise<EccOutcome>
}
async function executeStep(ctx: ExecutionContext, input: StepInput, pollMs: number) {
  const { job, ecc, signal, checkpoint, session } = ctx
  signal.throwIfAborted()
  const previous = job.outcomes[input.key]
  if (previous) return previous
  const record = job.autopilot ?? job.tuning!
  const recovering = !!job.step
  const step = (job.step ??= {
    ...input,
    projectRoot: session.projectRoot,
    runId: runIdFor(session.sessionId, input.key),
  })
  if (step.key !== input.key) throw Error('Unexpected checkpoint')
  record.eccRunId = step.runId
  if (job.autopilot) job.autopilot.activeJobId = step.runId
  checkpoint('intent ' + step.key)
  let state = await ecc.inspect(step)
  if (!state && !step.launched) {
    // A detached CLI may still be registering after a crash. ECC also enforces unique run IDs.
    if (recovering) {
      await delay(pollMs, undefined, { signal })
      state = await ecc.inspect(step)
    }
    if (!state) {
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
            validateStart(
              {
                ...task.session.autopilot!,
                config: {
                  topModule: config.topModule,
                  rtlFiles: config.rtlFiles,
                  clockPort: config.clockPort,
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
      } else throw e
    }
  }
}
