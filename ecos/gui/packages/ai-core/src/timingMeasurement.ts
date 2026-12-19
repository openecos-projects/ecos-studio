import type { EccAreaMeasurementV1 } from './areaMeasurement.js'

export type TimingProfile = 'fast-timing-v1' | 'timing-opt-v1'
export type PathGroup = 'reg2reg' | 'in2reg' | 'reg2out' | 'in2out'

export interface PostSynthSta {
  corner: 'post_synthesis'
  wireloadModel: 'zero_wireload'
  targetFrequencyMhz: number
  clockPeriodNs: number
  setupWnsNs: number
  setupTnsNs: number
  setupNvp: number
  postSynthFmaxMhz: number | null
  verifiedSignoffFmaxMhz: null
  holdWnsNs: number | null
  holdTnsNs: number | null
  holdNvp: number | null
  drvViolations: { maxTransition: number; maxCapacitance: number; maxFanout: number }
  pathGroups: Array<{
    group: PathGroup
    worstSlackNs: number | null
    worstArrivalNs: number | null
    worstRequiredNs: number | null
    violatingCount: number
    pathCount: number
  }>
}

export interface EccTimingMeasurementV1 {
  schemaVersion: 'ecc-timing-measurement-v1'
  profileId: TimingProfile
  synthesisStrategy: 'DELAY 1' | 'DELAY 4'
  inputDigest: string
  status:
    | 'complete'
    | 'unmapped_memory'
    | 'unresolved_blackbox'
    | 'no_constrained_paths'
    | 'sta_failed'
    | 'failed'
    | 'resource_limit'
  topModule: string
  sdcSource: 'user_sdc' | 'generated_from_args' | 'auto_inferred'
  sdcSummary: {
    clockPort: string | null
    clockPeriodNs: number | null
    targetFrequencyMhz: number | null
    isVirtualClock: boolean
    sdcDigest: string | null
  }
  postSynthSta: PostSynthSta | null
  criticalPaths: Array<{
    rank: number
    pathGroup: PathGroup
    startpoint: string
    endpoint: string
    slackNs: number
    arrivalNs: number
    requiredNs: number
    logicLevels: number
    cellDelayNs: number
    netDelayNs: number
    bottleneckHint: 'logic_depth' | 'high_fanout' | 'macro_arc' | 'io_budget' | 'clean'
    topCells: Array<{ instance: string; master: string; delayNs: number }>
  }>
  areaMeasurement:
    | (EccAreaMeasurementV1 & {
        profileId: TimingProfile
        synthesisStrategy: 'DELAY 1' | 'DELAY 4'
      })
    | null
  warnings: string[]
  provenance: EccAreaMeasurementV1['provenance'] & { sdcDigest: string | null }
  resourceUsage: EccAreaMeasurementV1['resourceUsage']
}
