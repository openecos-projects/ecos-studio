import type { EccTimingMeasurementV1, PostSynthSta } from './timingMeasurement.js'

export interface PostSynthTimingAnalysisInput {
  measurement: EccTimingMeasurementV1
  targetProfile?: 'mpc-frame' | 'mpw' | 'free'
  overrideTargetFrequencyMhz?: number | null
  congestionAssumption?: 'low' | 'typical' | 'high'
  scenarioMode?: 'measured_baseline' | 'fixed_netlist_projection'
}

export interface TimingReferenceBand {
  netAndClockOverheadPct: number
  estimatedPathDelayNs: number
  estimatedPostRouteWnsNs: number
  estimatedPostRouteFmaxMhz: number
  meetsTarget: 'likely' | 'marginal' | 'unlikely'
}

export interface PostSynthTimingAnalysis {
  status:
    | 'complete'
    | 'incomplete'
    | 'unmapped_memory'
    | 'no_constrained_paths'
    | 'sta_failed'
  verifiedSignoffFmaxMhz: null
  evidenceLevel: 'zero_wireload_sta_plus_model' | 'limited_evidence' | 'incomplete'
  scenarioMode: 'measured_baseline' | 'fixed_netlist_projection'
  requiresResynthesisForVerification: boolean
  measuredPostSynth:
    | (Pick<
        PostSynthSta,
        | 'targetFrequencyMhz'
        | 'clockPeriodNs'
        | 'setupWnsNs'
        | 'postSynthFmaxMhz'
        | 'drvViolations'
        | 'wireloadModel'
        | 'corner'
      > & {
        maxLogicLevels: number | null
        setupTnsNs: number | null
        setupNvp: number | null
        pathGroups: Array<
          Omit<PostSynthSta['pathGroups'][number], 'violatingCount'> & {
            violatingCount: number | null
          }
        >
      })
    | null
  postRouteReference: Record<
    'optimistic' | 'expected' | 'conservative',
    TimingReferenceBand
  > | null
  rtlRecommendations: Array<{ code: string; message: string }>
  disclaimer: string
}

const round = (n: number, digits = 4) => Number(n.toFixed(digits))

// ICS55 9T, four routing layers. These are explicit planning assumptions in
// percentage points, without calibration to a particular routed design.
function reference(
  input: PostSynthTimingAnalysisInput,
  levels: number | null,
  delay: number,
  period: number,
): PostSynthTimingAnalysis['postRouteReference'] {
  const area = input.measurement.areaMeasurement
  if (!area || input.measurement.provenance.pdkId.toLowerCase() !== 'ics55' || delay <= 0)
    return null
  const { fanoutP95, highFanoutNetCount } = area.structureFeatures
  const depth = Math.min(3, (levels ?? 0) / 10)
  const size = Math.min(3, Math.log10(1 + area.mappedStdCellCount / 100))
  const fanout = Math.min(4, fanoutP95 / 16 + Math.log10(1 + highFanoutNetCount))
  const template = { free: 0, mpw: 1, 'mpc-frame': 2 }[input.targetProfile ?? 'mpc-frame']
  const congestion = { low: -3, typical: 0, high: 3 }[
    input.congestionAssumption ?? 'typical'
  ]
  const center = round(22 + depth + size + fanout + template + congestion, 1)
  // Fixed external I/O budgets do not grow with routing congestion.
  const critical = input.measurement.criticalPaths[0]
  const internal =
    critical && critical.pathGroup !== 'reg2reg' && Number.isFinite(critical.cellDelayNs)
      ? Math.min(delay, Math.max(0, critical.cellDelayNs + (critical.netDelayNs ?? 0)))
      : delay
  function band(pct: number): TimingReferenceBand {
    const path = delay + (internal * pct) / 100
    const slack = period - path
    return {
      netAndClockOverheadPct: round(pct, 1),
      estimatedPathDelayNs: round(path),
      estimatedPostRouteWnsNs: round(slack),
      estimatedPostRouteFmaxMhz: round(1000 / path, 2),
      meetsTarget:
        Math.abs(slack) <= period * 0.05 ? 'marginal' : slack > 0 ? 'likely' : 'unlikely',
    }
  }
  return {
    optimistic: band(center - 6),
    expected: band(center),
    conservative: band(center + 6),
  }
}

export function analyzePostSynthTiming(
  input: PostSynthTimingAnalysisInput,
): PostSynthTimingAnalysis {
  const { measurement: m, overrideTargetFrequencyMhz: override } = input
  if (
    override != null &&
    (!Number.isFinite(override) || override <= 0 || !Number.isFinite(1000 / override))
  )
    throw new RangeError('Invalid target frequency')
  const sta = m.postSynthSta
  const changed = sta != null && override != null && override !== sta.targetFrequencyMhz
  const result: PostSynthTimingAnalysis = {
    status: 'incomplete',
    verifiedSignoffFmaxMhz: null,
    evidenceLevel: 'incomplete',
    scenarioMode: changed
      ? 'fixed_netlist_projection'
      : (input.scenarioMode ?? 'measured_baseline'),
    requiresResynthesisForVerification: changed,
    measuredPostSynth: null,
    postRouteReference: null,
    rtlRecommendations: [],
    disclaimer:
      '综合后零线负载 STA + ICS55 9T 四层金属后端开销参考，仅供规划，非签核 STA，不构成频率保证。请以布线后寄生参数提取与签核结果为准。',
  }
  const suggest = (code: string, message: string) =>
    result.rtlRecommendations.push({ code, message })
  if (m.status !== 'complete' || !sta || !(sta.clockPeriodNs > 0)) {
    if (
      m.status === 'unmapped_memory' ||
      m.status === 'no_constrained_paths' ||
      m.status === 'sta_failed'
    )
      result.status = m.status
    if (m.status === 'unmapped_memory')
      suggest('memory', '绑定 SRAM 宏，避免存储器展开为寄存器。')
    else if (m.status === 'unresolved_blackbox')
      suggest('blackbox', '补齐黑盒模块与宏时序库。')
    else suggest('constraints', '检查顶层、时钟端口和 SDC，确认路径已约束。')
    return result
  }

  const period = changed ? 1000 / override : sta.clockPeriodNs
  const shift = period - sta.clockPeriodNs
  const slack = sta.setupWnsNs + shift
  const delay = sta.clockPeriodNs - sta.setupWnsNs
  const levels = m.criticalPaths.reduce((n, p) => Math.max(n, p.logicLevels), 0)
  const maxLogicLevels = m.criticalPaths.length ? levels : null
  result.status = 'complete'
  result.measuredPostSynth = {
    corner: 'post_synthesis',
    wireloadModel: 'zero_wireload',
    targetFrequencyMhz: override ?? sta.targetFrequencyMhz,
    clockPeriodNs: period,
    setupWnsNs: changed ? round(slack, 10) : slack,
    // Top-N paths cannot establish aggregate violations after retargeting.
    setupTnsNs: changed ? (slack >= 0 ? 0 : null) : sta.setupTnsNs,
    setupNvp: changed ? (slack >= 0 ? 0 : null) : sta.setupNvp,
    postSynthFmaxMhz: delay > 0 ? round(1000 / delay, 2) : null,
    maxLogicLevels,
    drvViolations: { ...sta.drvViolations },
    pathGroups: sta.pathGroups.map((g) => ({
      ...g,
      worstRequiredNs: g.worstRequiredNs == null ? null : g.worstRequiredNs + shift,
      worstSlackNs: g.worstSlackNs == null ? null : g.worstSlackNs + shift,
      violatingCount: !changed
        ? g.violatingCount
        : g.worstSlackNs != null && g.worstSlackNs + shift < 0
          ? null
          : 0,
    })),
  }
  const bands = reference(input, maxLogicLevels, delay, period)
  result.postRouteReference = bands
  result.evidenceLevel =
    bands && maxLogicLevels != null && !m.sdcSummary.isVirtualClock
      ? 'zero_wireload_sta_plus_model'
      : 'limited_evidence'
  if (
    !sta.pathGroups.some(
      (g) => g.pathCount > 0 && ['in2reg', 'reg2out', 'in2out'].includes(g.group),
    )
  ) {
    result.evidenceLevel = 'limited_evidence'
    result.disclaimer +=
      '未约束 I/O，仅反映寄存器间路径（reg2reg-only），不能代表全芯片频率。'
    suggest(
      'IO_CONSTRAINTS_MISSING',
      'ICS55 9T 签核常受 I/O 路径限制。请在 SDC 中按接口预算设置 set_input_delay 和 set_output_delay 后复测。',
    )
  }
  const features = m.areaMeasurement?.structureFeatures
  if (levels > 20 || m.criticalPaths.some((p) => p.bottleneckHint === 'logic_depth'))
    suggest(
      'logic_depth',
      '在长组合链或多级选择器之间插入流水线寄存器，并同步调整有效信号。',
    )
  if (
    (features?.highFanoutNetCount ?? 0) > 0 ||
    (features?.fanoutP95 ?? 0) >= 32 ||
    sta.drvViolations.maxFanout ||
    m.criticalPaths.some((p) => p.bottleneckHint === 'high_fanout')
  )
    suggest('high_fanout', '按负载分区复制使能寄存器，检查高扇出网络的缓冲树。')
  const worst = sta.pathGroups
    .filter((g) => g.pathCount > 0 && g.worstSlackNs != null)
    .sort((a, b) => Number(a.worstSlackNs) - Number(b.worstSlackNs))[0]
  const dominant = worst?.group ?? m.criticalPaths[0]?.pathGroup
  if (dominant && dominant !== 'reg2reg')
    suggest('io_budget', '核对输入输出延迟预算，尝试在模块边界寄存输入或输出。')
  if (m.criticalPaths.some((p) => p.bottleneckHint === 'macro_arc'))
    suggest('macro_arc', '检查宏的时序弧，在宏端口前后增加寄存级。')
  if (
    m.profileId === 'fast-timing-v1' &&
    (slack <= period * 0.1 || (bands && bands.expected.meetsTarget !== 'likely'))
  )
    suggest('timing_opt', '尝试 timing-opt-v1（DELAY 4）重新综合，比较关键路径。')
  return result
}
