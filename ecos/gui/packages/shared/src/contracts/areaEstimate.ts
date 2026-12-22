import { matches } from './estimateConstraints.ts'
import type {
  EccAreaMeasurementV1,
  PhysicalAreaEstimate,
  PhysicalAreaEstimateInput,
} from '@ecos/ai-core'
import schemas from './areaEstimate.schema.json'

export interface AreaRtlFile {
  path: string
  content: string
}
export interface AreaOptions {
  targetProfile: PhysicalAreaEstimateInput['targetProfile']
  aspectRatio?: number
  targetFrequencyMhz?: number
  signalIoCount?: number
  targetCoreUtil?: number
  utilization?: number
  overrideUtilizations?: PhysicalAreaEstimateInput['overrideUtilizations']
}
export type AreaRunRequest = AreaOptions & {
  topModule?: string
  clockPort?: string
  noClock?: boolean
} & (
    | { workspacePath: string; files?: never }
    | { files: AreaRtlFile[]; workspacePath?: never }
  )
export interface AreaWhatIfRequest extends AreaOptions {
  snapshotId: string
  hypotheticalMacros?: PhysicalAreaEstimateInput['hypotheticalMacros']
}
export interface AreaEstimateResult {
  snapshotId: string
  measurement: EccAreaMeasurementV1
  physicalEstimate: PhysicalAreaEstimate
  fit: {
    pricingMode: 'area_only'
    profile: AreaOptions['targetProfile']
    blockingReasons: string[]
    advisories: string[]
    disclaimer: string
  } | null
}
export interface AreaApplyProjectCoreUtilRequest {
  projectRoot: string
  coreUtil: number
}
export interface AreaApplyProjectCoreUtilResult {
  projectRoot: string
  coreUtil: number
}
export interface AreaEstimateApi {
  run(input: AreaRunRequest): Promise<AreaEstimateResult>
  whatIf(input: AreaWhatIfRequest): Promise<AreaEstimateResult>
  cancel(): Promise<void>
  pickDirectory(): Promise<string | null>
  pickFiles(): Promise<AreaRtlFile[]>
  applyProjectCoreUtil?(
    input: AreaApplyProjectCoreUtilRequest,
  ): Promise<AreaApplyProjectCoreUtilResult>
}

export function parseAreaRun(input: unknown): AreaRunRequest {
  if (!matches(schemas.run, input))
    throw Error('请检查预估参数、RTL 文件名和大小（合计 ≤ 2 MiB）')
  const request = input as AreaRunRequest
  if (
    !!request.workspacePath === !!request.files ||
    (request.clockPort && request.noClock)
  )
    throw Error('请选择单一 RTL 来源和时钟模式')
  if (request.files) {
    let bytes = 0
    const names = new Set<string>()
    for (const file of request.files) {
      if (names.has(file.path) || file.content.includes('\0'))
        throw Error('RTL 文件重名或包含无效字符')
      names.add(file.path)
      bytes += new TextEncoder().encode(file.content).length
      if (bytes > 2097152) throw Error('RTL 文件总计不能超过 2 MiB')
    }
    if (!bytes) throw Error('请提供 RTL 源码')
  }
  return request
}
export function parseAreaWhatIf(input: unknown): AreaWhatIfRequest {
  if (!matches(schemas.whatIf, input)) throw Error('请检查 What-If 预估参数')
  return input as AreaWhatIfRequest
}
