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
