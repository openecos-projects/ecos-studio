import type { DesignSpecTargets } from '@ecos-studio/shared'
import {
  buildParetoScatterPoints,
  paretoAxes,
  type ParetoAxes,
  type ParetoWorkspace,
} from './ppaPareto'
import {
  evaluateDesignSpec,
  finiteMetric,
  signedMetricText,
  type SpecActualMetrics,
} from './specContract'
import { buildParameterDiff, buildPpaDeltas } from './workspaceCompare'

interface ReportWorkspace {
  id: string
  metrics: SpecActualMetrics
  parameters: Record<string, unknown>
}

interface ProjectComparisonReport {
  projectName: string
  projectRoot: string
  targets?: DesignSpecTargets | null
  workspaces: readonly ParetoWorkspace[]
  axes?: ParetoAxes
  a: ReportWorkspace
  b: ReportWorkspace
}

function escapeMarkdown(text: string) {
  return text
    .replace(/[\r\n]+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\\|`*_~[\]#]/g, '\\$&')
}

function table(headers: string[], rows: string[][]) {
  return [headers, headers.map(() => '---'), ...rows]
    .map((row) => `| ${row.map(escapeMarkdown).join(' | ')} |`)
    .join('\n')
}

function valueText(value: unknown) {
  return value === undefined
    ? '—'
    : typeof value === 'string'
      ? value
      : JSON.stringify(value)
}

export function buildProjectComparisonMarkdown({
  projectName,
  projectRoot,
  targets,
  workspaces,
  axes = 'fmax-area',
  a,
  b,
}: ProjectComparisonReport): string {
  const left = evaluateDesignSpec(targets, a.metrics)
  const right = evaluateDesignSpec(targets, b.metrics)
  const { xLabel, yLabel, xUnit, yUnit } = paretoAxes[axes]
  const axisLabels = {
    fmax: 'Fmax',
    qorScore: 'QoR Score',
    area: 'Die Area',
    power: 'Total Power',
  }
  const format = (value: number | null | undefined, unit = '') =>
    finiteMetric(value) ? [value, unit].filter((item) => item !== '').join(' ') : '—'
  const optimal = buildParetoScatterPoints(workspaces, axes)
    .points.filter(({ optimal }) => optimal)
    .sort((a, b) => a.x - b.x || a.workspace.id.localeCompare(b.workspace.id))
  const changes = buildParameterDiff(a.parameters, b.parameters).filter(
    ({ changed }) => changed,
  )

  return [
    `# Project Comparison — ${escapeMarkdown(projectName)}`,
    `**Project path** ${escapeMarkdown(projectRoot)}\n\n**Workspace A** ${escapeMarkdown(a.id)}\n\n**Workspace B** ${escapeMarkdown(b.id)}`,
    '## Design Spec Target Scorecard',
    left.total
      ? table(
          ['Metric', 'Target', `A · ${a.id}`, `B · ${b.id}`],
          left.items.map((item, i) => [
            item.label,
            item.targetText,
            `${item.actualText} (${item.status})`,
            `${right.items[i].actualText} (${right.items[i].status})`,
          ]),
        )
      : 'No design targets configured.',
    ...(targets?.notes ? [`**Notes** ${escapeMarkdown(targets.notes)}`] : []),
    `## Pareto-optimal Workspaces (${axisLabels[xLabel]} vs ${axisLabels[yLabel]})`,
    optimal.length
      ? table(
          ['Workspace', axisLabels[xLabel], axisLabels[yLabel], 'DRC', 'Baseline'],
          optimal.map(({ workspace, x, y }) => [
            workspace.id,
            format(x, xUnit),
            format(y, yUnit),
            format(workspace.drcCount),
            workspace.isBaseline ? 'Yes' : '—',
          ]),
        )
      : 'No workspaces have both axis metrics.',
    '## Side-by-Side PPA Deltas',
    table(
      ['Metric', `A · ${a.id}`, `B · ${b.id}`, 'Δ (B − A)', 'Verdict'],
      buildPpaDeltas(a.metrics, b.metrics).map((row) => [
        row.label,
        format(row.valueA, row.unit),
        format(row.valueB, row.unit),
        row.delta === null
          ? '—'
          : [
              signedMetricText(row.delta, row.unit),
              row.relativePct === null
                ? ''
                : `(${signedMetricText(row.relativePct, '%')})`,
            ]
              .filter(Boolean)
              .join(' '),
        row.verdict,
      ]),
    ),
    '## Parameter Differences',
    changes.length
      ? table(
          ['Parameter', `A · ${a.id}`, `B · ${b.id}`],
          changes.map(({ key, valueA, valueB }) => [
            key,
            valueText(valueA),
            valueText(valueB),
          ]),
        )
      : 'No parameter differences.',
    '',
  ].join('\n\n')
}
