import { eccCliFlowStepId } from '@ecos-studio/shared'
import type {
  AiExperienceMode,
  AiFailureTriageSummary,
  AiStepDiagnosticData,
  AiWorkspaceHealthStatus,
  ResolvedAgentPriors,
} from '@ecos/ai-core'
import {
  buildFailureTriageSummary,
  inspectStepFailureEvidence,
  matchKnownCase,
  type CaseEvidence,
} from '@ecos/ai-core/diagnosis'
import { redactCopilotText } from '@ecos/ai-core/playbook'
import type { FlowStepSummary, WorkspaceOverviewCore } from '@ecos-studio/shared'
import type { StepDashboardData } from '@/composables/stepDashboardSnapshot'
import { diagnoseFailure } from '../workbench-v2/failureDiagnosis'
import { extractLogSourceLinks } from '../workbench-v2/logSourceLinks'

interface Metric {
  id: string
  value: number | null
  unit?: string | null
}

function utilizationRatio(value: number, unit: Metric['unit']) {
  if (unit === 'ratio') return value
  if (unit === '%' || unit === 'percent') return value / 100
  // Legacy metrics may omit the unit.
  return value > 2 ? value / 100 : value
}

function measurements(metrics: Metric[]): CaseEvidence {
  const result: CaseEvidence = {}
  let effective: number | undefined
  for (const { id, value, unit } of metrics) {
    if (value == null || !Number.isFinite(value)) continue
    const key = id.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (key.includes('wns')) {
      const field = key.includes('hold') ? 'holdWns' : 'setupWns'
      result[field] = Math.min(
        result[field] ?? Infinity,
        unit === 'ps' ? value / 1000 : value,
      )
    } else if (/drc(count|violations|violationcount|errors)$/.test(key)) {
      result.drcCount = Math.max(result.drcCount ?? 0, value)
    } else if (key === 'effectivestdcellutilization') {
      effective = utilizationRatio(value, unit)
    } else if (/(std(cell)?ut(il(ization)?)?|^utilization)(pct|percent)?$/.test(key)) {
      result.stdCellUtilization = utilizationRatio(value, unit)
    }
  }
  if (effective != null) result.stdCellUtilization = effective
  return result
}

export function workspaceHealth(
  overview: WorkspaceOverviewCore | null,
): AiWorkspaceHealthStatus {
  if (!overview) return {}
  const { flow, qor, artifacts, resultFreshness } = overview
  const stale = new Set(resultFreshness?.staleStepIds.map(eccCliFlowStepId))
  const fresh = (stepId: string) => !stale.has(eccCliFlowStepId(stepId))
  const steps =
    flow.status === 'ready' || flow.status === 'partial' ? flow.data.steps : []
  const failed =
    steps.find((step) => step.state === 'failed') ??
    steps.find(
      (step) =>
        step.state === 'blocked' ||
        step.checklistStatus === 'blocked' ||
        step.failure?.kind === 'gate_blocked',
    )
  const metrics =
    qor.status === 'ready' || qor.status === 'partial'
      ? qor.data.metrics.filter((m) => fresh(m.stepId))
      : []
  const { setupWns, holdWns, drcCount } = measurements(metrics)
  const section = overview.flowInsights
  const insights =
    section?.status === 'ready' || section?.status === 'partial' ? section.data : null
  const sta = fresh('sta') ? insights?.sta : null
  const hasLayout =
    (artifacts?.status === 'ready' || artifacts?.status === 'partial') &&
    artifacts.data.items.some(
      (item) =>
        item.availability === 'available' &&
        (!item.stepId || fresh(item.stepId)) &&
        ['layout_image', 'layout_geometry', 'harden_output'].includes(item.kind),
    )
  return {
    hasFailure: !!failed,
    failedStep: failed?.stepId,
    hasTimingGap:
      (sta?.worstSetup?.wns ?? setupWns ?? 0) < 0 ||
      (sta?.worstHold?.wns ?? holdWns ?? 0) < 0,
    hasDrc: ((fresh('drc') ? insights?.drc.totalCount : null) ?? drcCount ?? 0) > 0,
    hasLayout:
      hasLayout ||
      steps.some(
        (step) =>
          fresh(step.stepId) &&
          /^(route|routing|drc|harden)$/i.test(step.stepId) &&
          ['succeeded', 'warning'].includes(step.state),
      ),
  }
}

export function diagnosisState(step?: FlowStepSummary, data?: StepDashboardData | null) {
  const state = step?.state ?? data?.run.state.toLowerCase()
  if (state === 'failed' || state === 'blocked') return state
  if (state === 'running' || state === 'cancelled') return null
  if (step?.failure?.kind === 'gate_blocked' || step?.checklistStatus === 'blocked')
    return 'blocked'
  if (
    state === 'warning' ||
    step?.checklistStatus === 'attention' ||
    step?.notices?.some((n) => n.level === 'warning')
  )
    return 'warning'
  if (!data || data.staleRevision != null || state === 'not-started') return null
  if (data.checklist.blocked || data.qor.blocked || data.qor.status === 'blocked')
    return 'blocked'
  return data.checklist.warning || data.qor.warning ? 'warning' : null
}

export function buildStepAiDiagnosis(input: {
  stepId: string
  state: 'failed' | 'blocked' | 'warning'
  step?: FlowStepSummary
  data?: StepDashboardData | null
  logExcerpt?: string
  params?: unknown
  experienceMode?: AiExperienceMode
  priors?: ResolvedAgentPriors
}) {
  const { stepId, step, state, experienceMode, priors, params } = input
  const data = input.data?.staleRevision == null ? input.data : null
  const failure = step?.failure
  // A confirmed ECC gate takes priority over a text match on “macro placement”.
  if (failure?.code === 'macro.manual_placement_required') {
    const gate = diagnoseFailure(
      { step: stepId, persistedFailure: failure },
      (_en, zh) => zh,
    )
    const triage: AiFailureTriageSummary = {
      category: failure.code,
      plainConclusion: (experienceMode === 'expert' ? '' : '先说结论：') + gate.summary,
      rootCauseLabel: '流程正在等待宏单元位置。',
      knownCase: null,
      recommendedNextStep: gate.suggestions[0],
      fallbackStep: '如果无法打开版图，请检查上一步布图规划的输出和日志。',
      quickPrompt:
        '请排查 ' +
        stepId +
        ' 的手动摆放要求，说明如何在 Chip Viewer 中检查并保存宏单元位置。',
      actions: [
        {
          id: 'layout',
          kind: 'jump_layout',
          stepId: 'macro_placement',
          label: '打开 Chip Viewer',
        },
        { id: 'logs', kind: 'jump_step', stepId, label: '查看日志' },
      ],
    }
    return { triage }
  }
  const errorText = redactCopilotText(
    [
      failure?.code,
      failure?.summary,
      failure?.message,
      failure?.hint,
      ...(failure?.evidence?.map((item) => item.text) ?? []),
      ...(step?.notices?.filter((n) => n.level !== 'info').map((n) => n.message) ?? []),
      ...(data?.checklist.items
        .filter((i) => i.blocked || i.state === 'warning')
        .map((i) => i.title + ' ' + i.summary) ?? []),
      ...(data?.qor.gates
        .filter((g) => g.state === 'failed' || g.state === 'warning')
        .map((g) => g.title) ?? []),
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 4096) +
      '\n' +
      (input.logExcerpt ?? '').slice(-8192),
  )
  const metrics = measurements(data?.measurements?.metrics ?? [])
  const timing = data?.timingAnalysis?.overview
  const evidence = {
    ...metrics,
    failedStep: eccCliFlowStepId(stepId),
    errorText,
    category: ['timeout', 'infra', 'tool_crash'].includes(failure?.kind ?? '')
      ? failure?.kind
      : undefined,
    setupWns: timing?.worstSetup?.wns ?? metrics.setupWns,
    holdWns: timing?.worstHold?.wns ?? metrics.holdWns,
    drcCount: metrics.drcCount ?? data?.drcInsights?.snapshots[0]?.total,
  }
  const stepLabel = step?.name || stepId
  const currentParams =
    params && typeof params === 'object' && !Array.isArray(params)
      ? (params as Record<string, unknown>)
      : undefined
  const triage = buildFailureTriageSummary(
    { ...evidence, stepLabel, experienceMode, currentParams },
    priors,
  )
  const actions = triage.actions.filter((a) => a.kind !== 'jump_step')
  actions.unshift({ id: 'logs', kind: 'jump_step', stepId, label: '查看日志' })
  if (failure?.cause_step && failure.cause_step !== stepId)
    actions.push({
      id: 'cause',
      kind: 'jump_step',
      stepId: failure.cause_step,
      label: '查看上游步骤',
    })
  if ((evidence.drcCount ?? 0) > 0 && !actions.some((a) => a.kind === 'jump_layout')) {
    actions.push({ id: 'layout', kind: 'jump_layout', stepId, label: '查看布局' })
  }
  const facts = failure?.facts
  const source =
    typeof facts?.file === 'string'
      ? {
          file: facts.file,
          line: typeof facts.line === 'number' ? facts.line : undefined,
        }
      : extractLogSourceLinks(errorText)[0]
  if (source)
    actions.push({
      id: 'source',
      kind: 'open_file',
      filePath: source.file,
      line: source.line,
      label: '打开源文件',
    })
  if (state !== 'warning') return { triage: { ...triage, actions } }

  const inspection = inspectStepFailureEvidence(evidence.failedStep, errorText)
  const diagnostic: AiStepDiagnosticData = {
    stepId,
    stepLabel,
    state,
    actions,
    inspectionKind:
      inspection?.kind ??
      (triage.category === 'setup' || triage.category === 'hold' ? 'timing' : 'general'),
    knownCase: inspection?.category === 'oom' ? null : matchKnownCase(evidence, priors),
    summary: [triage.rootCauseLabel, triage.recommendedNextStep, triage.fallbackStep]
      .filter(Boolean)
      .join(' · '),
    repairFields: triage.repairFields,
    rerunFromStep: triage.rerunFromStep,
    preferFork: !!triage.repairFields?.length,
  }
  return { diagnostic }
}
