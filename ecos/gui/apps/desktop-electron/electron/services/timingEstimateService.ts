import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { parse as parseToml } from 'smol-toml'
import { mkdtemp, open, readdir, realpath, rm, writeFile } from 'node:fs/promises'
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
import {
  measurementError,
  staTimeoutWarning,
  unavailableCli,
  validateRequest,
  withMeasurementLibraries,
} from './measurementErrors'
import { runAreaCli, stageAreaFiles } from './areaEstimateCli'
import {
  evaluateArea,
  parseAreaMeasurement,
  parsePdk,
  type EstimateRuntime,
} from './areaEstimateService'

export function timingEstimateTimeout(raw = process.env.ECOS_TIMING_ESTIMATE_TIMEOUT_MS) {
  const ms = Number(raw)
  return Number.isSafeInteger(ms) && ms > 0 && ms <= 2_147_483_647 ? ms : 300_000
}

async function optionalText(root: string, file: string) {
  const path = join(root, file)
  if ((await realpath(path).catch(() => '')) !== path) return
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => null)
  if (!handle) return
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > 4 * 1024 * 1024) return
    const buffer = Buffer.alloc(info.size)
    const { bytesRead } = await handle.read(buffer)
    if (bytesRead === info.size) return buffer.toString('utf8')
  } finally {
    await handle.close()
  }
}

async function projectInputs(project: string) {
  try {
    const toml = parseToml((await optionalText(project, 'ecc.toml')) ?? '')
    const pdk = toml.pdk as
      | { name?: unknown; overrides?: Record<string, unknown> }
      | undefined
    const paths = Object.values(pdk?.overrides ?? {})
      .flat()
      .filter((path): path is string => typeof path === 'string')
    const frequency = (toml.design as { frequency_mhz?: unknown } | undefined)
      ?.frequency_mhz
    return {
      paths,
      name: typeof pdk?.name === 'string' ? pdk.name : '',
      frequency:
        typeof frequency === 'number' && Number.isFinite(frequency) && frequency > 0
          ? frequency
          : undefined,
    }
  } catch {
    // ECC owns project parsing and diagnostics.
    return undefined
  }
}

async function recoverSynthesis(
  root: string,
  profile: TimingEstimateResult['measurement']['profileId'],
) {
  for (const file of [
    'out/timing_measurement.json',
    'out/measurement.json',
    'out/area_measurement.json',
  ]) {
    const text = await optionalText(root, file)
    if (!text) continue
    try {
      const document = JSON.parse(text)
      const area = parseAreaMeasurement(document.areaMeasurement ?? document, profile)
      if (area.status !== 'complete') continue
      const partial = document.areaMeasurement
        ? document
        : {
            schemaVersion: 'ecc-timing-measurement-v1',
            profileId: profile,
            synthesisStrategy: area.synthesisStrategy,
            inputDigest: area.inputDigest,
            topModule: area.topModule,
            sdcSource: 'auto_inferred',
            sdcSummary: {
              clockPort: null,
              clockPeriodNs: null,
              targetFrequencyMhz: null,
              isVirtualClock: false,
              sdcDigest: null,
            },
            provenance: { ...area.provenance, sdcDigest: null },
            resourceUsage: area.resourceUsage,
            areaMeasurement: area,
          }
      return parseTimingMeasurement(
        {
          ...partial,
          status: 'sta_failed',
          warnings: [staTimeoutWarning],
          criticalPaths: [],
          postSynthSta: null,
        },
        profile,
      )
    } catch {
      // An interrupted write must not become a valid measurement.
    }
  }
  // Older ECC builds publish the combined JSON only after the STA worker
  // exits. Preserve the raw Yosys statistics without inventing a PPA snapshot.
  for (const dir of await readdir(root, { withFileTypes: true })) {
    if (!dir.isDirectory() || !dir.name.startsWith('ecc-timing-')) continue
    const scratch = join(root, dir.name)
    const log = await optionalText(scratch, 'sta.log')
    if (log === undefined) continue
    const stats = await optionalText(scratch, 'feature/synthesis_stat.json')
    let design
    try {
      design = stats && JSON.parse(stats)?.design
    } catch {
      // A partial statistics file is not evidence of measured area.
    }
    const macros = Number(log.match(/\b([\d,]+)\s+macros?\b/i)?.[1]?.replaceAll(',', ''))
    const facts: string[] = []
    const details: Record<string, string | number> = { stage: 'post_synth_sta' }
    if (Number.isFinite(design?.area) && design.area >= 0) {
      details.yosysAreaUm2 = design.area
      facts.push('Yosys 面积 ' + design.area + ' µm²')
    }
    if (Number.isSafeInteger(design?.num_cells) && design.num_cells >= 0) {
      details.cellCount = design.num_cells
      facts.push('单元 ' + design.num_cells)
    }
    if (Number.isSafeInteger(macros)) {
      details.macroCount = macros
      facts.push('宏单元 ' + macros)
    }
    throw measurementError(
      'resource.wall_timeout',
      ['Post-Synth STA 超时', ...facts].join(' · '),
      'ECC_TIMING_ESTIMATE_TIMEOUT',
      details,
    )
  }
}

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
    const deadline = new AbortController()
    const timedSignal = AbortSignal.any([signal, deadline.signal])
    const timer = setTimeout(
      () =>
        deadline.abort(
          measurementError(
            'resource.wall_timeout',
            '时序评估超时，请检查设计规模与 ECC 环境。',
            'ECC_TIMING_ESTIMATE_TIMEOUT',
          ),
        ),
      this.runtime.timeoutMs ?? timingEstimateTimeout(),
    )
    let root: string | undefined
    try {
      const environment = await abortable(
        Promise.resolve(this.runtime.environment()),
        timedSignal,
      )
      timedSignal.throwIfAborted()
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
      // Keep --project and cwd on the original authorized project. ECC resolves
      // [pdk.overrides] and passes the original .f (including +define+) to Slang.
      const declared = request.files ? undefined : await projectInputs(project)
      const env = { ...environment, TMPDIR: root, PYTHONDONTWRITEBYTECODE: '1' }
      const {
        mode,
        profile,
        topPaths,
        topModule,
        noClock,
        clockPort,
        sdcContent,
        targetFrequencyMhz = declared?.frequency,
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
      let output: unknown
      try {
        output = await runAreaCli(command, args, project, env, timedSignal)
      } catch (error) {
        signal.throwIfAborted()
        if (deadline.signal.aborted && mode === 'combined') {
          output = await recoverSynthesis(root, profile)
          if (!output) throw error
        } else {
          throw withMeasurementLibraries(
            error,
            declared?.name ?? '',
            declared?.paths ?? [],
          )
        }
      }
      clearTimeout(timer)
      let measurement
      try {
        measurement = parseTimingMeasurement(output, profile)
      } catch {
        throw measurementError(
          'diagnostic.contract_invalid',
          'ECC 时序数据不完整或与综合快照不一致。',
        )
      }
      if (measurement.status === 'sta_failed' && mode !== 'combined')
        throw measurementError(
          'resource.wall_timeout',
          'Post-Synth STA 超时',
          'ECC_TIMING_ESTIMATE_TIMEOUT',
        )
      if (measurement.areaMeasurement) {
        const area = parseAreaMeasurement(measurement.areaMeasurement, profile)
        measurement.areaMeasurement.inferredMemories = area.inferredMemories
      }
      let pdkGeometry
      if (mode === 'combined' && measurement.areaMeasurement) {
        try {
          pdkGeometry = parsePdk(
            await runAreaCli(
              command,
              ['pdk', 'inspect', '--json'],
              project,
              env,
              AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
            ),
          )
        } catch (error) {
          signal.throwIfAborted()
          if (measurement.status !== 'sta_failed') throw error
          measurement.warnings.push('PDK 几何信息不可用，仅展示实测综合统计。')
        }
      }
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
