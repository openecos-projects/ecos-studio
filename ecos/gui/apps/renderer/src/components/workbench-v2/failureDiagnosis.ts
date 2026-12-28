import { activePlanStep } from '@ecos/ai-core/autopilot'
import { sanitizeDiagnosticText } from '@ecos-studio/shared'
import { physicalOverflow } from './utilizationRescue'
import type {
  DiagnosticConfidence,
  PersistedStepFailure,
  RemediationAction,
} from '@ecos-studio/shared'
import { extractLogSourceLinks, type LogSourceLocation } from './logSourceLinks'
import { localizeDiagnostic, type DiagnosticFactChip } from './diagnosticCopy'

export type FailureCategory =
  | 'flow_gate'
  | 'physical_capacity'
  | 'design_data'
  | 'oom'
  | 'killed'
  | 'timeout'
  | 'tool_error'
  | 'unknown'
export type FailureAction =
  | 'open_macros'
  | 'open_params'
  | 'open_logs'
  | 'open_config'
  | 'resume'
  | 'open_doctor'
  | 'open_checklist'
export interface FailureDiagnosis {
  overflowPct?: number
  confidence: DiagnosticConfidence
  inferredFromLog: boolean
  code?: string
  substage?: string
  causeStep?: string
  blockedSteps?: string[]
  affectedSteps?: string[]
  recoveryStartStep?: string
  facts?: Record<string, unknown>
  factsChips?: DiagnosticFactChip[]
  rawSummary?: string
  actions: RemediationAction[]
  category: FailureCategory
  step: string | null
  summary: string
  excerpt: string[]
  location: LogSourceLocation | null
  suggestions: string[]
  actionHint: FailureAction
  fingerprint: string
}
export const relevantErrorLine =
  /\b(error|fatal|failed|failure|exception|killed|timeout|out of memory)\b|\bexec:[^\n]*\bnot found\b|command not found|cannot execute binary file|error while loading shared libraries|permission denied/i
const replayNoiseLine = /^Replay unavailable for\b/i
type Label = (en: string, zh: string) => string

export const actionLabels = {
  open_doctor: 'doctor',
  open_checklist: 'checklist',
  open_macros: 'viewer',
  open_params: 'params',
  open_logs: 'logs',
  open_config: 'sources',
  resume: 'resume',
} as const

function structuredCategory(code?: string, kind?: string): FailureCategory {
  if (code === 'macro.manual_placement_required') return 'flow_gate'
  if (code === 'resource.oom_killed' || code === 'resource.out_of_memory') return 'oom'
  if (code === 'step.killed') return 'killed'
  if (
    code === 'placement.area_or_density_infeasible' ||
    code === 'floorplan.geometry_invalid' ||
    code === 'legalization.overlap_or_fixed_conflict' ||
    code === 'routing.congestion_or_unrouted'
  )
    return 'physical_capacity'
  if (
    code?.startsWith('synthesis.') ||
    code?.startsWith('timing.') ||
    code === 'step.input_missing' ||
    kind === 'input_error'
  )
    return 'design_data'
  if (
    kind === 'tool_error' ||
    kind === 'tool_crash' ||
    kind === 'missing_tool' ||
    code === 'tool.not_found'
  )
    return 'tool_error'
  if (kind === 'gate_blocked' || code === 'checklist.prerequisite_blocked')
    return 'flow_gate'
  if (code === 'timeout' || kind === 'timeout') return 'timeout'
  return 'unknown'
}

function logCategory(text: string, location?: LogSourceLocation): FailureCategory {
  if (
    /flow.gate|checklist.*block|manual macro|macro placement.*(?:pending|required)/i.test(
      text,
    )
  )
    return 'flow_gate'
  if (/out of memory|bad_alloc|MemoryError|oom[-_ ]kill/i.test(text)) return 'oom'
  if (/\bSIGKILL\b|(?:code|status)\s*[:=]?\s*137\b/i.test(text)) return 'killed'
  if (/time[_ -]?out|timed out|deadline exceeded/i.test(text)) return 'timeout'
  if (
    location ||
    /(?:rtl|sdc|verilog|constraint|top module|filelist|clock).*(?:error|invalid|missing|not found)|syntax error/i.test(
      text,
    )
  )
    return 'design_data'
  if (/\btool\b|exit[_ ](?:code|status)|subprocess|fatal/i.test(text)) return 'tool_error'
  return 'unknown'
}

function guidance(
  category: FailureCategory,
  macro: boolean,
  label: Label,
): [FailureAction, string] {
  if (macro)
    return [
      'open_macros',
      label(
        'Save macro positions in Chip Viewer, then resume.',
        '在版图视图中保存宏单元位置，然后继续运行。',
      ),
    ]
  switch (category) {
    case 'oom':
      return [
        'open_params',
        label(
          'Reduce step concurrency or peak memory demand, then retry.',
          '降低步骤并行度或峰值内存占用后重试。',
        ),
      ]
    case 'killed':
      return [
        'resume',
        label(
          'SIGKILL can come from the OOM killer, an external stop, or a time limit. Check memory and parallelism before retrying.',
          'SIGKILL 可能来自内存不足、外部终止或运行时限。请检查内存和并行度后重试。',
        ),
      ]
    case 'physical_capacity':
      return [
        'open_params',
        label(
          'Check cell utilization, routing bottlenecks and fixed outlines before changing the floorplan.',
          '调整布图前请检查标准单元利用率、布线瓶颈及固定外形。',
        ),
      ]
    case 'design_data':
      return [
        'open_config',
        label(
          'Correct the reported design input or constraint before rerunning.',
          '修正报告中的设计输入或时序约束后重跑。',
        ),
      ]
    case 'timeout':
      return [
        'resume',
        label(
          'Review the last active step and retry a shorter range.',
          '检查最后运行的步骤，并尝试缩短运行范围。',
        ),
      ]
    default:
      return [
        'open_logs',
        label(
          'Inspect the failing step and its full log.',
          '请检查失败步骤及其完整日志。',
        ),
      ]
  }
}

function coordinates(file: unknown, line: unknown) {
  if (
    typeof file === 'string' &&
    file.trim() &&
    typeof line === 'number' &&
    Number.isSafeInteger(line) &&
    line > 0
  )
    return { file, line }
}

export function diagnoseFailure(
  input: {
    persistedFailure?: PersistedStepFailure | null
    step?: string
    message?: string
    hint?: string
    code?: string
    logs?: string
    flowGate?: boolean
  },
  label: (en: string, zh: string) => string = (en) => en,
): FailureDiagnosis {
  const rawLines = (input.logs ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const filteredLines = rawLines.filter((line) => !replayNoiseLine.test(line))
  const lines = filteredLines.length ? filteredLines : rawLines
  const errors = lines
    .filter(
      (line) => relevantErrorLine.test(line) || extractLogSourceLinks(line).length > 0,
    )
    .slice(-6)
  const failure = input.persistedFailure
  const rawCode = failure?.code ?? input.code
  const message = failure?.message ?? input.message
  const excerpt = errors.length ? errors : lines.slice(-6)
  const text = [message, input.logs].filter(Boolean).join('\n')
  const overflowPct = physicalOverflow(
    input.step,
    failure,
    [text, input.message, input.hint].join('\n'),
  )
  const code = overflowPct ? 'placement.area_or_density_infeasible' : rawCode
  const facts = overflowPct
    ? { ...failure?.facts, utilization_pct: overflowPct, limit_pct: 99 }
    : failure?.facts
  const location =
    coordinates(failure?.facts?.file, failure?.facts?.line) ??
    failure?.evidence
      ?.map(
        (item) =>
          extractLogSourceLinks(item.text ?? '')[0] ?? coordinates(item.path, item.line),
      )
      .find(Boolean) ??
    extractLogSourceLinks(message ?? '')[0] ??
    [...errors]
      .reverse()
      .filter((line) => relevantErrorLine.test(line))
      .map((line) => extractLogSourceLinks(line)[0])
      .find(Boolean) ??
    extractLogSourceLinks(text)[0]
  const structured = Boolean(rawCode || failure?.kind || failure?.actions?.length)
  const category = overflowPct
    ? 'physical_capacity'
    : structured
      ? structuredCategory(code, failure?.kind)
      : input.flowGate
        ? 'flow_gate'
        : logCategory(text, location)
  const macro =
    code === 'macro.manual_placement_required' ||
    (!structured && category === 'flow_gate' && /macro/i.test(input.step + text))
  const [actionHint, suggestion] = guidance(category, macro, label)
  const defaultConfidence: DiagnosticConfidence = structured
    ? category === 'killed'
      ? 'likely'
      : category === 'unknown'
        ? 'unknown'
        : 'confirmed'
    : category === 'killed' || category === 'unknown'
      ? 'unknown'
      : 'likely'
  const confidence =
    code === 'macro.manual_placement_required'
      ? 'confirmed'
      : (failure?.confidence ?? defaultConfidence)
  const resolvedActions = failure?.actions?.length
    ? failure.actions
    : [
        {
          id: actionHint,
          tier: 'guided' as const,
          label_key: actionHint,
          label_fallback: suggestion,
          ui_target: actionHint,
        },
      ]
  const recoveryStartStep = overflowPct
    ? 'pre_floorplan'
    : failure?.recovery_start_step
      ? activePlanStep(failure.recovery_start_step)
      : undefined
  const localized = localizeDiagnostic(
    code,
    facts,
    resolvedActions,
    recoveryStartStep,
    label,
  )
  const rawSummary = (failure?.summary || message?.trim() || '').trim() || undefined
  const summary =
    macro && structured
      ? label('Manual macro placement is required.', '需要手动摆放宏单元。')
      : localized.summary ||
        rawSummary ||
        excerpt[excerpt.length - 1] ||
        label(
          'The run failed without a diagnostic message.',
          '运行失败，未提供诊断信息。',
        )
  const identity = [
    category,
    input.step,
    code,
    location?.file,
    location?.line,
    errors[errors.length - 1] ?? rawSummary ?? summary,
  ]
    .join('|')
    .replace(/^\[?\d{4}-\d\d-\d\d[^|]*?\s/gm, '')
  let hash = 2166136261
  for (const character of identity)
    hash = Math.imul(hash ^ character.charCodeAt(0), 16777619)
  return {
    category,
    step: input.step || null,
    summary,
    rawSummary: rawSummary && rawSummary !== summary ? rawSummary : undefined,
    excerpt,
    confidence,
    inferredFromLog: !structured && !input.flowGate && Boolean(text),
    code,
    causeStep: macro ? 'macro_placement' : (failure?.cause_step ?? input.step),
    affectedSteps: failure?.affected_steps,
    blockedSteps: failure?.blocked_steps,
    recoveryStartStep,
    substage: failure?.substage,
    facts,
    overflowPct,
    factsChips: localized.chips.length ? localized.chips : undefined,
    actions: resolvedActions,
    location: location ?? null,
    suggestions: macro
      ? [suggestion]
      : [
          ...new Set([
            ...(category === 'killed' ? [suggestion] : []),
            localized.suggestion || failure?.hint || input.hint?.trim() || suggestion,
          ]),
        ],
    actionHint,
    fingerprint: (hash >>> 0).toString(16).padStart(8, '0').slice(0, 7),
  }
}

export function formatDiagnosisReport(diagnosis: FailureDiagnosis): string {
  return sanitizeDiagnosticText(
    [
      `#${diagnosis.fingerprint} · ${diagnosis.category}`,
      diagnosis.code,
      diagnosis.confidence,
      diagnosis.causeStep ?? diagnosis.step,
      diagnosis.substage,
      diagnosis.summary,
      diagnosis.location && `${diagnosis.location.file}:${diagnosis.location.line}`,
      ...diagnosis.excerpt,
      ...diagnosis.suggestions,
    ]
      .filter(Boolean)
      .join('\n'),
  )
}
