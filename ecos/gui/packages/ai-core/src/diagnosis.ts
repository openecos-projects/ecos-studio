import { normalizeAutopilotStepToken, retiredAdvice } from './flowSteps.js'
import type { ResolvedAgentPriors } from './agentPriors.js'
import type {
  AiActionSuggestion,
  AiExperienceMode,
  AiKnownCaseMatch,
  AiFailureTriageSummary,
  AiRepairFieldSpec,
} from './contracts.js'
import { sanitizePriorText } from './playbook.js'
import { boundedCoreUtilStep } from './physicalEvidence.js'
import { parsePlacementFailure } from './ppaSolver.js'

export { parsePlacementFailure }

// Only these ECC parameters can become editable fields. Never forward arbitrary
// parameter keys, commands, or values from a log, notice or suggested action.
export const GUIDED_REPAIR_KNOBS = {
  'floorplan.core_util': {
    valueType: 'number',
    label: '核心区利用率',
    min: 0.01,
    max: 1,
    step: 0.01,
  },
  'place.target_density': {
    valueType: 'number',
    label: '目标布局密度',
    min: 0.1,
    max: 1,
    step: 0.01,
  },
  'cts.max_fanout': {
    valueType: 'number',
    label: '时钟最大扇出',
    min: 1,
    max: 200,
    step: 1,
  },
  'design.frequency_mhz': {
    valueType: 'number',
    label: '目标频率',
    min: 1,
    max: 10000,
    step: 1,
    unit: 'MHz',
  },
  'sta.max_parallel_corners': {
    valueType: 'number',
    label: '并行时序角数量',
    min: 1,
    max: null,
    step: 1,
  },
  'cts.skew_bound': {
    label: '时钟偏斜上限',
    min: 0.04,
    max: 0.06,
    step: 0.01,
    unit: 'ns',
    valueType: 'number',
  },
  'routing.repair_antenna': { label: '自动修复天线效应', valueType: 'boolean' },
  'synthesis.strategy': {
    label: '综合优化策略',
    valueType: 'string',
    choices: ['AREA 0', 'AREA 2', 'BALANCE 2', 'DELAY 0', 'DELAY 4'],
  },
} satisfies Record<string, Partial<AiRepairFieldSpec>>
type Knob = keyof typeof GUIDED_REPAIR_KNOBS
type NumericKnob = Exclude<Knob, 'routing.repair_antenna' | 'synthesis.strategy'>

const findings = {
  hold: {
    kind: 'timing',
    category: 'hold',
    rootCauseLabel: '数据变化过早',
    summary: '检查保持时间（Hold）违例的短路径，确认数据在时钟沿后保持稳定。',
  },
  antenna: {
    kind: 'antenna',
    category: 'antenna',
    rootCauseLabel: '天线效应违例',
    summary: '核对违规网络和保护二极管，检查布线时是否已启用天线修复。',
  },
  area_infeasible: {
    kind: 'congestion',
    category: 'area_infeasible',
    rootCauseLabel: '核心区空间不足',
    summary: '核对实际单元面积与可用核心区面积，为后续插入的单元预留空间。',
  },
  setup: {
    kind: 'timing',
    category: 'setup',
    rootCauseLabel: '数据到达过晚',
    summary: '检查建立时间（Setup）最差的路径，区分逻辑和布线延迟。',
  },
  drc: {
    kind: 'congestion',
    category: 'drc',
    rootCauseLabel: '版图违反制造规则',
    summary: '按规则和金属层定位 DRC 违规，先检查最集中的区域。',
  },
} as const

const deepLogic =
  /logic[ _.-]*(?:depth|levels|dominated)|deep[ _.-]*logic|critical[ _.-]*path.*depth/i
const setupFailure =
  /timing[ _.-](?:violation|fail|not met)|setup[ _.-]+(?:violation|fail|slack|wns|shortfall|timing)|negative slack|wns\s*[:=]?\s*-/i

export function utilizationOverflow(evidence: string): number | null {
  const physicalTool =
    /placeopt|dreamplace|sizer|input_error|tool_error|utilization_overflow/i.test(
      evidence,
    )
  for (const match of evidence.matchAll(
    /\butilization\s*(?:is|[:=])?\s*(\d+(?:\.\d+)?)\s*%([^\n]*)/gi,
  )) {
    const percent = Number(match[1])
    if (
      percent > 99 &&
      Number.isFinite(percent) &&
      (physicalTool || /(?:larger than|exceeds?|>)\s*99(?:\.0+)?\s*%/i.test(match[2]))
    )
      return percent
  }
  return null
}

export function utilizationRescue(current?: number | null) {
  const target = boundedCoreUtilStep(current)
  if (current == null || target == null) return null
  return { target, expansion: Math.round((current / target - 1) * 100) }
}

export function inspectStepFailureEvidence(stepId: string, evidence: string) {
  stepId = normalizeAutopilotStepToken(stepId)
  const sources = (category: string, rootCauseLabel: string, summary: string) =>
    ({ kind: 'sources', category, rootCauseLabel, summary }) as const
  if (
    /out[ _-]of[ _-]memory|\boom\b|oom_killed|bad_alloc|MemoryError|cannot allocate memory/i.test(
      evidence,
    )
  ) {
    return {
      kind: 'general',
      category: 'oom',
      rootCauseLabel: '运行内存不足',
      summary: '检查任务内存上限与峰值，减少并行任务后再运行。',
    } as const
  }
  const overflow = utilizationOverflow(evidence)
  if (overflow !== null)
    return {
      kind: 'congestion',
      category: 'utilization_overflow',
      rootCauseLabel: '标准单元利用率溢出',
      summary: `实测利用率 ${overflow}%。固定框架请先核对可用面积，勿自动扩框。`,
    } as const
  if (
    /^(?:lec(?:@.*)?|post_route_lec|logic_equivalence)$/.test(stepId) ||
    /not[ _.-]+equivalent|non[ _.-]*equivalen|equivalence[ _.-]+check[ _.-]+fail|lec[ _.-]+(?:fail|mismatch)/i.test(
      evidence,
    )
  ) {
    return sources(
      'lec',
      '逻辑等价性检查失败',
      '逻辑等价性 (LEC) 未通过：综合或优化后网表与原始 RTL 行为不一致，请排查多驱动、不定态或黑盒模块。',
    )
  }
  if (/mpc[_-]?66.*width|port[ _.-]*width|width[ _.-]*mismatch/i.test(evidence)) {
    const detail = /mpc[_-]?66/i.test(evidence)
      ? 'MPC66 的 io_in、io_out 和 io_oe 均为 66 位。'
      : ''
    return sources(
      'port_width',
      '端口位宽不匹配',
      '端口位宽不匹配，请核对 RTL 端口声明与接口规范。' + detail,
    )
  }
  if (
    /unconstrained|zero_clock_sinks|no clocks|missing clock|create_clock|sdc.*(?:error|mismatch|invalid|unbound)/i.test(
      evidence,
    ) ||
    /(?:clock|port).{0,60}(?:unbound|missing|not[ _.-]*found|mismatch|unmatched)/i.test(
      evidence,
    )
  ) {
    return sources(
      'clock_unbound',
      '时钟约束未生效',
      '时钟约束或端口未匹配：请核对 SDC 中的 create_clock 与顶层时钟端口名。',
    )
  }
  if (
    /multi(?:ple)?[ _.-]*(?:conflicting[ _.-]*)?driver|multiply driven/i.test(evidence)
  ) {
    return sources(
      'multi_driver',
      '同一信号被多处驱动',
      'RTL 存在多驱动，请检查同一信号是否被多个 always 块或连续赋值同时驱动。',
    )
  }
  if (/combinational[ _.-]*(?:logic[ _.-]*)?loop|logic[ _.-]*loop/i.test(evidence)) {
    return sources(
      'combinational_loop',
      '组合逻辑环路',
      'RTL 存在组合逻辑环路，请检查信号反馈路径，消除组合逻辑中的循环依赖。',
    )
  }
  if (/(?:^|[^a-z])latch(?:es)?(?:$|[^a-z])/i.test(evidence)) {
    return sources(
      'latch',
      '意外的锁存器',
      'RTL 推断出锁存器 (Latch)，请检查组合逻辑的 if 和 case 分支是否完整赋值。',
    )
  }
  if (
    /not synthesizable|unsynthesizable|non[ _.-]*synthesizable|synthesizability/i.test(
      evidence,
    )
  ) {
    return sources(
      'non_synthesizable',
      '代码无法综合',
      'RTL 可综合性检查未通过，请根据报错位置检查综合工具不支持的语法或仿真语句。',
    )
  }
  if (
    /macro.*(?:overlap|bounds|outside|collision|channel)|out[ _.-]*of[ _.-]*core|narrow[ _.-]*channel|channel.*too narrow/i.test(
      evidence,
    )
  ) {
    return {
      kind: 'macros',
      category: 'macro_channel',
      rootCauseLabel: '宏单元重叠或通道不足',
      summary: '请检查宏单元是否重叠、超出核心区或通道过窄，调整位置并为布线预留间距。',
    } as const
  }
  if (stepId === 'emir' || /emir|ir[ _.-]*drop|pdn|electromigration/i.test(evidence)) {
    return {
      kind: 'power',
      category: 'emir_pdn',
      rootCauseLabel: '供电网络异常',
      summary:
        '请在电源分析中检查 IR Drop 和电迁移热点，核对供电网络 (PDN) 连通性、电源条带宽度、间距和过孔数量。',
    } as const
  }
  if (/hold[ _.-]*(?:violation|fail|slack|wns|timing)|保持时间违例/i.test(evidence)) {
    return findings.hold
  }
  if (
    stepId === 'antenna_check' ||
    /antenna[ _.-]*(?:violation|fail|error|check)|天线效应/i.test(evidence)
  ) {
    return findings.antenna
  }
  if (/congestion|unrouted|routing overflow/i.test(evidence)) {
    return {
      kind: 'congestion',
      category: 'congestion',
      rootCauseLabel: '布线通道不足',
      summary: '查看拥塞热点，检查单元密度和可用布线通道。',
    } as const
  }
  if (
    parsePlacementFailure(evidence).areaInfeasible ||
    /area[_ .-]?(?:infeasible|overflow|insufficient)|density[_ .-]infeasible|insufficient.*area|geometry_invalid|overlap_or_fixed_conflict|utilization.*(?:exceed|too high)/i.test(
      evidence,
    )
  ) {
    return findings.area_infeasible
  }
  if (
    /clock[ _.-]*(?:skew|fanout)|cts[ ._-].*(?:fanout|skew)/i.test(evidence) ||
    (stepId === 'cts' && /fanout|skew/i.test(evidence))
  ) {
    return {
      kind: 'timing',
      category: 'clock_skew',
      rootCauseLabel: '时钟树负载或偏斜过大',
      summary: '检查时钟树分支的负载与到达时间差。',
    } as const
  }
  if (deepLogic.test(evidence) || setupFailure.test(evidence)) {
    return findings.setup
  }
  if (
    stepId === 'drc' ||
    /(?:^|[^a-z])drc(?:$|[^a-z])|design rule violation/i.test(evidence)
  ) {
    return findings.drc
  }
  return null
}

interface RepairNotice {
  code: string
  level?: string
  values?: { target?: number; utilization?: number }
}

export function buildGuidedRepairPlan(
  stepId: string,
  evidence: string,
  params: Record<string, unknown> = {},
  notice?: RepairNotice,
) {
  const cause = inspectStepFailureEvidence(stepId, evidence)
  return repairFor({ category: cause?.category, stepId, evidence, params, notice })
}

function repairFor({
  category,
  stepId,
  evidence,
  params = {},
  notice,
  setupWns,
}: {
  category?: string
  stepId: string
  evidence: string
  params?: Record<string, unknown>
  notice?: RepairNotice
  setupWns?: number | null
}) {
  stepId = normalizeAutopilotStepToken(stepId)
  function setting(key: Knob) {
    const value = params[key]
    if (typeof value === 'string' || typeof value === 'boolean') return value
    return typeof value === 'number' && Number.isFinite(value) ? value : null
  }
  function current(key: NumericKnob) {
    const value = setting(key)
    return typeof value === 'number' ? value : null
  }
  function field(
    key: NumericKnob,
    value: number,
    rationale: string,
    fallback?: number,
  ): AiRepairFieldSpec {
    const spec = GUIDED_REPAIR_KNOBS[key]
    const recommendedValue = Math.min(
      spec.max ?? Infinity,
      Math.max(spec.min, Number(value.toFixed(2))),
    )
    return {
      key,
      ...spec,
      valueType: 'number',
      currentValue: current(key) ?? fallback ?? null,
      recommendedValue,
      rationale,
    }
  }
  function plan(
    rerunFromStep: string,
    summary: string,
    fields: AiRepairFieldSpec[],
    preferFork = true,
  ) {
    const changes = fields.filter((item) => item.recommendedValue !== item.currentValue)
    return changes.length ? { summary, preferFork, rerunFromStep, fields: changes } : null
  }
  const util = current('floorplan.core_util')
  const density = current('place.target_density')

  if (notice?.level?.toLowerCase() === 'info') return null
  if (notice?.code === 'place.target_density_ignored') {
    const measured = notice.values?.utilization ?? numberFromUtilization(evidence) ?? util
    const target = density ?? notice.values?.target
    if (
      measured == null ||
      !Number.isFinite(measured) ||
      measured <= 0 ||
      measured > 1 ||
      (target != null && target >= measured)
    )
      return null
    return plan(
      'placement',
      '将目标密度提高到实际利用率以上。',
      [
        field(
          'place.target_density',
          Math.ceil(measured * 20) / 20,
          '目标密度低于实际利用率时，布局工具会忽略该设置。',
          target,
        ),
      ],
      false,
    )
  }
  if (category === 'oom' && stepId === 'sta') {
    return plan(
      'sta',
      '减少并行时序分析的内存占用。',
      [field('sta.max_parallel_corners', 1, '逐个分析时序角可降低峰值内存。')],
      false,
    )
  }
  if (stepId === 'macro_placement' || /manual_placement/i.test(evidence)) return null
  if (
    (!notice || notice.level === 'error') &&
    (!stepId || ['sta', 'routing', 'timing_optimization', 'cts'].includes(stepId)) &&
    category === 'hold'
  ) {
    const skew = current('cts.skew_bound')
    if (skew !== null && skew <= 0.05) return null
    return plan('cts', '收紧时钟偏斜上限，并复查保持时间和建立时间。', [
      field('cts.skew_bound', 0.05, '调整时钟树后，重新布线并复查各时序角的短路径。'),
    ])
  }
  if (
    category === 'antenna' &&
    (!notice || /antenna[ _.-]*(?:violation|fail|error)/i.test(evidence))
  ) {
    const key = 'routing.repair_antenna'
    const currentValue = setting(key)
    if (currentValue === 'true' || currentValue === true) return null
    return plan('routing', '启用天线效应修复并重新布线。', [
      {
        key,
        ...GUIDED_REPAIR_KNOBS[key],
        currentValue,
        recommendedValue: true,
        rationale: '启用布线工具的天线修复，再次检查违规数量。',
      },
    ])
  }
  if (category === 'utilization_overflow') {
    const rescue = utilizationRescue(util)
    if (
      !rescue ||
      utilizationOverflow(evidence) == null ||
      params['floorplan.die_builder.mode'] === 'die_size' ||
      /mpc-frame/i.test(evidence)
    )
      return null
    const estimate =
      rescue.expansion === null ? '' : `，等单元面积下预计核心面积 +${rescue.expansion}%`
    return plan(
      'pre_floorplan',
      '派生低利用率工作区' + estimate + '。固定框架请先检查面积限制。',
      [field('floorplan.core_util', rescue.target, '降低目标利用率并保留原时钟约束。')],
    )
  }
  // A generic error string cannot establish a persistent routing bottleneck.
  if (category === 'congestion' && density != null && util != null && density > util) {
    return plan('placement', '检查局部拥塞热点并对照布局密度。', [
      field(
        'place.target_density',
        Math.max(util, density - 0.05),
        '保持外形，检查单元分布和可用布线通道。',
      ),
    ])
  }
  if (category === 'clock_skew') {
    return plan('cts', '降低时钟树分支的负载。', [
      field(
        'cts.max_fanout',
        Math.floor((current('cts.max_fanout') ?? 32) / 2),
        '减少单个时钟缓冲器驱动的负载数量。',
      ),
    ])
  }
  if (
    category === 'setup' &&
    ['synthesis', 'placement', 'cts', 'routing', 'timing_optimization'].includes(
      stepId,
    ) &&
    deepLogic.test(evidence)
  ) {
    const key = 'synthesis.strategy'
    const currentValue = setting(key)
    if (currentValue !== 'DELAY 4')
      return plan('synthesis', '关键路径逻辑过深，先尝试延迟优先的综合策略。', [
        {
          key,
          ...GUIDED_REPAIR_KNOBS[key],
          currentValue,
          recommendedValue: 'DELAY 4',
          rationale: '优先优化组合逻辑延迟，若仍不收敛，请检查流水线分级或放宽目标频率。',
        },
      ])
  }
  const frequency = current('design.frequency_mhz')
  if (
    category === 'setup' &&
    frequency !== null &&
    frequency > 1 &&
    !/hold/i.test(evidence) &&
    ((setupWns ?? 0) < 0 || setupFailure.test(evidence))
  ) {
    return plan('synthesis', '在新分支中验证较低的目标频率。', [
      field(
        'design.frequency_mhz',
        Math.floor(frequency / 1.15),
        '放宽时钟周期以增加建立时间裕量，请核对设计频率要求。',
      ),
    ])
  }
  return null
}

function numberFromUtilization(message: string) {
  const match = /utilization\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(%?)/i.exec(message)
  return match ? Number(match[1]) / (match[2] ? 100 : 1) : null
}

export interface CaseEvidence {
  category?: string | null
  failedStep?: string | null
  errorText?: string | null
  stdCellUtilization?: number | null
  drcCount?: number | null
  holdWns?: number | null
  setupWns?: number | null
}

export function matchKnownCase(
  input: CaseEvidence,
  priors?: ResolvedAgentPriors,
): AiKnownCaseMatch | null {
  const hints = priors?.active ? priors.playbookHints : undefined
  const guard = priors?.preRoutePruneGates.sampleCount
    ? priors.preRoutePruneGates.stdUtGuard
    : 0.85
  function advice(hint: string | null | undefined, fallback: string) {
    const calibrated =
      retiredAdvice.test(hint ?? '') || /core_util|enable_timing/i.test(hint ?? '')
        ? ''
        : sanitizePriorText(hint ?? '')
    return calibrated ? { advice: calibrated, calibrated: true } : { advice: fallback }
  }
  const text = [input.category, input.failedStep, input.errorText].join(' ')
  if (
    /mpc[_-]?66/i.test(text) &&
    /port|contract|interface|width|sequential|端口|位宽|时序电路/i.test(text)
  ) {
    return {
      caseId: 'ics55_mpc66_contract',
      title: 'MPC66 接口不匹配',
      advice:
        'ICS55 9T MPC66 槽位要求严格五端口（clock / reset / io_in[65:0] / io_out[65:0] / io_oe[65:0]）且须为时序电路。',
    }
  }
  if (
    /\bsdc\b|sdc_|create_clock|unconstrained|missing.clock|未约束|时钟约束/i.test(text)
  ) {
    return {
      caseId: 'ics55_sdc_clock',
      title: '时钟约束未生效',
      advice:
        '检查 SDC 中 create_clock 绑定的端口名是否与顶层 Verilog 完全一致（纯组合电路请勾选无时钟模式）。',
    }
  }
  if (
    /macro.{0,32}(?:overlap|channel|placement|halo|collision)|narrow.channel|宏.{0,12}(?:重叠|通道)/i.test(
      text,
    )
  ) {
    return {
      caseId: 'ics55_macro_channel',
      title: '宏单元间距不足',
      ...advice(
        hints?.macroChannelAdvice,
        'ICS55 9T 硬核 Macro（如 PLL/SRAM）周围建议预留 >=15µm 通道与 Halo，避免局部布线拥塞和 DRC 聚集。',
      ),
    }
  }
  if (/antenna|天线/i.test(text.replace(/lvs_or_antenna/gi, ''))) {
    return {
      caseId: 'ics55_antenna',
      title: '天线效应违例',
      advice:
        '开启 routing.repair_antenna=true 插入保护二极管，从 routing 步骤续跑即可保留前序布局成果。',
    }
  }
  if (/emir|ir[ _-]?drop|electromigration|\bpdn\b|电压降/i.test(text)) {
    return {
      caseId: 'ics55_emir_pdn',
      title: '供电网络压降',
      advice:
        '优先加密 PDN 供电条带间距（减小 pitch）或加宽高层电源金属，再重跑 PDN 与 EMIR。',
    }
  }
  if (
    (input.stdCellUtilization ?? 0) >= guard ||
    parsePlacementFailure(text).areaInfeasible ||
    /area[_ ]?infeasible|DPL[-_ ]?\d*.*(?:fail|overflow|legaliz)|legaliz\w*.*(?:overflow|fail)|布局溢出/i.test(
      text,
    )
  ) {
    return {
      caseId: 'ics55_density_cliff',
      title: '标准单元密度过高',
      ...advice(
        hints?.densityCliffAdvice,
        '请检查 CTS 后的实测标准单元利用率、路由分层溢出与最终 DRC 总数。高密度只能提示风险。',
      ),
    }
  }
  if ((input.holdWns ?? 0) < 0 || /(?:^|\W|_)hold(?:\W|_|$)|保持时间/i.test(text)) {
    return {
      caseId: 'ics55_hold_bloat',
      title: '短路径保持时间违例',
      ...advice(
        hints?.holdBloatAdvice,
        'ICS55 9T 短路径 Hold 违例优先通过 cts.skew_bound=0.05 与 cts.max_fanout 平衡修复，避免过度降频。',
      ),
    }
  }
  if (
    (input.setupWns ?? 0) < 0 &&
    /logic|depth|levels|MHz|frequency|rtl_hard_bottleneck|逻辑|频率/i.test(text)
  ) {
    return {
      caseId: 'ics55_setup_logic_depth',
      title: '关键路径逻辑过深',
      ...advice(
        hints?.setupStrategyAdvice,
        'ICS55 9T 典型组合逻辑每级约 0.12–0.18ns，若超预算 20% 以上，建议先采用 synthesis.strategy=DELAY 4 或在 RTL 关键路径插一级流水。',
      ),
    }
  }
  return null
}

interface TriageInput extends CaseEvidence {
  stepLabel?: string | null
  experienceMode?: AiExperienceMode
  currentParams?: Record<string, unknown>
}

const interruptions = {
  infra: '运行环境异常',
  timeout: '运行超时',
  tool_crash: '工具异常退出',
}

function measuredFailure(input: CaseEvidence, knownCase: AiKnownCaseMatch | null) {
  switch (knownCase?.caseId) {
    case 'ics55_density_cliff':
      return parsePlacementFailure(input.errorText ?? '').areaInfeasible
        ? findings.area_infeasible
        : null
    case 'ics55_hold_bloat':
      return findings.hold
    case 'ics55_antenna':
      return findings.antenna
    case 'ics55_setup_logic_depth':
      return findings.setup
  }
  if (knownCase) return null
  if ((input.setupWns ?? 0) < 0) return findings.setup
  if ((input.drcCount ?? 0) > 0) return findings.drc
  return null
}

export function buildFailureTriageSummary(
  input: TriageInput,
  priors?: ResolvedAgentPriors,
): AiFailureTriageSummary {
  const step = input.failedStep ?? ''
  const label = input.stepLabel || step || '当前流程'
  const interruption =
    input.category === 'infra' ||
    input.category === 'timeout' ||
    input.category === 'tool_crash'
      ? interruptions[input.category]
      : null
  const text = [input.category, input.errorText].filter(Boolean).join('\n')
  const inspection = interruption ? null : inspectStepFailureEvidence(step, text)
  const knownCase =
    interruption || inspection?.category === 'oom' ? null : matchKnownCase(input, priors)
  // Use measurements only when the log did not identify a more specific failure.
  const cause = interruption ? null : (inspection ?? measuredFailure(input, knownCase))
  const plan =
    cause &&
    repairFor({
      category: cause.category,
      stepId: step,
      evidence: text,
      params: input.currentParams,
      setupWns: input.setupWns,
    })
  const category =
    cause?.category === 'utilization_overflow'
      ? cause.category
      : input.category || cause?.category || knownCase?.caseId || 'unknown'
  const rootCauseLabel =
    interruption ??
    cause?.rootCauseLabel ??
    knownCase?.title ??
    '需要更多日志才能确认原因'
  const beginner = input.experienceMode !== 'expert'
  const plainConclusion = beginner
    ? '先说结论：' + label + ' 没有通过，' + rootCauseLabel + '。'
    : label + ' · ' + rootCauseLabel
  const recommendedNextStep = interruption
    ? '先检查任务日志和运行环境，确认恢复后再重试。'
    : (plan?.summary ??
      cause?.summary ??
      knownCase?.advice ??
      '打开步骤日志，找出第一条错误及其前后的上下文。')
  const fallbackStep = plan
    ? cause?.summary
    : '如果仍无法定位，请提供报错附近的日志，请 AI 协助排查。'
  const quickPrompt =
    '请' +
    (beginner ? '用通俗语言' : '结合日志和实测指标') +
    '排查 ' +
    label +
    ' 失败的原因，' +
    '核实“' +
    rootCauseLabel +
    '”并给出安全的修复和验证步骤。'
  const actions: AiActionSuggestion[] = []
  if (step)
    actions.push({ id: 'step', kind: 'jump_step', stepId: step, label: '查看失败步骤' })
  if (
    cause?.kind === 'macros' ||
    cause?.kind === 'congestion' ||
    cause?.kind === 'antenna'
  ) {
    actions.push({
      id: 'layout',
      kind: 'jump_layout',
      stepId: step || undefined,
      label: '查看布局',
    })
  }
  if (plan) {
    actions.push({
      id: 'fork',
      kind: 'fork_and_run',
      label: '在副本中验证',
      stepId: plan.rerunFromStep,
      sets: plan.fields.map((field) => field.key + '=' + field.recommendedValue),
      requiresConfirmation: true,
    })
  }
  if (!actions.length)
    actions.push({
      id: 'logs',
      kind: 'prompt',
      label: '解读日志',
      prompt: '请检查失败步骤的日志并概括根因。',
    })
  return {
    plainConclusion,
    rootCauseLabel,
    category,
    knownCase,
    recommendedNextStep,
    fallbackStep,
    quickPrompt,
    actions,
    ...(plan && { repairFields: plan.fields, rerunFromStep: plan.rerunFromStep }),
  }
}
