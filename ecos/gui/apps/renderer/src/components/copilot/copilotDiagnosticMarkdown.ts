import type { CopilotTurnView } from '@/stores/copilotStore'
import {
  sweepComparisonFromTrace,
  type CopilotSweepComparison,
  type CopilotSweepMetrics,
} from '@ecos-studio/shared'
import {
  formatSweepDelta,
  formatSweepMetric,
  formatSweepParamDiff,
} from './copilotSweepFormat'

function fenced(value: unknown, language = ''): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? '')
  const ticks = Math.max(2, ...Array.from(text.matchAll(/`+/g), ([part]) => part.length))
  const fence = '`'.repeat(ticks + 1)
  return `${fence}${language}\n${text}\n${fence}`
}

function markdownText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/[\\`*_~[\]<>|&]/g, '\\$&')
}

function sweepTable(comparison: CopilotSweepComparison): string {
  const {
    baseline,
    candidates,
    recommendedCandidateId,
    rationale,
    objectives,
    paretoFrontier,
  } = comparison
  const metricCells = (metrics: CopilotSweepMetrics, delta?: number | null) => [
    formatSweepMetric(metrics.wnsNs),
    formatSweepDelta(delta),
    formatSweepMetric(metrics.tnsNs),
    formatSweepMetric(metrics.coreAreaUm2),
    formatSweepMetric(metrics.utilization),
    formatSweepMetric(metrics.drcCount),
    formatSweepMetric(metrics.lvsClean),
    formatSweepMetric(metrics.wirelengthUm),
  ]
  const row = (cells: string[]) => `| ${cells.map(markdownText).join(' | ')} |`
  return [
    '### Sweep QoR / Pareto',
    '',
    `- 目标 ${markdownText(objectives.join('、') || '—')}`,
    `- Pareto 前沿 ${markdownText(paretoFrontier.join('、') || '—')}`,
    `- 推荐 ${markdownText(recommendedCandidateId ?? '—')} · 采纳前需人工确认`,
    ...(rationale ? [`- 推荐理由 ${markdownText(rationale)}`] : []),
    '',
    '| Workspace | 状态 | WNS (ns) | Δ WNS (ns) | TNS (ns) | Area (µm²) | Utilization | DRC | LVS | Wirelength (µm) | Pareto | 参数差异 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- | --- |',
    row([
      baseline.workspaceId,
      baseline.status,
      ...metricCells(baseline.metrics),
      '基线',
      '—',
    ]),
    ...candidates.map((candidate) =>
      row([
        candidate.workspaceId,
        candidate.failedStep
          ? `${candidate.status} (${candidate.failedStep})`
          : candidate.status,
        ...metricCells(candidate.metrics, candidate.deltas?.wnsNs),
        [
          candidate.paretoOptimal ? '★ Pareto' : '',
          candidate.workspaceId === recommendedCandidateId ? '推荐' : '',
        ]
          .filter(Boolean)
          .join(' · ') || '—',
        candidate.paramDiffs?.map(formatSweepParamDiff).join(' · ') || '—',
      ]),
    ),
  ].join('\n')
}

export function copilotDiagnosticMarkdown(turns: CopilotTurnView[]): string {
  const scoped = turns.filter((turn) => turn.context)
  const workspace = scoped[0]?.context?.workspacePath
  const sections = ['# EDA Copilot 诊断报告']
  if (workspace) sections.push('## Workspace', fenced(workspace))
  for (const [index, turn] of scoped.entries()) {
    sections.push(`## 对话 ${index + 1}`, '### 用户问题', fenced(turn.prompt))
    if (turn.text) sections.push('### Copilot 分析', turn.text)
    if (turn.error) sections.push('### 错误', fenced(turn.error))
    if (turn.traces.length) sections.push('### 工具发现')
    for (const trace of turn.traces) {
      const { call, result } = trace
      sections.push(
        fenced(
          {
            tool: call.name,
            source: call.source,
            args: call.args,
            status: result ? (result.ok ? 'OK' : 'ERR') : 'pending',
            result: sweepComparisonFromTrace(trace)
              ? '见 Sweep QoR / Pareto'
              : result?.result,
          },
          'json',
        ),
      )
    }
    for (const comparison of turn.sweepComparisons ?? [])
      sections.push(sweepTable(comparison))
    if (turn.candidates.length) sections.push('### 候选参数预览')
    for (const { candidateId, summary, diffPreview, adopted } of turn.candidates) {
      sections.push(fenced({ candidateId, summary, diffPreview, adopted }, 'json'))
    }
    if (turn.captures.length) sections.push('### 版图截图')
    for (const { step, outputPath, width, height, byteLength } of turn.captures) {
      sections.push(fenced({ step, outputPath, width, height, byteLength }, 'json'))
    }
  }
  return sections.join('\n\n') + '\n'
}
