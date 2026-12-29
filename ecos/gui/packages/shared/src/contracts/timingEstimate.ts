import type { EcosError } from '@ecos/error-core'
import type {
  EccTimingMeasurementV1,
  PostSynthTimingAnalysis,
  PostSynthTimingAnalysisInput,
  TimingProfile,
} from '@ecos/ai-core'
import {
  parseAreaRun,
  parseAreaWhatIf,
  type AreaRunRequest,
  type AreaWhatIfRequest,
  type AreaEstimateResult,
} from './areaEstimate.ts'
import { matches } from './estimateConstraints.ts'
import { scanSdc } from './sdcScanner.ts'
import schemas from './timingEstimate.schema.json'

type Congestion = Pick<PostSynthTimingAnalysisInput, 'congestionAssumption'>
export type TimingRunRequest = AreaRunRequest &
  Congestion & {
    mode?: 'combined' | 'timing'
    profile?: TimingProfile
    topPaths?: number
    sdcContent?: string
  }
export type TimingWhatIfRequest = AreaWhatIfRequest & Congestion
export interface TimingEstimateResult {
  snapshotId: string
  mode: 'combined' | 'timing'
  measurement: EccTimingMeasurementV1
  timingAnalysis: PostSynthTimingAnalysis
  physicalEstimate: AreaEstimateResult['physicalEstimate'] | null
  fit: AreaEstimateResult['fit']
}
export interface TimingEstimateApi {
  run(input: TimingRunRequest): Promise<TimingEstimateResult>
  whatIf(input: TimingWhatIfRequest): Promise<TimingEstimateResult>
  cancel(): Promise<void>
}

export function parseTimingRun(input: unknown) {
  if (
    !input ||
    typeof input !== 'object' ||
    Object.getPrototypeOf(input) !== Object.prototype
  )
    throw Error('请检查时序参数')
  const {
    mode = 'combined',
    profile = 'fast-timing-v1',
    topPaths = 10,
    sdcContent,
    congestionAssumption,
    ...source
  } = input as TimingRunRequest
  const options = { mode, profile, topPaths, sdcContent, congestionAssumption }
  if (!matches(schemas.run, options)) throw Error('请检查时序策略、路径数量和约束')
  if (sdcContent && (sdcContent.includes('\0') || scanSdc(sdcContent, 1).length))
    throw Error('SDC 包含不支持的命令或无效字符')
  return { ...parseAreaRun(source), ...options }
}

export function parseTimingWhatIf(input: unknown): TimingWhatIfRequest {
  if (
    !input ||
    typeof input !== 'object' ||
    Object.getPrototypeOf(input) !== Object.prototype
  )
    throw Error('请检查 What-If 参数')
  const { congestionAssumption, ...area } = input as TimingWhatIfRequest
  if (!matches(schemas.whatIf, { congestionAssumption }))
    throw Error('请检查布线拥塞参数')
  return { ...parseAreaWhatIf(area), congestionAssumption }
}

export function parseTimingMeasurement(value: unknown, profile: TimingProfile) {
  const m = value as EccTimingMeasurementV1
  if (
    !matches(schemas.measurement, value) ||
    m.profileId !== profile ||
    m.synthesisStrategy !== (profile === 'fast-timing-v1' ? 'DELAY 1' : 'DELAY 4') ||
    m.provenance.sdcDigest !== m.sdcSummary.sdcDigest ||
    (m.areaMeasurement &&
      (m.areaMeasurement.profileId !== profile ||
        m.areaMeasurement.synthesisStrategy !== m.synthesisStrategy ||
        m.areaMeasurement.inputDigest !== m.inputDigest ||
        m.areaMeasurement.topModule !== m.topModule)) ||
    (m.status === 'complete'
      ? !m.postSynthSta || !m.areaMeasurement
      : m.postSynthSta || m.criticalPaths.length)
  )
    throw Error('ECC 时序数据不完整或与综合快照不一致。')
  return m
}

// Keep the cross-process summary small. Never expose a netlist or treat a projection as signoff.
export function summarizePpa(result: TimingEstimateResult, goal?: number) {
  const { measurement: m, timingAnalysis: a, physicalEstimate: area } = result
  const sta = a.measuredPostSynth
  const bands = a.postRouteReference
  const rec = area?.scenarios?.recommended
  const worst = m.criticalPaths[0]
  const target = goal ?? sta?.targetFrequencyMhz ?? m.sdcSummary.targetFrequencyMhz
  const hints: string[] = []
  const status =
    m.areaMeasurement &&
    ['unmapped_memory', 'unresolved_blackbox'].includes(m.areaMeasurement.status)
      ? m.areaMeasurement.status
      : m.status
  if (status === 'unmapped_memory')
    hints.push('unmapped_memory · 存储器未映射，请检查同步读写模板或绑定 SRAM 宏。')
  else if (status === 'unresolved_blackbox')
    hints.push('unresolved_blackbox · 补齐缺失的 RTL 模块或 IP 时序库。')
  else if (status !== 'complete') hints.push(status + ' · 请检查顶层、时钟端口及 SDC。')
  if (
    (sta?.maxLogicLevels ?? worst?.logicLevels ?? 0) >= 12 ||
    worst?.bottleneckHint === 'logic_depth'
  )
    hints.push('组合逻辑较深，建议拆分运算、插入流水寄存器并对齐有效信号。')
  if (bands && target && bands.expected.estimatedPostRouteFmaxMhz < target)
    hints.push('布线后预期频率低于目标 ' + target + ' MHz，请缩短关键路径后复测。')
  return {
    snapshotId: result.snapshotId,
    profile: m.profileId,
    status,
    target,
    projection: a.scenarioMode === 'fixed_netlist_projection',
    verifiedSignoffFmaxMhz: null,
    wns: sta?.setupWnsNs,
    tns: sta?.setupTnsNs,
    fmax: sta?.postSynthFmaxMhz,
    mapped: m.areaMeasurement?.mappedStdCellAreaUm2,
    die: rec?.implementationDieBbox.areaUm2,
    coreUtil: rec?.recommendedCoreUtil,
    path: worst && {
      startpoint: worst.startpoint.slice(0, 256),
      endpoint: worst.endpoint.slice(0, 256),
      levels: worst.logicLevels,
      hint: worst.bottleneckHint,
    },
    levels: sta?.maxLogicLevels,
    expected: bands?.expected.estimatedPostRouteFmaxMhz,
    low: bands?.conservative.estimatedPostRouteFmaxMhz,
    high: bands?.optimistic.estimatedPostRouteFmaxMhz,
    scope: a.rtlRecommendations.find((r) => r.code === 'IO_CONSTRAINTS_MISSING')?.message,
    hints,
  }
}
export type PpaSummary = ReturnType<typeof summarizePpa>
export type PpaPreflightResult = {
  estimate?: PpaSummary
  error?: string
  ecos_error?: EcosError
}
