import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  estimatePhysicalImplementation,
  type EccAreaMeasurementV1,
  type EccPdkInspectV1,
} from '@ecos/ai-core'
import {
  parseAreaRun,
  parseAreaWhatIf,
  type AreaEstimateResult,
  type AreaOptions,
  type AreaWhatIfRequest,
} from '@ecos-studio/shared'
import { abortable } from './copilot/copilotRuntime'
import { measurementError, unavailableCli, validateRequest } from './measurementErrors'
import { runAreaCli, stageAreaFiles } from './areaEstimateCli'

interface Snapshot {
  measurement: EccAreaMeasurementV1
  pdkGeometry: EccPdkInspectV1
  snapshotId: string
}
export interface EstimateRuntime {
  executable: () => string | null
  environment: () => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>
  timeoutMs?: number
}

export function fitAreaEnvelope(
  profile: AreaOptions['targetProfile'],
  die: { widthUm: number; heightUm: number; areaUm2: number },
  macros: number,
  io: number | undefined,
): NonNullable<AreaEstimateResult['fit']> {
  const blockingReasons: string[] = []
  const advisories: string[] = []
  if (profile === 'mpc-frame') {
    if (
      die.areaUm2 < 1000 ||
      die.areaUm2 > 1000000 ||
      die.widthUm < 31.6 ||
      die.heightUm < 31.6
    )
      blockingReasons.push('MPC-Frame 要求面积 0.001–1.0 mm²，宽、高均不小于 31.6 µm。')
    if (macros) blockingReasons.push('MPC-Frame 不支持硬宏，请评估 MPW。')
    if (io != null && io > 66) blockingReasons.push('MPC-Frame 用户 IO 不能超过 66 个。')
    if (io == null) advisories.push('尚未确认用户 IO 数，需核对 ≤ 66 IO 接口约束。')
  } else if (profile === 'mpw') {
    if (die.widthUm < 1000 || die.heightUm < 1000 || die.areaUm2 < 1000000)
      blockingReasons.push('MPW 要求宽、高均不小于 1000 µm，面积不小于 1.0 mm²。')
    if (io == null) advisories.push('请核实封装引脚映射和 IO 环容量。')
  } else advisories.push('自由评估不校验流片模板。')
  return {
    profile,
    pricingMode: 'area_only',
    blockingReasons,
    advisories,
    disclaimer:
      '本结果仅为离线面积规划预估，不构成流片签核保证或正式报价。最终面积以 Signoff 版图为准，正式金额以 ECOS Factory 审单报价为准。',
  }
}

export function evaluateArea(
  snapshot: Snapshot,
  options: AreaOptions & Pick<AreaWhatIfRequest, 'hypotheticalMacros'>,
): AreaEstimateResult {
  const { measurement, pdkGeometry, snapshotId } = snapshot
  const {
    targetProfile,
    signalIoCount,
    aspectRatio,
    targetFrequencyMhz,
    hypotheticalMacros,
    utilization,
  } = options
  const physicalEstimate = estimatePhysicalImplementation({
    measurement,
    targetCoreUtil: options.targetCoreUtil,
    pdkGeometry,
    targetProfile,
    signalIoCount,
    aspectRatio,
    targetFrequencyMhz,
    hypotheticalMacros,
    overrideUtilizations:
      options.overrideUtilizations ??
      (utilization == null ? undefined : { recommended: utilization }),
  })
  const fit = physicalEstimate.scenarios
    ? fitAreaEnvelope(
        targetProfile,
        physicalEstimate.scenarios.recommended.submittedLayoutBbox,
        physicalEstimate.hardMacroCount,
        signalIoCount,
      )
    : null
  if (fit && physicalEstimate.fingerprintMatch === 'mismatched')
    fit.blockingReasons.push('PDK 或库指纹不匹配，无法确认 ICS55 9T 模板适配。')
  return { snapshotId, measurement, physicalEstimate, fit }
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}
type Memory = EccAreaMeasurementV1['inferredMemories'][number]
// Some ECC v1 builds emit the coarse Yosys inventory before the mapping guard
// stops synthesis. Preserve its reported per-array bound and unknown write mask.
function normalizeMemory(raw: unknown): Memory {
  const item = raw as Partial<Memory> & {
    size?: number
    bits?: number
    rdClkEnable?: string
    ffOnlyAreaLowerBoundUm2?: { min: number } | null
  }
  const depth = item?.depth ?? item?.size
  const totalBits = item?.totalBits ?? item?.bits
  const estimatedDffLowerBoundUm2 =
    item?.estimatedDffLowerBoundUm2 ?? item?.ffOnlyAreaLowerBoundUm2?.min ?? null
  if (
    !finite(depth) ||
    !finite(totalBits) ||
    !finite(item?.width) ||
    !finite(item.readPorts) ||
    !finite(item.writePorts) ||
    typeof item.name !== 'string' ||
    typeof item.module !== 'string' ||
    (estimatedDffLowerBoundUm2 !== null && !finite(estimatedDffLowerBoundUm2))
  )
    throw measurementError('diagnostic.contract_invalid', 'ECC 存储器信息不完整。')
  return {
    name: item.name,
    module: item.module,
    depth,
    width: item.width,
    totalBits,
    kibit: totalBits / 1024,
    readPorts: item.readPorts,
    writePorts: item.writePorts,
    syncRead:
      typeof item.syncRead === 'boolean'
        ? item.syncRead
        : /^1+$/.test(item.rdClkEnable ?? ''),
    hasWriteMask: typeof item.hasWriteMask === 'boolean' ? item.hasWriteMask : null,
    estimatedDffLowerBoundUm2,
  }
}

const strategies = {
  'fast-estimate-v1': 'BALANCE 0',
  'fast-timing-v1': 'DELAY 1',
  'timing-opt-v1': 'DELAY 4',
} as const

export function parseAreaMeasurement(
  value: unknown,
  profile: EccAreaMeasurementV1['profileId'] = 'fast-estimate-v1',
) {
  const m = value as EccAreaMeasurementV1
  if (
    m?.schemaVersion !== 'ecc-area-measurement-v1' ||
    m.profileId !== profile ||
    m.synthesisStrategy !== strategies[profile] ||
    !['complete', 'partial', 'unmapped_memory', 'unresolved_blackbox'].includes(
      m.status,
    ) ||
    m.timing?.staAvailable !== false ||
    m.timing.verifiedFmaxMhz !== null ||
    m.timing.method !== 'abc_mapping_proxy' ||
    m.nand2ReferenceMaster !== 'NAND2X1_9TSVT' ||
    m.nand2ReferenceAreaUm2 !== 1.44 ||
    m.provenance?.pdkId !== 'ics55' ||
    !m.provenance.libraryDigest ||
    !m.provenance.pdkDigest ||
    !m.vtAreaBreakdown ||
    ![
      m.mappedStdCellAreaUm2,
      m.mappedStdCellCount,
      m.gateEquivalentNand2,
      m.breakdown?.ffCount,
      m.ports?.totalPortBits,
      m.ports?.outputBits,
      m.ports?.inoutBits,
      m.clocks?.clockSinkCount,
      m.clocks?.assumedFrequencyMhz,
      m.structureFeatures?.fanoutP95,
      m.structureFeatures?.muxCellCount,
      m.structureFeatures?.highFanoutNetCount,
    ].every(finite) ||
    ![
      m.clocks.declaredClocks,
      m.clocks.inferredClocks,
      m.macroInventory,
      m.inferredMemories,
      m.unresolvedInstances,
      m.warnings,
    ].every(Array.isArray) ||
    m.macroInventory.some(
      (item) => ![item?.widthUm, item?.heightUm, item?.count].every(finite),
    )
  )
    throw measurementError(
      'diagnostic.contract_invalid',
      'ECC 综合数据不完整或不支持当前 PDK，请检查 ECC 和 ICS55 9T 版本。',
    )
  return { ...m, inferredMemories: m.inferredMemories.map(normalizeMemory) }
}
export function parsePdk(value: unknown) {
  const p = value as EccPdkInspectV1
  if (
    p?.nand2ReferenceMaster !== 'NAND2X1_9TSVT' ||
    p.nand2ReferenceAreaUm2 !== 1.44 ||
    !p.libraryDigest ||
    !p.pdkDigest ||
    !Array.isArray(p.routingLayers) ||
    ![
      p.siteWidthUm,
      p.siteHeightUm,
      p.tapDistanceUm,
      p.tapCellWidthUm,
      p.sideEndcapWidthUm,
      p.boundaryCapHeightUm,
      p.macroPlacementHaloUm,
      p.macroRoutingHaloUm,
      p.macroDieMarginUm,
      p.ioDieMarginUm,
      p.cornerWidthUm,
      p.signalPadWidthUm,
    ].every((n) => finite(n) && n > 0) ||
    p.tapDistanceUm <= p.tapCellWidthUm
  )
    throw measurementError(
      'diagnostic.contract_invalid',
      'ECC PDK 几何数据无效，请检查 ICS55 9T 安装。',
    )
  return p
}
export class AreaEstimateService {
  private readonly active = new Map<number, AbortController>()
  private readonly snapshots = new Map<number, Snapshot>()
  private cached?: { key: string; geometry: EccPdkInspectV1 }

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
          '已取消面积预估',
          'ECC_AREA_ESTIMATE_CANCELLED',
        ),
      )
  }
  clearWindow(windowId: number) {
    this.cancel(windowId)
    this.snapshots.delete(windowId)
  }

  whatIf(windowId: number, input: unknown) {
    const options = validateRequest(parseAreaWhatIf, input)
    const snapshot = this.snapshots.get(windowId)
    if (!snapshot || snapshot.snapshotId !== options.snapshotId)
      throw Error('综合快照已失效，请重新预估')
    return evaluateArea(snapshot, options)
  }

  async run(
    windowId: number,
    input: unknown,
    resolveProject: (workspace: string) => Promise<string>,
  ) {
    const request = validateRequest(parseAreaRun, input)
    if (this.active.has(windowId)) throw Error('已有面积预估正在运行')
    const controller = new AbortController()
    this.active.set(windowId, controller)
    this.snapshots.delete(windowId)
    const { signal } = controller
    const timer = setTimeout(
      () =>
        controller.abort(
          measurementError(
            'resource.wall_timeout',
            '面积预估超时，请检查设计规模与 ECC 环境。',
            'ECC_AREA_ESTIMATE_TIMEOUT',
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
        process.env.ECC_AREA_ESTIMATE_BIN?.trim() ||
        environment.ECC_AREA_ESTIMATE_BIN?.trim() ||
        this.runtime.executable()
      if (!command) throw unavailableCli()
      root = await mkdtemp(join(tmpdir(), 'studio-area-'))
      const project = request.files
        ? await stageAreaFiles(root, request.files)
        : await resolveProject(request.workspacePath)
      const env = { ...environment, TMPDIR: root, PYTHONDONTWRITEBYTECODE: '1' }
      const args = [
        'area-estimate',
        '--project',
        project,
        '--profile',
        'fast-estimate-v1',
        '--output-dir',
        join(root, 'out'),
        '--json',
      ]
      if (request.topModule) args.push('--top', request.topModule)
      if (request.noClock) args.push('--no-clock')
      else if (request.clockPort) args.push('--clock', request.clockPort)
      if (request.targetFrequencyMhz)
        args.push('--frequency-mhz', String(request.targetFrequencyMhz))
      const measurement = parseAreaMeasurement(
        await runAreaCli(command, args, project, env, signal),
      )
      const { pdkDigest, libraryDigest } = measurement.provenance
      const key = JSON.stringify([command, pdkDigest, libraryDigest])
      if (this.cached?.key !== key) {
        const geometry = parsePdk(
          await runAreaCli(command, ['pdk', 'inspect', '--json'], project, env, signal),
        )
        this.cached = { key, geometry }
      }
      const snapshot = {
        snapshotId: randomUUID(),
        measurement,
        pdkGeometry: this.cached.geometry,
      }
      const result = evaluateArea(snapshot, request)
      signal.throwIfAborted()
      this.snapshots.set(windowId, snapshot)
      return result
    } finally {
      clearTimeout(timer)
      this.active.delete(windowId)
      if (root) await rm(root, { recursive: true, force: true })
    }
  }
}
