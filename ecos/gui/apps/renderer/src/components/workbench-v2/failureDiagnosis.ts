import { extractLogSourceLinks, type LogSourceLocation } from './logSourceLinks'

export type FailureCategory =
  | 'flow_gate'
  | 'design_data'
  | 'oom'
  | 'timeout'
  | 'tool_error'
  | 'unknown'
export type FailureAction =
  | 'open_macros'
  | 'open_params'
  | 'open_logs'
  | 'open_config'
  | 'resume'
export interface FailureDiagnosis {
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
  /\b(error|fatal|failed|failure|exception|killed|timeout|out of memory)\b/i
export function diagnoseFailure(
  input: {
    step?: string
    message?: string
    hint?: string
    code?: string
    logs?: string
    flowGate?: boolean
  },
  label: (en: string, zh: string) => string = (en) => en,
): FailureDiagnosis {
  const lines = (input.logs ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const errors = lines
    .filter(
      (line) => relevantErrorLine.test(line) || extractLogSourceLinks(line).length > 0,
    )
    .slice(-6)
  const evidence = [
    input.code,
    input.message,
    ...(errors.length ? errors : lines.slice(-6)),
  ]
    .filter(Boolean)
    .join('\n')
  const location =
    extractLogSourceLinks(input.message ?? '')[0] ??
    errors
      .filter((line) => relevantErrorLine.test(line))
      .reverse()
      .map((line) => extractLogSourceLinks(line)[0])
      .find(Boolean) ??
    extractLogSourceLinks(evidence)[0]
  let category: FailureCategory = 'unknown'
  let actionHint: FailureAction = 'open_logs'
  let suggestion = label(
    'Inspect the failing step and its full log.',
    '请检查失败步骤及其完整日志。',
  )
  if (
    input.flowGate ||
    /flow.gate|checklist.*block|manual macro|macro placement.*(?:pending|required)/i.test(
      evidence,
    )
  ) {
    category = 'flow_gate'
    if (/macro/i.test(`${input.step} ${evidence}`)) {
      actionHint = 'open_macros'
      suggestion = label(
        'Save macro positions in Chip Viewer, then resume.',
        '在 Chip Viewer 中保存宏单元位置，然后继续运行。',
      )
    }
  } else if (
    /\boom\b|oom[_-]|out of memory|bad_alloc|memory limit|(?:code|status)\s*137/i.test(
      evidence,
    )
  ) {
    category = 'oom'
    actionHint = 'open_params'
    suggestion = label(
      'Reduce step concurrency or peak memory demand, then retry.',
      '降低步骤并行度或峰值内存占用后重试。',
    )
  } else if (/time[_ -]?out|timed out|deadline exceeded/i.test(evidence)) {
    category = 'timeout'
    actionHint = 'resume'
    suggestion = label(
      'Review the last active step and retry a shorter range.',
      '检查最后运行的步骤，并尝试缩短运行范围。',
    )
  } else if (
    location ||
    /(?:rtl|sdc|verilog|constraint|top module|filelist|clock).*(?:error|invalid|missing|not found)|syntax error/i.test(
      evidence,
    )
  ) {
    category = 'design_data'
    actionHint = 'open_config'
    suggestion = label(
      'Correct the reported design input or constraint before rerunning.',
      '修正报告中的设计输入或时序约束后重跑。',
    )
  } else if (/\btool\b|exit[_ ](?:code|status)|subprocess|fatal/i.test(evidence))
    category = 'tool_error'
  const summary =
    input.message?.trim() ||
    errors[errors.length - 1] ||
    label('The run failed without a diagnostic message.', '运行失败，未提供诊断信息。')
  const identity = [
    category,
    input.step,
    input.code,
    location?.file,
    location?.line,
    errors[errors.length - 1] ?? input.message,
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
    excerpt: errors.length ? errors : lines.slice(-6),
    location: location ?? null,
    suggestions: [input.hint?.trim() || suggestion],
    actionHint,
    fingerprint: (hash >>> 0).toString(16).padStart(8, '0').slice(0, 7),
  }
}

export function formatDiagnosisReport(diagnosis: FailureDiagnosis): string {
  return [
    `#${diagnosis.fingerprint} · ${diagnosis.category}`,
    diagnosis.step,
    diagnosis.summary,
    diagnosis.location && `${diagnosis.location.file}:${diagnosis.location.line}`,
    ...diagnosis.excerpt,
    ...diagnosis.suggestions,
  ]
    .filter(Boolean)
    .join('\n')
}
