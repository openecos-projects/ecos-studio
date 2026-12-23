import { setTimeout as delay } from 'node:timers/promises'
import type { AgentPriorsRuntimeFingerprint } from '@ecos/ai-core'
import { lstat, realpath } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import type {
  AutopilotRepairCategory,
  DesktopRtlFile,
  QorReportCriticalPathAnatomy,
  QorReportFailureDomain,
  QorReportFeasibilityVerdict,
  QorReportPreRouteEarlyWarning,
  QorReportPrescription,
  WorkspaceMetricsSummary,
} from '@ecos-studio/shared'
import {
  parseWorkspaceParametersText,
  WORKSPACE_CONFIG_BASENAME,
  JSON_PARAMETERS_BASENAME,
} from '../workspaceParametersFile'
import { verifyRtl } from '../ai/rtlChecks'
import { EccCliProcess, EccCliCommandError, processNotFound } from '../eccCli/cliProcess'
import { readProjectManifest } from '../eccCli/persistedState'
import { isPathWithinRoot } from '../pathScope'
import { redactCredentials } from '../errorEnvelope'
import { missing, readSourceText, withSourceDirectory } from '../studioSourcesJail'
import {
  engineering,
  flowOutcome,
  readMetrics,
  resolveTargetStep,
  workspaceOutcome as workspaceOutcomeEvidence,
  type WorkspaceOutcome,
} from './eccEvidence'
import { identifier, safeText } from './runnerValidation'

export interface EccStep {
  key: string
  projectRoot: string
  workspaceId: string
  runId: string
  sourceWorkspaceId?: string
  fromStep?: string
  toStep: string
  sets: string[]
  attach?: boolean
  launched?: boolean
  expectedRevision?: number
}
export interface EccOutcome {
  ok: boolean
  metrics: WorkspaceMetricsSummary
  completed: string[]
  failedStep?: string
  category?: AutopilotRepairCategory
  cellCount?: number | null
  clockPeriodNs?: number | null
  revision?: number
  signoff?: string
  feasibilityVerdict?: QorReportFeasibilityVerdict
  failureDomain?: QorReportFailureDomain
  closureGap?: string | null
  qualityPotentialScore?: number | null
  preRouteEarlyWarning?: QorReportPreRouteEarlyWarning | null
  criticalPathAnatomy?: QorReportCriticalPathAnatomy | null
  prescriptions?: QorReportPrescription[]
  signoffAssessmentStatus?: string
  attentionNotes?: string[]
  skippedSteps?: string[]
  cellArea?: number | null
  irDropRatio?: number | null
  emViolations?: number | null
  antennaViolations?: number | null
}
export interface EccExecutionAdapter {
  project?(
    root: string,
    withVersion: boolean,
  ): Promise<{
    id: string
    rtlFiles?: string[]
    top?: string
    clock?: string
    frequencyMhz?: number
    runtime: AgentPriorsRuntimeFingerprint
  }>
  fastcheck(files: DesktopRtlFile[], top?: string): Promise<boolean>
  prepare(step: EccStep): Promise<void>
  launch(step: EccStep): Promise<void>
  inspect(step: EccStep): Promise<'running' | EccOutcome | undefined>
  cancel(step: EccStep): Promise<void>
  configuredCoreUtil?(root: string, id: string): Promise<number | undefined>
  baseline(root: string, id: string): Promise<WorkspaceMetricsSummary | null>
  cleanup(root: string, id: string, parent: string, revision: number): Promise<void>
  resolveTargetStep?(
    root: string,
    workspaceId: string,
    preferredStep: string,
  ): Promise<string>
  activeRun?(root: string, workspaceId: string): Promise<{ runId: string } | null>
  workspaceOutcome?(
    root: string,
    workspaceId: string,
    toStep: string,
  ): Promise<WorkspaceOutcome>
}

export async function workspace(root: string, id: string) {
  identifier(id)
  if ((await realpath(root)) !== root) throw Error('Project moved')
  const manifest = await readProjectManifest(root)
  if (manifest.runtime_process_issues?.length) throw Error('Invalid ECC process registry')
  const entry = manifest.workspaces.find((w) => w.workspace_id === id)
  if (!entry) return
  const dir = resolve(root, entry.workspace_path)
  // Registered ECC workspaces can live under build/, which is excluded from RTL discovery.
  if (
    dir === root ||
    !isPathWithinRoot(dir, root) ||
    relative(root, dir)
      .split(sep)
      .some((part) => ['.git', '.ecos', 'node_modules'].includes(part))
  )
    throw Error('Invalid ECC workspace')
  if (entry.status === 'archived' || (await realpath(dir)) !== dir)
    throw Error('Invalid ECC workspace')
  await withSourceDirectory(join(dir, 'home'), async (_, verify) => verify())
  try {
    await withSourceDirectory(join(dir, 'log'), async (_, verify) => verify())
  } catch (e) {
    if (!missing(e)) throw e
  }
  return { dir, entry, active: manifest.runtime_processes?.[id] }
}
async function revision(dir: string, id: string) {
  const value = (await engineering(dir, id))?.workspaceRevision
  if (!Number.isSafeInteger(value) || value < 1) throw Error('Missing ECC revision')
  return String(value)
}
function args(s: EccStep) {
  return ['--project', s.projectRoot, '--workspace', s.workspaceId]
}
function processArgs(s: EccStep) {
  return [...args(s), '--run-id', s.runId]
}

function coreUtil(params?: Record<string, unknown>) {
  if (!params) return
  const nested = (section: unknown, key: string) =>
    section && typeof section === 'object'
      ? (section as Record<string, unknown>)[key]
      : undefined
  const raw =
    params['floorplan.core_util'] ??
    nested(params.floorplan, 'core_util') ??
    params.core_utilization ??
    nested(params.core, 'utilization') ??
    nested(params.core, 'utilitization')
  const value = typeof raw === 'string' ? Number(raw) : raw
  return typeof value === 'number' && value > 0 && value <= 1 ? value : undefined
}

export class EccCliAdapter implements EccExecutionAdapter {
  private readonly launches = new Map<
    string,
    {
      code: number | null
      signal: string | null
      logFile: string
    }
  >()

  constructor(
    private readonly cli: Pick<
      EccCliProcess,
      'run' | 'spawnDetached'
    > = new EccCliProcess({
      resolveLaunch: () => ({ command: process.env.ECOS_RUNNER_ECC ?? 'ecc' }),
    }),
  ) {}
  private command(root: string, argv: string[]) {
    return this.cli.run(argv, { cwd: root, timeoutMs: 60000 })
  }
  async project(root: string, withVersion: boolean) {
    if ((await realpath(root)) !== root) throw Error('Project moved')
    const { project_id: id, base_design: design } = await readProjectManifest(root)
    safeText(id)
    const runtime: AgentPriorsRuntimeFingerprint = {
      pdkId: design.pdk_requirement?.familyId ?? design.pdk,
      pdkVersion: design.pdk_requirement?.version,
    }
    if (withVersion) {
      try {
        const version = JSON.parse(
          (await this.command(root, ['version', '--json'])).stdout,
        )
        const eccVersion = version.ecc ?? version.version
        const buildCommit = version.build_commit ?? version.commit
        if (typeof eccVersion === 'string') runtime.eccVersion = eccVersion
        if (typeof buildCommit === 'string') runtime.buildCommit = buildCommit
      } catch {
        // Unavailable runtime metadata leaves only the PDK fingerprint.
      }
    }
    return {
      id,
      runtime,
      rtlFiles: design.rtl_list?.length
        ? design.rtl_list
        : design.filelist
          ? [design.filelist]
          : [],
      top: design.top_module,
      clock: design.clock,
      frequencyMhz:
        typeof design.frequency_mhz === 'number' &&
        Number.isFinite(design.frequency_mhz) &&
        design.frequency_mhz > 0
          ? design.frequency_mhz
          : undefined,
    }
  }
  async fastcheck(files: DesktopRtlFile[], top?: string) {
    const result = await verifyRtl(files, top)
    return result.executed && result.available && result.passed
  }
  async baseline(root: string, id: string) {
    const w = await workspace(root, id)
    if (!w) throw Error('Unknown source workspace')
    return (await readMetrics(w.dir, id)).metrics
  }
  async configuredCoreUtil(root: string, id: string) {
    const w = await workspace(root, id)
    if (!w) throw Error('Unknown source workspace')
    const params = await withSourceDirectory(
      join(w.dir, 'home'),
      async (home, verify) => {
        for (const [file, format] of [
          [WORKSPACE_CONFIG_BASENAME, 'toml'],
          [JSON_PARAMETERS_BASENAME, 'json'],
        ] as const) {
          try {
            const { content } = await readSourceText(
              join(home, file),
              4 * 1024 * 1024,
              verify,
            )
            return parseWorkspaceParametersText(content, format, w.dir)
          } catch (error) {
            if (!missing(error)) throw error
          }
        }
      },
    )
    const configured = coreUtil(params) ?? coreUtil(w.entry.parameter_patch)
    if (configured != null) return configured
    const snapshot = await engineering(w.dir, id)
    return coreUtil(snapshot?.workspaceSpec?.parameters) ?? coreUtil(snapshot?.parameters)
  }
  async activeRun(root: string, id: string) {
    const w = await workspace(root, id)
    if (!w?.active) return null
    identifier(w.active.run_id)
    return { runId: w.active.run_id }
  }
  async workspaceOutcome(root: string, id: string, toStep: string) {
    const w = await workspace(root, id)
    if (!w) return { state: 'idle_empty' as const }
    return workspaceOutcomeEvidence(w.dir, id, toStep, w.entry.skip_steps)
  }
  async resolveTargetStep(root: string, id: string, preferredStep: string) {
    const w = await workspace(root, id)
    if (!w) throw Error('Workspace unavailable')
    return resolveTargetStep(w.dir, preferredStep, w.entry.skip_steps)
  }
  async prepare(s: EccStep) {
    const { projectRoot: root, workspaceId: id, sourceWorkspaceId: source } = s
    let w = await workspace(root, id)
    if (!w) {
      const path = join(root, id)
      if (
        await lstat(path).catch((e) => {
          if (!missing(e)) throw e
        })
      )
        throw Error('Workspace target exists')
      if (source && !(await workspace(root, source)))
        throw Error('Unknown source workspace')
      const command = source
        ? ['workspace', 'fork', source, id, '--from', s.fromStep ?? 'synthesis']
        : ['workspace', 'create', id, '--path', path]
      await this.command(root, [
        ...command,
        '--project',
        root,
        '--command-id',
        s.runId + '-create',
        '--no-wait',
      ])
      w = await workspace(root, id)
    }
    if (w?.active) throw Error('Workspace busy')
    if (
      !w ||
      (source && (w.entry.source_workspace_id !== source || w.dir !== join(root, id)))
    )
      throw Error('Workspace unavailable')
    // This ECC revision uses param apply for a batch of config overrides.
    const groups = new Map<string, string[]>()
    for (const set of s.sets) {
      const parts = set.split(':')
      const step = parts.length > 1 ? parts.shift()! : ''
      groups.set(step, [...(groups.get(step) ?? []), parts.join(':')])
    }
    for (const [step, sets] of groups) {
      await this.command(root, [
        'param',
        'apply',
        ...args(s),
        '--expected-revision',
        await revision(w.dir, id),
        '--command-id',
        s.runId + '-config-' + (step || 'global'),
        '--no-wait',
        ...(step ? ['--step', step] : []),
        ...sets.flatMap((v) => ['--set', v]),
      ])
    }
  }
  async launch(s: EccStep) {
    const w = await workspace(s.projectRoot, s.workspaceId)
    if (!w) throw Error('Workspace unavailable')
    if (w.active) throw Error('Workspace busy')
    identifier(s.runId)
    const id = s.workspaceId
    const current = await revision(w.dir, id)
    if (s.expectedRevision !== undefined && String(s.expectedRevision) !== current)
      throw Error('revision_conflict')
    const logFile = join(w.dir, 'log', s.runId + '.launch.log')
    const child = await this.cli.spawnDetached(
      [
        'run',
        ...args(s),
        '--no-wait',
        '--run-id',
        s.runId,
        '--command-id',
        s.runId,
        '--runtime-id',
        'ecos-ai-runner',
        '--expected-revision',
        current,
        ...(s.fromStep ? ['--from', s.fromStep] : ['--resume']),
        '--to',
        s.toStep,
      ],
      { cwd: s.projectRoot, logFile },
    )
    const launch = { code: null as number | null, signal: null as string | null, logFile }
    this.launches.set(s.runId, launch)
    const exited = (code: number | null, signal: string | null) => {
      launch.code = code
      launch.signal = signal
      if (code === 0 && this.launches.get(s.runId) === launch)
        this.launches.delete(s.runId)
    }
    if (child.exitCode != null || child.signalCode != null)
      exited(child.exitCode, child.signalCode)
    else child.once('exit', exited)
  }
  async inspect(s: EccStep) {
    const w = await workspace(s.projectRoot, s.workspaceId)
    if (!w) return
    if (w.active) {
      if (w.active.run_id !== s.runId) throw Error('Workspace busy with another run')
      try {
        await this.command(s.projectRoot, ['process', 'inspect', ...processArgs(s)])
        return 'running' as const
      } catch (e) {
        if (!processNotFound(e)) throw e
        try {
          await this.command(s.projectRoot, [
            'process',
            'reconcile',
            ...processArgs(s),
            '--no-wait',
          ])
        } catch (error) {
          if (!processNotFound(error)) throw error
        }
      }
    }
    const outcome = await flowOutcome(
      w.dir,
      s.runId,
      s.toStep,
      s.workspaceId,
      w.entry.skip_steps,
    )
    const launch = this.launches.get(s.runId)
    if (outcome) this.launches.delete(s.runId)
    else if (launch && (launch.code != null || launch.signal != null)) {
      this.launches.delete(s.runId)
      const log = await withSourceDirectory(
        join(w.dir, 'log'),
        async (_dir, verify) =>
          (await readSourceText(launch.logFile, 4096, verify, true)).content,
      ).catch(() => '')
      const lines = redactCredentials(log.trim()).split(/\r?\n/)
      const diagnostic = lines.findLast((line) =>
        /^kind=error\b|^\s*[[{].*"kind"\s*:\s*"error"/.test(line),
      )
      const message = diagnostic ?? lines.join('\n')
      throw new EccCliCommandError(
        launch.code ?? 1,
        launch.signal ? 'ECC 启动进程因 ' + launch.signal + ' 终止。' : '',
        message,
      )
    }
    return outcome
  }
  async cancel(s: EccStep) {
    const launch = this.launches.get(s.runId)
    this.launches.delete(s.runId)
    // The detached process can still be registering when the window requests cancellation.
    const deadline = Date.now() + 10000
    do {
      const w = await workspace(s.projectRoot, s.workspaceId)
      if (!w) return
      if (w.active) {
        if (w.active.run_id === s.runId)
          await this.command(s.projectRoot, ['process', 'cancel', ...processArgs(s)])
        return
      }
      if (
        !s.launched ||
        launch?.code != null ||
        launch?.signal != null ||
        (await flowOutcome(w.dir, s.runId, s.toStep, s.workspaceId, w.entry.skip_steps))
      )
        return
      await delay(200)
    } while (Date.now() < deadline)
    throw Error('Unable to confirm ECC cancellation')
  }
  async cleanup(root: string, id: string, parent: string, expected: number) {
    const w = await workspace(root, id)
    if (!w) return
    if (
      !/^cand_tune_[a-f0-9]+_r\d+_\d+$/.test(id) ||
      w.active ||
      w.dir !== join(root, id) ||
      w.entry.source_workspace_id !== parent ||
      (await revision(w.dir, id)) !== String(expected)
    )
      throw Error('Candidate changed')
    await this.command(root, [
      'workspace',
      'delete',
      id,
      '--project',
      root,
      '--delete-directory',
      '--expected-revision',
      String(expected),
      '--no-wait',
    ])
  }
}
