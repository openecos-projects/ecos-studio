import type { PersistedStepNotice, RemediationAction } from '@ecos-studio/shared'
import { getStepMetadata, sameFlowStepName } from '@/api/type'

type Label = (en: string, zh: string) => string

export interface DiagnosticFactChip {
  label: string
  value: string
}

export interface LocalizedDiagnosticCopy {
  summary?: string
  suggestion?: string
  chips: DiagnosticFactChip[]
}

export interface RepairParameterMeta {
  key: string
  title: string
  type: 'number' | 'integer' | 'boolean' | 'string'
  min?: number
  max?: number
  step?: number
  unit?: string
  hint?: string
  riskyHint?: (value: unknown) => string | undefined
}

export interface EditableRepairField {
  key: string
  currentValue?: unknown
  recommendedValue: unknown
  valueType: 'number' | 'integer' | 'boolean' | 'string'
}

export interface RepairConfigPlan {
  action: RemediationAction
  rerunFromStep?: string
  preferFork: boolean
  fields: EditableRepairField[]
  note?: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value
        .map((item) => nonEmptyString(item))
        .filter((item): item is string => Boolean(item))
    : []
}

function roundToTwo(value: number): number {
  return Math.round(value * 100) / 100
}

export function stepDisplayName(stepId?: string | null): string {
  if (!stepId) return ''
  const metadata = getStepMetadata(stepId)
  if (!metadata || metadata.label.toLowerCase() === stepId.toLowerCase()) return stepId
  return `${metadata.label} (${stepId})`
}

export function stepShortLabel(stepId?: string | null): string {
  if (!stepId) return ''
  return getStepMetadata(stepId)?.label ?? stepId
}

export function extractActionParameters(
  action?: RemediationAction,
): Record<string, unknown> {
  if (!action?.params) return {}
  if (action.id === 'set_param') {
    const key = nonEmptyString(action.params.key)
    if (key && 'value' in action.params) return { [key]: action.params.value }
    return {}
  }
  if (action.id === 'fork_candidate') {
    const nested = record(action.params.params)
    if (nested) return { ...nested }
    const entries = Object.entries(action.params).filter(
      ([key]) => key !== 'from_step' && key !== 'step' && key !== 'prefer_fork',
    )
    return Object.fromEntries(entries)
  }
  return {}
}

export function suggestedActionParamValue(
  actions: readonly RemediationAction[] | undefined,
  paramKey: string,
): unknown {
  for (const action of actions ?? []) {
    const params = extractActionParameters(action)
    if (paramKey in params) return params[paramKey]
  }
  return undefined
}

export function repairParameterMeta(key: string, label: Label): RepairParameterMeta {
  const canonical = key.includes(':') ? key.slice(key.indexOf(':') + 1) : key
  switch (canonical) {
    case 'floorplan.core_util':
      return {
        key,
        title: label('Core utilization', '核心利用率'),
        type: 'number',
        min: 0.05,
        max: 0.95,
        step: 0.05,
        hint: label(
          'Recommended 0.45–0.65 to leave headroom for CTS and timing optimization.',
          '建议设为 0.45–0.65，为 CTS 时钟树和 Sizer 时序优化预留面积余量。',
        ),
        riskyHint: (value) => {
          const n = finiteNumber(value)
          if (n !== undefined && n >= 0.75) {
            return label(
              'Utilization ≥ 0.75 still risks exceeding the 99% legalization limit after CTS/Sizer.',
              '核心利用率 ≥ 0.75 在 CTS/Sizer 后仍容易超过 99% 上限导致合法化失败。',
            )
          }
          return undefined
        },
      }
    case 'place.target_density':
      return {
        key,
        title: label('Placement target density', '布局目标密度'),
        type: 'number',
        min: 0.1,
        max: 1.0,
        step: 0.05,
        hint: label(
          'Should be ≥ actual core utilization; lower density spreads cells and eases congestion.',
          '应不低于实际核心利用率；适当降低密度可分散单元并缓解布线拥塞。',
        ),
      }
    case 'floorplan.core_margin':
      return {
        key,
        title: label('Core margin', '核心边距'),
        type: 'number',
        min: 0,
        max: 500,
        step: 1,
        unit: 'µm',
        hint: label(
          'Margin between die boundary and core placement area.',
          '芯片边界到核心布局区域之间的边距。',
        ),
      }
    case 'sta.max_parallel_corners':
      return {
        key,
        title: label('STA parallel corners', 'STA 并行 Corner 数'),
        type: 'integer',
        min: 1,
        max: 16,
        step: 1,
        hint: label(
          'Lower parallel corners to reduce peak memory usage.',
          '降低并行 Corner 数可显著减少峰值内存占用。',
        ),
      }
    case 'cts.max_fanout':
      return {
        key,
        title: label('CTS max fanout', 'CTS 最大扇出'),
        type: 'integer',
        min: 4,
        max: 256,
        step: 4,
        hint: label(
          'Controls clock buffer fanout during Clock Tree Synthesis.',
          '控制时钟树综合阶段单个时钟缓冲器的最大扇出数。',
        ),
      }
    case 'design.frequency_mhz':
      return {
        key,
        title: label('Target frequency', '目标频率'),
        type: 'number',
        min: 1,
        max: 10000,
        step: 5,
        unit: 'MHz',
        hint: label(
          'Lowering target frequency relaxes setup timing when generated clocks are used; check primary_clocks in SDC if explicitly constrained.',
          '降低目标频率可放宽建立时间要求；若 SDC 中显式定义了 create_clock，也请同步检查 SDC 周期。',
        ),
      }
    default:
      return {
        key,
        title: key,
        type: 'string',
      }
  }
}

export function lookupWorkspaceParamValue(
  workspaceParams: Record<string, unknown> | undefined,
  key: string,
): unknown {
  if (!workspaceParams) return undefined
  if (key in workspaceParams && workspaceParams[key] !== undefined) {
    return workspaceParams[key]
  }
  const canonical = key.includes(':') ? key.slice(key.indexOf(':') + 1) : key
  if (canonical in workspaceParams && workspaceParams[canonical] !== undefined) {
    return workspaceParams[canonical]
  }
  for (const [candidateKey, candidateValue] of Object.entries(workspaceParams)) {
    if (candidateValue !== undefined && candidateKey.endsWith(`:${canonical}`)) {
      return candidateValue
    }
  }
  return undefined
}

function inferValueType(
  key: string,
  value: unknown,
): 'number' | 'integer' | 'boolean' | 'string' {
  const meta = repairParameterMeta(key, (en) => en)
  if (meta.title !== key) return meta.type
  if (typeof value === 'boolean') return 'boolean'
  if (typeof value === 'number') return 'number'
  return 'string'
}

export function suggestCandidateWorkspaceId(
  sourceId: string,
  existingWorkspaceIds?: readonly string[],
): string {
  const base = `${sourceId}_fix`
  const occupied = new Set(existingWorkspaceIds ?? [])
  if (!occupied.has(base)) return base
  for (let index = 2; index <= 99; index += 1) {
    const candidate = `${base}_${index}`
    if (!occupied.has(candidate)) return candidate
  }
  return `${base}_${Date.now()}`
}

function syntheticRepairAction(
  id: 'fork_candidate' | 'set_param',
  fromStep: string,
  values: Record<string, unknown>,
  preferFork: boolean,
): RemediationAction {
  if (id === 'set_param') {
    const [key, value] = Object.entries(values)[0]!
    return {
      id: 'set_param',
      tier: 'guided',
      label_key: 'diagnostic.action.set_param',
      label_fallback: `Set ${key} = ${String(value)}`,
      params: { key, value },
      rerun_from_step: fromStep,
      prefer_fork: false,
    }
  }
  return {
    id: 'fork_candidate',
    tier: 'guided',
    label_key: 'diagnostic.action.fork_candidate',
    label_fallback: `Fork candidate from ${fromStep}`,
    params: { from_step: fromStep, params: values },
    rerun_from_step: fromStep,
    prefer_fork: preferFork,
  }
}

export function buildRepairConfigPlan(
  input: {
    code?: string
    step?: string | null
    causeStep?: string
    recoveryStartStep?: string
    facts?: Record<string, unknown>
    actions: readonly RemediationAction[]
  },
  workspaceParams?: Record<string, unknown>,
): RepairConfigPlan | undefined {
  const currentUtil = finiteNumber(
    lookupWorkspaceParamValue(workspaceParams, 'floorplan.core_util'),
  )
  const currentDensity = finiteNumber(
    lookupWorkspaceParamValue(workspaceParams, 'placement:place.target_density'),
  )
  const currentParallel = finiteNumber(
    lookupWorkspaceParamValue(workspaceParams, 'sta.max_parallel_corners'),
  )
  const currentFreq = finiteNumber(
    lookupWorkspaceParamValue(workspaceParams, 'design.frequency_mhz'),
  )

  const primary = input.actions.find(
    (action) => action.id === 'fork_candidate' || action.id === 'set_param',
  )
  if (primary) {
    const rawParams = extractActionParameters(primary)
    const entries = Object.entries(rawParams).filter(([, value]) => {
      const t = typeof value
      return t === 'number' || t === 'string' || t === 'boolean'
    })
    if (!entries.length && input.code === 'placement.area_or_density_infeasible') {
      const recommended =
        currentUtil !== undefined && currentUtil > 0.4
          ? roundToTwo(Math.max(0.35, Math.min(0.6, currentUtil - 0.2)))
          : 0.55
      entries.push(['floorplan.core_util', recommended])
    }
    if (entries.length) {
      const rerunFromStep =
        primary.rerun_from_step ??
        nonEmptyString(primary.params?.from_step) ??
        nonEmptyString(primary.params?.step) ??
        input.recoveryStartStep
      return {
        action: primary,
        rerunFromStep,
        preferFork:
          primary.id === 'fork_candidate' ||
          Boolean(primary.prefer_fork) ||
          primary.params?.prefer_fork === true,
        fields: entries.map(([key, recommendedValue]) => ({
          key,
          currentValue: lookupWorkspaceParamValue(workspaceParams, key),
          recommendedValue,
          valueType: inferValueType(key, recommendedValue),
        })),
      }
    }
  }

  // Synthesize guided config plans for known parameter-fixable ECC exceptions
  // that did not carry explicit numeric overrides in their remediation action.
  const code = input.code
  const causeStep = input.causeStep ?? input.step ?? undefined

  if (code === 'floorplan.geometry_invalid') {
    const recUtil =
      currentUtil !== undefined && (currentUtil > 0.7 || currentUtil < 0.1)
        ? 0.5
        : (currentUtil ?? 0.5)
    const values = { 'floorplan.core_util': recUtil }
    return {
      action: syntheticRepairAction('fork_candidate', 'pre_floorplan', values, true),
      rerunFromStep: 'pre_floorplan',
      preferFork: true,
      fields: [
        {
          key: 'floorplan.core_util',
          currentValue: currentUtil,
          recommendedValue: recUtil,
          valueType: 'number',
        },
      ],
    }
  }

  if (
    code === 'legalization.overlap_or_fixed_conflict' &&
    (!causeStep || !sameFlowStepName(causeStep, 'macro_placement'))
  ) {
    const recUtil =
      currentUtil !== undefined
        ? roundToTwo(Math.max(0.35, Math.min(0.55, currentUtil - 0.15)))
        : 0.5
    const values = { 'floorplan.core_util': recUtil }
    return {
      action: syntheticRepairAction('fork_candidate', 'pre_floorplan', values, true),
      rerunFromStep: 'pre_floorplan',
      preferFork: true,
      fields: [
        {
          key: 'floorplan.core_util',
          currentValue: currentUtil,
          recommendedValue: recUtil,
          valueType: 'number',
        },
      ],
    }
  }

  if (code === 'routing.congestion_or_unrouted') {
    const recUtil =
      currentUtil !== undefined
        ? roundToTwo(Math.max(0.35, Math.min(0.55, currentUtil - 0.1)))
        : 0.5
    const recDensity =
      currentDensity !== undefined
        ? roundToTwo(Math.max(recUtil, Math.min(0.75, currentDensity - 0.1)))
        : roundToTwo(Math.min(0.75, Math.max(recUtil + 0.1, 0.65)))
    const values = {
      'floorplan.core_util': recUtil,
      'placement:place.target_density': recDensity,
    }
    return {
      action: syntheticRepairAction('fork_candidate', 'pre_floorplan', values, true),
      rerunFromStep: 'pre_floorplan',
      preferFork: true,
      fields: [
        {
          key: 'floorplan.core_util',
          currentValue: currentUtil,
          recommendedValue: recUtil,
          valueType: 'number',
        },
        {
          key: 'placement:place.target_density',
          currentValue: currentDensity,
          recommendedValue: recDensity,
          valueType: 'number',
        },
      ],
    }
  }

  if (
    code === 'resource.oom_killed' ||
    code === 'resource.out_of_memory' ||
    code === 'step.killed'
  ) {
    const isStaLike =
      Boolean(causeStep) &&
      ['sta', 'rcx', 'power_analysis'].some((id) => sameFlowStepName(causeStep!, id))
    if ((currentParallel !== undefined && currentParallel > 1) || isStaLike) {
      const recParallel =
        currentParallel !== undefined && currentParallel > 1
          ? Math.max(1, Math.floor(currentParallel / 2))
          : 1
      const rerunFrom = causeStep || 'sta'
      const values = { 'sta.max_parallel_corners': recParallel }
      return {
        action: syntheticRepairAction('set_param', rerunFrom, values, false),
        rerunFromStep: rerunFrom,
        preferFork: false,
        fields: [
          {
            key: 'sta.max_parallel_corners',
            currentValue: currentParallel,
            recommendedValue: recParallel,
            valueType: 'integer',
          },
        ],
      }
    }
  }

  if (
    code === 'sta.timing_violation' &&
    nonEmptyString(input.facts?.analysis) !== 'hold' &&
    currentFreq !== undefined &&
    currentFreq > 1
  ) {
    const slack = finiteNumber(input.facts?.slack)
    const currentPeriod = 1000 / currentFreq
    const marginPeriod =
      slack !== undefined && slack < 0
        ? currentPeriod + Math.abs(slack) * 1.15
        : currentPeriod * 1.15
    const recFreq = Math.max(1, Math.floor(1000 / marginPeriod))
    if (recFreq < currentFreq) {
      const values = { 'design.frequency_mhz': recFreq }
      return {
        action: syntheticRepairAction('fork_candidate', 'synthesis', values, true),
        rerunFromStep: 'synthesis',
        preferFork: true,
        fields: [
          {
            key: 'design.frequency_mhz',
            currentValue: currentFreq,
            recommendedValue: recFreq,
            valueType: 'number',
          },
        ],
      }
    }
  }

  return undefined
}

export function buildNoticeConfigPlan(
  notice: PersistedStepNotice,
  stepId: string,
  workspaceParams?: Record<string, unknown>,
): RepairConfigPlan | undefined {
  if (notice.code === 'place.target_density_ignored') {
    const util = finiteNumber(notice.values?.utilization)
    const target = finiteNumber(notice.values?.target)
    if (util === undefined) return undefined
    const recDensity = roundToTwo(Math.min(1.0, Math.ceil(util * 20) / 20))
    const key = 'placement:place.target_density'
    const currentValue = target ?? lookupWorkspaceParamValue(workspaceParams, key)
    return {
      action: syntheticRepairAction('set_param', stepId, { [key]: recDensity }, false),
      rerunFromStep: stepId,
      preferFork: false,
      fields: [
        {
          key,
          currentValue,
          recommendedValue: recDensity,
          valueType: 'number',
        },
      ],
    }
  }
  return undefined
}

export function localizeDiagnostic(
  code: string | undefined,
  facts: Record<string, unknown> | undefined,
  actions: readonly RemediationAction[] | undefined,
  recoveryStartStep: string | undefined,
  label: Label,
): LocalizedDiagnosticCopy {
  const chips: DiagnosticFactChip[] = []
  const utilPct = finiteNumber(facts?.utilization_pct)
  const limitPct = finiteNumber(facts?.limit_pct)
  const count = finiteNumber(facts?.count)
  const unrouted = finiteNumber(facts?.unrouted_nets)
  const slack = finiteNumber(facts?.slack)
  const analysis = nonEmptyString(facts?.analysis)
  const rule = nonEmptyString(facts?.rule)
  const layer = nonEmptyString(facts?.layer)
  const master = nonEmptyString(facts?.master)
  const substage = nonEmptyString(facts?.substage)
  const top = nonEmptyString(facts?.top)
  const candidates = stringList(facts?.candidates)
  const missingModule = nonEmptyString(facts?.missing_module)
  const parentModule = nonEmptyString(facts?.parent_module)
  const cell = nonEmptyString(facts?.cell)
  const port = nonEmptyString(facts?.port)
  const missingInput = nonEmptyString(facts?.missing_input)
  const path = nonEmptyString(facts?.path)
  const corner = nonEmptyString(facts?.corner)
  const fieldName = nonEmptyString(facts?.field)
  const pid = finiteNumber(facts?.pid)
  const suggestedUtil = finiteNumber(
    suggestedActionParamValue(actions, 'floorplan.core_util'),
  )

  if (utilPct !== undefined) {
    chips.push({
      label: label('Actual utilization', '实际利用率'),
      value: `${utilPct.toFixed(2)}%`,
    })
  }
  if (limitPct !== undefined) {
    chips.push({
      label: label('Capacity limit', '容量上限'),
      value: `${limitPct.toFixed(2)}%`,
    })
  }
  if (count !== undefined) {
    chips.push({ label: label('Violations', '违例数'), value: String(count) })
  }
  if (unrouted !== undefined) {
    chips.push({ label: label('Unrouted nets', '未布通线网'), value: String(unrouted) })
  }
  if (slack !== undefined) {
    chips.push({
      label:
        analysis === 'hold'
          ? label('Hold WNS', '保持时间 WNS')
          : label('Setup WNS', '建立时间 WNS'),
      value: `${slack} ns`,
    })
  }
  if (top) chips.push({ label: label('Configured top', '当前顶层模块'), value: top })
  if (candidates.length) {
    chips.push({
      label: label('Detected modules', '检测到的候选模块'),
      value: candidates.slice(0, 3).join(', '),
    })
  }
  if (missingModule) {
    chips.push({ label: label('Missing module', '缺失模块'), value: missingModule })
  }
  if (port) chips.push({ label: label('Port', '端口'), value: port })
  if (rule) chips.push({ label: label('Rule', '规则'), value: rule })
  if (layer) chips.push({ label: label('Layer', '层'), value: layer })
  if (corner) chips.push({ label: label('Corner', '工艺角'), value: corner })
  if (pid !== undefined) chips.push({ label: 'PID', value: String(pid) })
  if (recoveryStartStep) {
    chips.push({
      label: label('Rerun from', '重跑起点'),
      value: stepShortLabel(recoveryStartStep),
    })
  }

  switch (code) {
    case 'placement.area_or_density_infeasible': {
      const summary =
        utilPct !== undefined && limitPct !== undefined
          ? label(
              `Cell area exceeded core capacity (${utilPct.toFixed(2)}% > ${limitPct.toFixed(2)}% limit), so legalization cannot complete.`,
              `标准单元面积超出核心容量上限（当前利用率 ${utilPct.toFixed(2)}% > 上限 ${limitPct.toFixed(2)}%），无法完成合法化摆放。`,
            )
          : label(
              'Cell area exceeded available core capacity during placement or legalization.',
              '标准单元面积超出可用核心容量，导致布局或合法化无法完成。',
            )
      const startLabel = stepShortLabel(recoveryStartStep ?? 'pre_floorplan')
      const suggestion =
        suggestedUtil !== undefined
          ? label(
              `CTS and timing optimization typically add 15–30% cell area. Lower floorplan.core_util to ${suggestedUtil} (adjustable below) and rerun from ${startLabel}.`,
              `CTS 时钟树综合与 Sizer 时序优化通常会额外增加 15%–30% 的单元面积。建议将核心利用率 (floorplan.core_util) 降至 ${suggestedUtil}（下方可直接调整），并从「${startLabel}」开始重跑。`,
            )
          : label(
              `CTS and timing optimization typically add 15–30% cell area. Lower floorplan.core_util or enlarge die area, then rerun from ${startLabel}.`,
              `CTS 时钟树综合与 Sizer 时序优化通常会额外增加 15%–30% 的单元面积。建议降低核心利用率 (floorplan.core_util) 或增大芯片面积，并从「${startLabel}」开始重跑。`,
            )
      return { summary, suggestion, chips }
    }
    case 'macro.manual_placement_required':
      return {
        summary: label(
          'Flow paused waiting for manual macro placement.',
          '流程已暂停，等待手动摆放宏单元后再继续运行。',
        ),
        suggestion: label(
          'Open Chip Viewer, arrange the hard macros inside the core, and click Save & Resume Flow.',
          '请打开 Chip Viewer 将宏单元摆放在核心区域内，完成后点击「Save & Resume Flow」继续流程。',
        ),
        chips,
      }
    case 'macro.placement_invalid':
    case 'post_floorplan.macro_location_mismatch':
      return {
        summary: label(
          'Macro placement is invalid or does not match the floorplan instances.',
          '宏单元摆放位置无效（越界或重叠）或与当前设计的宏单元实例不匹配。',
        ),
        suggestion: label(
          'Open Chip Viewer to adjust and re-save macro placements, then rerun from Macro Placement.',
          '请在 Chip Viewer 中重新调整并保存宏单元位置，然后从宏单元布局阶段继续重跑。',
        ),
        chips,
      }
    case 'floorplan.geometry_invalid':
      return {
        summary: label(
          'Floorplan core/die geometry or utilization settings are infeasible.',
          '布图规划的芯片尺寸、核心边距或利用率参数不合理。',
        ),
        suggestion: label(
          'Adjust core utilization below (or review die dimensions in parameters), then save and rerun from Pre Floorplan.',
          '可在下方直接调整核心利用率（或在参数页检查芯片尺寸），保存后从 Pre Floorplan 重跑。',
        ),
        chips,
      }
    case 'floorplan.macro_lef_missing':
      return {
        summary: label(
          master
            ? `Macro master "${master}" is missing its LEF definition.`
            : 'A macro master is missing its LEF definition.',
          master
            ? `宏单元 "${master}" 缺少对应的 LEF 物理库定义。`
            : '设计中的宏单元缺少对应的 LEF 物理库定义。',
        ),
        suggestion: label(
          'Verify PDK and macro LEF paths in Resource Manager or design configuration.',
          '请在资源管理器或设计配置中检查并补全 PDK / 宏单元 LEF 文件路径。',
        ),
        chips,
      }
    case 'post_floorplan.pdn_error':
      return {
        summary: label(
          'Power Delivery Network (PDN) configuration is incomplete or invalid.',
          '电源网络（PDN）配置缺失或金属层/电源网名称无效。',
        ),
        suggestion: label(
          'Check PDN stripe/rail layer and net parameters, then rerun from Post Floorplan.',
          '请检查 PDN 电源条带/轨线金属层与电源网配置，修正后从 Post Floorplan 重跑。',
        ),
        chips,
      }
    case 'legalization.overlap_or_fixed_conflict':
      return {
        summary: label(
          'Standard cells overlapped or conflicted with fixed macros during legalization.',
          '合法化阶段检测到标准单元重叠或与固定宏单元发生位置冲突。',
        ),
        suggestion: label(
          'Lower core utilization below and rerun from Pre Floorplan, or adjust macro positions in Chip Viewer if a fixed macro conflict occurred.',
          '可在下方降低核心利用率并从 Pre Floorplan 重跑；若为固定宏单元冲突，请在 Chip Viewer 中调整宏单元位置。',
        ),
        chips,
      }
    case 'routing.congestion_or_unrouted':
      return {
        summary: label(
          unrouted !== undefined
            ? `Routing finished with ${unrouted} unrouted net(s) due to congestion or pin access limits.`
            : 'Routing encountered severe congestion or pin access failures.',
          unrouted !== undefined
            ? `布线阶段存在 ${unrouted} 条未布通线网（可能由布线拥塞或引脚访问受限引起）。`
            : '布线阶段发生严重拥塞或引脚访问失败。',
        ),
        suggestion: label(
          'Lower core utilization and placement target density below to create more routing space, or locate congestion hotspots in Chip Viewer.',
          '可在下方适当降低核心利用率与布局目标密度以增加布线通道，或在 Chip Viewer 中查看拥塞热点。',
        ),
        chips,
      }
    case 'routing.layer_or_via_invalid':
      return {
        summary: label(
          'Configured routing layer range or via definition is invalid for this PDK.',
          '配置的布线金属层范围或通孔定义与当前 PDK 不兼容。',
        ),
        suggestion: label(
          'Check routing layer parameters against the PDK tech LEF and rerun from Route.',
          '请对照 PDK Tech LEF 检查布线金属层参数，修正后从 Route 重跑。',
        ),
        chips,
      }
    case 'cts.clock_unbound_or_no_sinks':
      return {
        summary: label(
          'Clock Tree Synthesis found no bound clock port or zero clock sinks.',
          '时钟树综合（CTS）未找到绑定的时钟端口或时钟负载（0 clock sinks）。',
        ),
        suggestion: label(
          'Verify the clock port name in Design Configuration and primary create_clock in the SDC file.',
          '请检查设计配置中的时钟端口名称以及 SDC 中的 create_clock 约束。',
        ),
        chips,
      }
    case 'cts.buffer_or_layer_invalid':
      return {
        summary: label(
          'Configured CTS clock buffer or routing layer is unavailable in the PDK.',
          'CTS 配置的时钟缓冲器或金属层在当前 PDK 中不可用。',
        ),
        suggestion: label(
          'Check CTS parameters and PDK cell libraries, then rerun from CTS.',
          '请检查 CTS 步骤参数与 PDK 单元库配置，修正后从 CTS 重跑。',
        ),
        chips,
      }
    case 'sizer.whitespace_path':
    case 'workspace_path_whitespace':
      return {
        summary: label(
          'Workspace or input path contains whitespace characters unsupported by Sizer.',
          '工作区或输入文件路径包含空格，Sizer 工具无法解析含空格的路径。',
        ),
        suggestion: label(
          'Create or move the workspace into a directory path without spaces.',
          '请将项目或工作区新建在不含空格的目录路径下后重新运行。',
        ),
        chips,
      }
    case 'sizer.substage_failed':
      return {
        summary: label(
          substage
            ? `Timing optimization failed during substage "${substage}".`
            : 'Timing optimization (Sizer) failed.',
          substage
            ? `时序优化（Sizer）在子阶段「${substage}」执行失败。`
            : '时序优化（Sizer）执行失败。',
        ),
        suggestion: label(
          'Inspect the Sizer error log, verify timing constraints and core utilization headroom, then retry.',
          '请检查 Sizer 错误日志，确认时序约束与核心利用率余量合理后重试。',
        ),
        chips,
      }
    case 'sizer.liberty_or_sdc_error':
    case 'synthesis.liberty_error':
      return {
        summary: label(
          'Failed to read or map Liberty (.lib) or timing constraint (.sdc) files.',
          '读取或映射 Liberty (.lib) 单元库或时序约束 (.sdc) 文件失败。',
        ),
        suggestion: label(
          'Check PDK library paths and SDC syntax in Design Configuration.',
          '请在设计配置中检查 PDK 库文件路径与 SDC 约束语法。',
        ),
        chips,
      }
    case 'synthesis.top_not_found':
      return {
        summary: label(
          top
            ? `Configured top module "${top}" was not found in the RTL sources.`
            : 'Configured top module was not found in the RTL sources.',
          top
            ? `在 RTL 源文件中未找到配置的顶层模块「${top}」。`
            : '在 RTL 源文件中未找到配置的顶层模块（top module）。',
        ),
        suggestion: label(
          candidates.length
            ? `Update Top Module to "${candidates[0]}" in Design Configuration, then refresh the workspace snapshot and rerun from Synthesis.`
            : 'Update the Top Module name or add the missing RTL source in Design Configuration, then refresh the workspace.',
          candidates.length
            ? `请在设计配置中将顶层模块修改为「${candidates[0]}」，然后刷新工作区快照并从 Synthesis 重跑。`
            : '请在设计配置中修正顶层模块名称或补充缺失的 RTL 源文件，然后刷新工作区快照重跑。',
        ),
        chips,
      }
    case 'synthesis.module_not_found':
      return {
        summary: label(
          missingModule && parentModule
            ? `Module "${parentModule}" instantiates undefined module "${missingModule}"${cell ? ` (cell ${cell})` : ''}.`
            : 'RTL instantiates a submodule that is not defined in the design sources.',
          missingModule && parentModule
            ? `模块「${parentModule}」例化了未定义的子模块「${missingModule}」${cell ? `（实例 ${cell}）` : ''}。`
            : 'RTL 例化了未在源文件中定义的子模块。',
        ),
        suggestion: label(
          'Add the missing RTL source file in Design Configuration (or fix the module name), then refresh the workspace snapshot and rerun.',
          '请在设计配置中添加缺失的 RTL 源文件（或修正模块名），然后刷新工作区快照并重跑。',
        ),
        chips,
      }
    case 'synthesis.include_missing':
    case 'synthesis.rtl_error':
      return {
        summary: label(
          'RTL synthesis failed due to a syntax error or unresolved include directive.',
          'RTL 综合失败：存在语法错误或未找到 include 头文件。',
        ),
        suggestion: label(
          'Open the reported RTL source line to fix the issue, then refresh the workspace snapshot and rerun from Synthesis.',
          '请点击打开报错的 RTL 源文件定位修正，保存后刷新工作区快照并从 Synthesis 重跑。',
        ),
        chips,
      }
    case 'timing.port_not_found':
      return {
        summary: label(
          port
            ? `Timing constraints reference port "${port}", which does not exist in the design.`
            : 'A port referenced in the SDC timing constraints does not exist in the design.',
          port
            ? `SDC 时序约束中引用的端口「${port}」在当前设计中不存在。`
            : 'SDC 时序约束中引用的端口在当前设计中不存在。',
        ),
        suggestion: label(
          'Edit the SDC constraint file (or design clock port) so port names match the RTL top module, then refresh and rerun.',
          '请编辑 SDC 约束文件或设计时钟端口名，使其与 RTL 顶层模块端口一致，然后刷新工作区重跑。',
        ),
        chips,
      }
    case 'sta.timing_violation':
      return {
        summary: label(
          slack !== undefined
            ? `Static timing analysis reported a negative ${analysis ?? 'setup'} slack (${slack} ns).`
            : 'Static timing analysis reported timing violations.',
          slack !== undefined
            ? `静态时序分析（STA）检测到负余量（${analysis === 'hold' ? '保持' : '建立'}时间 WNS = ${slack} ns）。`
            : '静态时序分析（STA）检测到时序违例。',
        ),
        suggestion: label(
          'Inspect critical paths in Engineering Analysis → Timing, relax the target frequency below, or ask Copilot to optimize timing.',
          '可在「工程分析 → 时序」查看关键路径，在下方适当降低目标频率重跑，或交给 Copilot 优化时序。',
        ),
        chips,
      }
    case 'sta.spef_missing':
    case 'step.upstream_artifact_missing':
    case 'step.upstream_invalid':
      return {
        summary: label(
          'Required upstream step artifact is missing or invalidated.',
          '缺少必需的上游步骤产物（或上游结果已失效），当前步骤无法继续。',
        ),
        suggestion: label(
          recoveryStartStep
            ? `Rerun the upstream step (${stepShortLabel(recoveryStartStep)}) to regenerate the missing artifacts.`
            : 'Rerun the upstream producing step to regenerate the missing outputs.',
          recoveryStartStep
            ? `建议一键从上游步骤「${stepShortLabel(recoveryStartStep)}」重新运行以生成缺失产物。`
            : '请重新运行上游步骤以重新生成缺失产物。',
        ),
        chips,
      }
    case 'step.input_missing':
      return {
        summary: label(
          missingInput
            ? `Required design input "${missingInput}" is missing.`
            : path
              ? `Required input file is missing: ${path}`
              : 'A required input file for this step is missing.',
          missingInput
            ? `缺少当前步骤必需的设计输入「${missingInput}」。`
            : path
              ? `缺少必需的输入文件：${path}`
              : '缺少当前步骤必需的输入文件。',
        ),
        suggestion: label(
          'Verify declared design inputs in Design Configuration, or run from an earlier producing step.',
          '请在设计配置中补齐缺失的输入文件声明，或从能够生成该输入的前置步骤开始运行。',
        ),
        chips,
      }
    case 'sta.unconstrained':
      return {
        summary: label(
          'Timing endpoints are unconstrained or no clocks are bound in STA.',
          'STA 检测到未约束的时序端点或未绑定主时钟。',
        ),
        suggestion: label(
          'Verify primary create_clock constraints in your SDC file.',
          '请检查 SDC 文件中的主时钟 create_clock 约束。',
        ),
        chips,
      }
    case 'rcx.spef_or_tech_missing':
      return {
        summary: label(
          fieldName
            ? `RCX extraction is missing required tech file (${fieldName}).`
            : 'RCX parasitic extraction is missing its tech file or produced no SPEF.',
          fieldName
            ? `寄生参数提取（RCX）缺少必需的工艺文件（${fieldName}）。`
            : '寄生参数提取（RCX）缺少工艺规则文件或未生成 SPEF。',
        ),
        suggestion: label(
          'Verify PDK RCX technology files in Resource Manager or Design Configuration.',
          '请在资源管理器或设计配置中检查 PDK 的 RCX 工艺文件配置。',
        ),
        chips,
      }
    case 'filler.master_or_gap_failed':
      return {
        summary: label(
          'Filler cell insertion failed due to missing filler masters or unfillable row gaps.',
          'Filler 填充单元插入失败（缺少 Filler 单元定义或存在无法填充的间隙）。',
        ),
        suggestion: label(
          'Check PDK filler cell configuration or lower utilization/congestion before rerunning.',
          '请检查 PDK Filler 单元配置，或适当降低利用率后重跑。',
        ),
        chips,
      }
    case 'harden.export_failed':
      return {
        summary: label(
          substage
            ? `Final Harden export failed during "${substage}".`
            : 'Final Harden signoff package export failed.',
          substage
            ? `签核导出（Harden）在「${substage}」阶段失败。`
            : '最终签核导出（Harden）失败。',
        ),
        suggestion: label(
          'Inspect the Harden log and verify PDK GDS/LEF merge inputs, then force-rerun Harden.',
          '请检查 Harden 日志及 PDK GDS/LEF 合并配置，修正后强制重跑 Harden。',
        ),
        chips,
      }
    case 'drc.violations_detected':
    case 'lvs.violations_detected': {
      const checker = code.startsWith('lvs.') ? 'LVS' : 'DRC'
      return {
        summary: label(
          count !== undefined
            ? `${checker} detected ${count} violation(s).`
            : `${checker} detected physical verification violations.`,
          count !== undefined
            ? `${checker} 物理验证检测到 ${count} 处违例。`
            : `${checker} 物理验证检测到违例。`,
        ),
        suggestion: label(
          `Locate violations in Chip Viewer or inspect the ${checker} table in Engineering Analysis.`,
          `可在 Chip Viewer 中直接定位违例坐标，或前往「工程分析 → ${checker}」查看详细违例列表。`,
        ),
        chips,
      }
    }
    case 'drc.report_stale':
    case 'lvs.report_stale':
    case 'drc.report_missing':
    case 'lvs.report_missing': {
      const checker = code.startsWith('lvs.') ? 'LVS' : 'DRC'
      const stale = code.endsWith('_stale')
      return {
        summary: label(
          stale
            ? `${checker} report is stale and does not match the current attempt.`
            : `${checker} did not produce its expected violation report.`,
          stale
            ? `${checker} 报告已过期，与当前运行不匹配。`
            : `${checker} 未生成预期的验证报告文件。`,
        ),
        suggestion: label(
          `Force-rerun ${checker} to regenerate fresh verification results.`,
          `请点击一键强制重跑 ${checker} 以重新生成最新验证报告。`,
        ),
        chips,
      }
    }
    case 'drc.tool_crash':
    case 'lvs.tool_crash':
    case 'sta.tool_crash':
    case 'rcx.tool_crash':
    case 'harden.tool_crash':
      return {
        summary: label(
          'The verification tool crashed unexpectedly (signal/segfault).',
          '该验证工具进程意外崩溃（段错误或异常信号退出）。',
        ),
        suggestion: label(
          'Export a diagnostic bundle and inspect the step log, or try rerunning the step.',
          '建议先导出诊断包并查看完整错误日志，或尝试重跑该步骤。',
        ),
        chips,
      }
    case 'workspace.snapshot_drifted':
      return {
        summary: label(
          'Project inputs changed after this workspace snapshot was created.',
          '项目输入文件已发生变更，当前工作区快照已过期。',
        ),
        suggestion: label(
          'Refresh the workspace snapshot to sync the latest project inputs and rerun affected steps.',
          '建议点击一键刷新工作区快照以同步最新项目输入，并自动重跑受影响步骤。',
        ),
        chips,
      }
    case 'tool.not_found':
    case 'env_not_ready':
      return {
        summary: label(
          'Required EDA tool executable or environment dependency was not found.',
          '未找到当前步骤所需的 EDA 工具可执行文件或环境依赖。',
        ),
        suggestion: label(
          'Run Environment Doctor or open Resource Manager to verify installed tools and PDKs.',
          '请打开「环境诊断 (Doctor)」或「资源管理器」检查并安装缺失工具。',
        ),
        chips,
      }
    case 'resource.oom_killed':
    case 'resource.out_of_memory':
      return {
        summary: label(
          'The EDA tool ran out of memory (OOM) and was terminated.',
          'EDA 工具进程因内存不足（OOM）被系统终止。',
        ),
        suggestion: label(
          'Lower parallelism (e.g. sta.max_parallel_corners) or free host memory before rerunning.',
          '建议降低并行度（如减少 sta.max_parallel_corners）或释放主机内存后重跑。',
        ),
        chips,
      }
    case 'step.killed':
      return {
        summary: label(
          'The step process terminated unexpectedly with SIGKILL.',
          '该步骤进程收到 SIGKILL 信号异常终止。',
        ),
        suggestion: label(
          'SIGKILL usually indicates OOM killer, timeout, or an external stop. Lower parallelism or check host memory before retrying.',
          'SIGKILL 通常由内存不足（OOM）、超时或外部终止触发，建议降低并行度或检查内存后重试。',
        ),
        chips,
      }
    case 'workspace_busy':
      return {
        summary: label(
          'Another process is currently holding the workspace lock.',
          '当前工作区正被其他进程锁定或运行中。',
        ),
        suggestion: label(
          'Wait for the active operation to complete before starting a new run.',
          '请等待当前运行任务结束，或确认无残留进程后再重试。',
        ),
        chips,
      }
    case 'workspace_not_writable':
      return {
        summary: label(
          'Workspace directory is not writable by the current user.',
          '当前用户对工作区目录缺少写入权限。',
        ),
        suggestion: label(
          'Fix directory permissions or create a workspace in a writable project folder.',
          '请检查目录读写权限，或在具备写权限的目录下新建工作区。',
        ),
        chips,
      }
    case 'checklist.blocked':
    case 'checklist.prerequisite_blocked':
      return {
        summary: label(
          'Step was blocked by an unsatisfied signoff checklist requirement.',
          '流程门禁触发：存在未通过的必需检查清单项。',
        ),
        suggestion: label(
          'Inspect the Checklist tab below to resolve the failing items, then rerun.',
          '请在下方「检查清单」标签页查看失败项并逐项处理后重跑。',
        ),
        chips,
      }
    default:
      return { chips }
  }
}

export function localizeStepNotice(notice: PersistedStepNotice, label: Label): string {
  switch (notice.code) {
    case 'place.target_density_ignored': {
      const target = finiteNumber(notice.values?.target)
      const util = finiteNumber(notice.values?.utilization)
      if (target !== undefined && util !== undefined) {
        return label(
          `place.target_density (${target}) is below the actual design utilization (${util}), so DreamPlace placed at ${util} instead. Raise place.target_density to at least ${util} below or lower floorplan.core_util.`,
          `目标密度 place.target_density（${target}）低于当前实际利用率（${util}），DreamPlace 已自动忽略该设置并按 ${util} 布局。可在下方直接调高 place.target_density 至 ≥ ${util}，或降低核心利用率 floorplan.core_util。`,
        )
      }
      return notice.message
    }
    case 'cts.zero_clock_sinks':
      return label(
        'CTS completed with zero clock sinks. Verify that the clock port and SDC create_clock match the design.',
        '时钟树综合（CTS）完成但检测到 0 个时钟负载（0 clock sinks）。请检查时钟端口名与 SDC create_clock 约束是否正确绑定。',
      )
    case 'sta.unconstrained_endpoints':
      return label(
        'STA reported unconstrained timing endpoints or no bound clock. Check your SDC timing constraints.',
        'STA 检测到未约束的时序端点或未绑定主时钟，时序报告可能不完整，请检查 SDC 约束文件。',
      )
    case 'synthesis.blackbox_inferred':
      return label(
        'Synthesis inferred a black-box module or produced zero flip-flops in a clocked design. Check missing RTL submodules or macro definitions.',
        '综合阶段检测到黑盒模块（blackbox）或时序设计中触发器数量为 0，请检查是否遗漏了 RTL 子模块或宏单元定义。',
      )
    case 'check.zero_rules_loaded':
      return label(
        'Physical checker reported 0 violations with 0 rules loaded — the result may not be trustworthy. Check PDK rule deck paths.',
        '物理验证工具加载了 0 条检查规则却报告 0 违例，结果可能不可信！请检查 PDK 规则文件路径配置。',
      )
    default:
      return notice.message
  }
}

export function localizeReadinessSummary(
  code: string,
  fallback: string,
  facts: Record<string, unknown> | undefined,
  label: Label,
): string {
  const localized = localizeDiagnostic(code, facts, undefined, undefined, label)
  return localized.summary ?? fallback
}
