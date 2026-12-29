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

function pathScope(
  groups: PostSynthSta['pathGroups'],
  top: EccTimingMeasurementV1['criticalPaths'][number] | undefined,
  delay: number,
) {
  // The top-N list can miss constrained groups. Use it only for the limiting path breakdown.
  const constrained = groups.filter((g) => g.pathCount > 0)
  const hasIo = constrained.some((g) => g.group !== 'reg2reg')
  // Prefer the reported path when several groups tie on slack.
  let limiting = constrained.find((g) => g.group === top?.pathGroup)
  for (const group of constrained) {
    if (
      group.worstSlackNs != null &&
      group.worstSlackNs < (limiting?.worstSlackNs ?? Infinity)
    )
      limiting = group
  }
  const ioLimited = limiting != null && limiting.group !== 'reg2reg'
  let internalDelay = delay
  if (ioLimited && top && top.pathGroup === limiting?.group) {
    const { cellDelayNs, netDelayNs = 0 } = top
    const logicAndNet = cellDelayNs + netDelayNs
    if (
      Number.isFinite(cellDelayNs) &&
      cellDelayNs >= 0 &&
      netDelayNs >= 0 &&
      logicAndNet <= delay
    )
      internalDelay = logicAndNet
  }
  return { hasIo, hasPaths: constrained.length > 0, ioLimited, internalDelay }
}

// ICS55 9T, four routing layers. These are explicit planning assumptions in
// percentage points, without calibration to a particular routed design.
function reference(
  input: PostSynthTimingAnalysisInput,
  levels: number | null,
  delay: number,
  internalDelay: number,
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
  function band(pct: number): TimingReferenceBand {
    // External I/O budgets stay fixed across routing scenarios.
    const path = delay + internalDelay * (pct / 100)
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
  const { hasIo, hasPaths, ioLimited, internalDelay } = pathScope(
    sta.pathGroups,
    m.criticalPaths[0],
    delay,
  )
  if (!hasIo) {
    const scope = hasPaths
      ? '仅约束了内部寄存器间路径（reg2reg-only）'
      : '未报告已约束的路径组'
    result.disclaimer += `本次${scope}，参考频率不覆盖 I/O。`
    suggest(
      'IO_CONSTRAINTS_MISSING',
      `${scope}。ICS55 9T 的签核频率常受 I/O 路径限制。请补充 set_input_delay 和 set_output_delay，再评估全芯片签核频率。`,
    )
  } else {
    result.disclaimer += '本次包含已约束的 I/O 路径，请核对接口约束是否完整。'
    if (ioLimited) {
      result.disclaimer +=
        internalDelay < delay
          ? '互连与时钟开销仅计入片内单元和网络延迟，外部预算保持不变。'
          : '未分离外部预算，按路径总延迟估算开销。'
    }
  }
  result.disclaimer +=
    'ICS55 9T 样本的综合角为 SS/125°C，布线后最差建立时间角为 TT/25°C，不能直接比较。'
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
  const bands = reference(input, maxLogicLevels, delay, internalDelay, period)
  result.postRouteReference = bands
  result.evidenceLevel =
    bands && hasIo && maxLogicLevels != null && !m.sdcSummary.isVirtualClock
      ? 'zero_wireload_sta_plus_model'
      : 'limited_evidence'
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
  if (ioLimited)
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
