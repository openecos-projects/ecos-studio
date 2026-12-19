import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyzePostSynthTiming, type EccPdkInspectV1 } from '@ecos/ai-core'
import {
  parseTimingMeasurement,
  parseTimingRun,
  parseTimingWhatIf,
  type AreaOptions,
  type TimingEstimateResult,
  type TimingWhatIfRequest,
} from '@ecos-studio/shared'
import { abortable } from './copilot/copilotRuntime'
import { measurementError, unavailableCli, validateRequest } from './measurementErrors'
import { runAreaCli, stageAreaFiles } from './areaEstimateCli'
import {
  evaluateArea,
  parseAreaMeasurement,
  parsePdk,
  type EstimateRuntime,
} from './areaEstimateService'

interface Snapshot extends Pick<
  TimingEstimateResult,
  'snapshotId' | 'mode' | 'measurement'
> {
  workspacePath?: string
  options: AreaOptions & Pick<TimingWhatIfRequest, 'congestionAssumption'>
  pdkGeometry?: EccPdkInspectV1
}

function evaluate(
  snapshot: Snapshot,
  changes?: TimingWhatIfRequest,
): TimingEstimateResult {
  const { measurement, mode, snapshotId, pdkGeometry, options } = snapshot
  const targetProfile = changes?.targetProfile ?? options.targetProfile
  const timingAnalysis = analyzePostSynthTiming({
    measurement,
    targetProfile,
    overrideTargetFrequencyMhz: changes?.targetFrequencyMhz,
    congestionAssumption: changes?.congestionAssumption ?? options.congestionAssumption,
    scenarioMode: changes ? 'fixed_netlist_projection' : 'measured_baseline',
  })
  // Use the actual SDC budget for both reports, even when it overrides CLI arguments.
  const targetFrequencyMhz =
    timingAnalysis.measuredPostSynth?.targetFrequencyMhz ??
    changes?.targetFrequencyMhz ??
    measurement.sdcSummary.targetFrequencyMhz ??
    options.targetFrequencyMhz
  const { physicalEstimate, fit } =
    mode === 'combined' && measurement.areaMeasurement && pdkGeometry
      ? evaluateArea(
          { snapshotId, measurement: measurement.areaMeasurement, pdkGeometry },
          { ...options, ...changes, targetFrequencyMhz },
        )
      : { physicalEstimate: null, fit: null }
  return { snapshotId, mode, measurement, timingAnalysis, physicalEstimate, fit }
}

export class TimingEstimateService {
  private readonly active = new Map<number, AbortController>()
  private readonly snapshots = new Map<number, Snapshot>()

  constructor(private readonly runtime: EstimateRuntime) {}

  get running() {
    return this.active.size > 0
  }

  cancel(windowId: number) {
    this.active
      .get(windowId)
      ?.abort(
        measurementError(
          'operation.cancelled',
          '已取消时序评估',
          'ECC_TIMING_ESTIMATE_CANCELLED',
        ),
      )
  }

  clearWindow(windowId: number) {
    this.cancel(windowId)
    this.snapshots.delete(windowId)
  }

  projectSnapshot(windowId: number, workspacePath: string) {
    const snapshot = this.snapshots.get(windowId)
    if (snapshot?.workspacePath === workspacePath && snapshot.mode === 'combined')
      return {
        snapshotId: snapshot.snapshotId,
        targetProfile: snapshot.options.targetProfile,
      }
  }

  whatIf(windowId: number, input: unknown) {
    const changes = validateRequest(parseTimingWhatIf, input)
    const snapshot = this.snapshots.get(windowId)
    if (!snapshot || snapshot.snapshotId !== changes.snapshotId)
      throw Error('综合快照已失效，请重新评估')
    return evaluate(snapshot, changes)
  }

  async run(
    windowId: number,
    input: unknown,
    resolveProject: (workspace: string) => Promise<string>,
    parent?: AbortSignal,
  ) {
    const request = validateRequest(parseTimingRun, input)
    if (this.active.has(windowId)) throw Error('已有时序评估正在运行')
    const controller = new AbortController()
    const signal = parent
      ? AbortSignal.any([parent, controller.signal])
      : controller.signal
    this.active.set(windowId, controller)
    this.snapshots.delete(windowId)
    const timer = setTimeout(
      () =>
        controller.abort(
          measurementError(
            'resource.wall_timeout',
            '时序评估超时，请检查设计规模与 ECC 环境。',
            'ECC_TIMING_ESTIMATE_TIMEOUT',
          ),
        ),
      this.runtime.timeoutMs ?? 90000,
    )
    let root: string | undefined
    try {
      const environment = await abortable(
        Promise.resolve(this.runtime.environment()),
        signal,
      )
      signal.throwIfAborted()
      const command =
        process.env.ECC_TIMING_ESTIMATE_BIN?.trim() ||
        environment.ECC_TIMING_ESTIMATE_BIN?.trim() ||
        process.env.ECC_AREA_ESTIMATE_BIN?.trim() ||
        environment.ECC_AREA_ESTIMATE_BIN?.trim() ||
        this.runtime.executable()
      if (!command) throw unavailableCli()
      root = await mkdtemp(join(tmpdir(), 'studio-timing-'))
      const project = request.files
        ? await stageAreaFiles(root, request.files)
        : await resolveProject(request.workspacePath)
      const env = { ...environment, TMPDIR: root, PYTHONDONTWRITEBYTECODE: '1' }
      const {
        mode,
        profile,
        topPaths,
        topModule,
        noClock,
        clockPort,
        sdcContent,
        targetFrequencyMhz,
      } = request
      const args = [
        'timing-estimate',
        '--project',
        project,
        '--profile',
        profile,
        '--output-dir',
        join(root, 'out'),
        '--json',
        '--top-paths',
        String(topPaths),
      ]
      if (topModule) args.push('--top', topModule)
      if (noClock) args.push('--no-clock')
      else if (clockPort) args.push('--clock', clockPort)
      if (targetFrequencyMhz) args.push('--frequency-mhz', String(targetFrequencyMhz))
      if (sdcContent?.trim()) {
        const path = join(root, 'constraints.sdc')
        await writeFile(path, sdcContent, { mode: 0o600, flag: 'wx' })
        args.push('--sdc', path)
      }
      const output = await runAreaCli(command, args, project, env, signal)
      let measurement
      try {
        measurement = parseTimingMeasurement(output, profile)
      } catch {
        throw measurementError(
          'diagnostic.contract_invalid',
          'ECC 时序数据不完整或与综合快照不一致。',
        )
      }
      if (measurement.areaMeasurement) {
        const area = parseAreaMeasurement(measurement.areaMeasurement, profile)
        measurement.areaMeasurement.inferredMemories = area.inferredMemories
      }
      const pdkGeometry =
        mode === 'combined' && measurement.areaMeasurement
          ? parsePdk(
              await runAreaCli(
                command,
                ['pdk', 'inspect', '--json'],
                project,
                env,
                signal,
              ),
            )
          : undefined
      const {
        targetProfile,
        aspectRatio,
        signalIoCount,
        utilization,
        overrideUtilizations,
        congestionAssumption,
      } = request
      const snapshot = {
        snapshotId: randomUUID(),
        workspacePath: request.workspacePath,
        mode,
        measurement,
        pdkGeometry,
        options: {
          targetProfile,
          aspectRatio,
          signalIoCount,
          targetCoreUtil: request.targetCoreUtil,
          utilization,
          overrideUtilizations,
          congestionAssumption,
          targetFrequencyMhz,
        },
      }
      const result = evaluate(snapshot)
      signal.throwIfAborted()
      this.snapshots.set(windowId, snapshot)
      return result
    } catch (error) {
      if (parent?.aborted)
        throw measurementError(
          'operation.cancelled',
          '已取消时序评估',
          'ECC_TIMING_ESTIMATE_CANCELLED',
        )
      throw error
    } finally {
      clearTimeout(timer)
      this.active.delete(windowId)
      if (root) await rm(root, { recursive: true, force: true })
    }
  }
}
