import { buildIcs55_9tClosureRecipes } from '@ecos/ai-core'
import {
  ECC_FLOW_STEPS,
  persistedStepName,
  type TuningCandidateProposal,
  type TuningCandidateRecord,
  type TuningSessionSnapshot,
  type TuningRoundRecord,
} from '@ecos-studio/shared'
import { sha256 } from '../rtlPatch'
import type { EccOutcome } from './eccExecutionAdapter'
import { runIdFor } from './runnerIds'
import type { ExecutionContext } from './orchestration'
import {
  estimateBackendInflationSafetyWindow,
  evaluatePreRouteCongestionGate,
  buildReadOnlyRtlRecommendations,
  selectParetoFrontier,
} from '@ecos/ai-core/ppa'
import { structuralAdvice } from './pareto'
import {
  evaluateTuningGoal,
  parseSetEntries,
  rankTuningCandidates,
} from '@ecos/ai-core/tuning'
import { buildPlannerQorContext, enabled, plan } from './runnerPlanner'

const now = () => new Date().toISOString()
const steps = ECC_FLOW_STEPS.map(persistedStepName)
function proposals(
  t: TuningSessionSnapshot,
  plannedCoreUtil?: number,
): TuningCandidateProposal[] {
  const m = t.bestMetrics ?? t.baselineMetrics
  const recipes = buildIcs55_9tClosureRecipes(
    { coreUtil: plannedCoreUtil },
    { setupWnsNs: m?.setupWns, holdWnsNs: m?.holdWns, drcCount: m?.drcCount },
  )
  const congested =
    (m?.drcCount ?? 0) > 0 ||
    t.rounds
      .at(-1)
      ?.proposedCandidates.some(
        (c) => c.pruneDetails?.reason === 'pruned_pre_route_congestion',
      )
  const fast =
    t.targets.objective === 'timing' ||
    t.targets.ppaPreference === 'max_frequency' ||
    (m?.setupWns ?? 0) < 0
  const util = t.inflationEstimate?.recommendedCoreUtil ?? 0.5
  const previous = t.bestEffectiveParams?.['floorplan.core_util']
  const base = typeof previous === 'number' ? previous : util
  const direction = congested || fast ? -1 : t.targets.objective === 'area' ? 1 : 0
  const strategies = ['DELAY 4', 'AREA 2', 'DELAY 6', 'AREA 6']
  const primary = fast
    ? 0
    : t.targets.objective === 'area' || t.targets.ppaPreference === 'min_area'
      ? 1
      : t.targets.objective === 'power' || t.targets.ppaPreference === 'min_power'
        ? 3
        : 0
  return Array.from({ length: t.budget.candidatesPerRound }, (_, index) => {
    const recipe = recipes[((congested ? 2 : fast ? 1 : 0) + index) % recipes.length]
    const delta =
      (direction * 0.03 + [0, -0.05, 0.04, -0.08][index]) / (1 + t.stagnationCount)
    const minUtil = congested || base < 0.25 ? 0.15 : 0.25
    const next = Math.max(minUtil, Math.min(0.65, base + delta - 0.01 * t.currentRound))
    const qorProfile = fast
      ? 'timing_critical'
      : t.targets.objective === 'area' || t.targets.ppaPreference === 'min_area'
        ? 'area_optimized'
        : t.targets.objective === 'power' || t.targets.ppaPreference === 'min_power'
          ? 'low_power'
          : 'balanced'
    const sets = [
      ...(t.targets.fromStep === 'synthesis'
        ? ['synthesis.strategy=' + strategies[(primary + index + t.currentRound - 1) % 4]]
        : []),
      ...recipe.sets
        .filter((v) => !v.startsWith('qor.profile='))
        .map((v) =>
          v.startsWith('floorplan.core_util=')
            ? 'floorplan.core_util=' + next.toFixed(3)
            : v,
        ),
      'qor.profile=' + qorProfile,
    ]
    return {
      label: recipe.title + ' ' + (index + 1),
      rationale: recipe.title + '，本轮采用 ' + sets.join('、') + '。',
      sets,
      parentWorkspaceId: t.bestCandidateWorkspaceId ?? t.sourceWorkspaceId,
    }
  })
}
async function newRound(ctx: ExecutionContext) {
  const t = ctx.job.tuning!
  t.status = 'planning'
  const m = t.bestMetrics ?? t.baselineMetrics
  const previous = t.bestEffectiveParams?.['floorplan.core_util']
  const plannedCoreUtil =
    m?.coreUtilization ??
    (typeof previous === 'number'
      ? previous
      : await ctx.ecc.configuredCoreUtil?.(
          t.projectRoot,
          t.bestCandidateWorkspaceId ?? t.sourceWorkspaceId,
        ))
  t.inflationEstimate = estimateBackendInflationSafetyWindow({
    priors: ctx.job.priors,
    plannedCoreUtil,
    timingTight: (m?.setupWns ?? 0) < 0,
  })
  const managed = enabled(ctx) && ['auto', 'managed_llm'].includes(t.plannerMode)
  const latestOutcome = Object.values(ctx.job.outcomes).at(-1)
  const qorContext = buildPlannerQorContext(latestOutcome)
  const proposed = managed
    ? await plan(
        ctx,
        {
          metrics: m,
          objective: t.targets.objective,
          round: t.currentRound + 1,
          ...(qorContext ? { qorContext } : {}),
        },
        t.budget.candidatesPerRound,
      )
    : undefined
  const round: TuningRoundRecord = {
    roundIndex: ++t.currentRound,
    plannerUsed: proposed ? 'managed_llm' : 'deterministic',
    fallbackReason: managed && !proposed ? '模型不可用或提案未通过校验。' : null,
    analysisSummary:
      plannedCoreUtil == null
        ? '未测得或配置 core_util，以下估算基于默认先验。' + t.inflationEstimate.summary
        : t.inflationEstimate.summary,
    createdAt: now(),
    improved: false,
    proposedCandidates: [],
    pendingProposals: proposed ?? proposals(t, plannedCoreUtil),
  }
  t.rounds.push(round)
  if (t.plannerMode === 'step_approval') t.status = 'awaiting_approval'
  ctx.checkpoint('round ' + round.roundIndex)
  return round
}
function prune(ctx: ExecutionContext, outcome: EccOutcome, step: string) {
  const t = ctx.job.tuning!
  const m = outcome.metrics
  const area = t.targets.maxDieAreaUm2
  const lowerBound = outcome.cellArea ?? m.dieArea
  if (step === 'synthesis' && area != null && lowerBound != null && lowerBound > area) {
    return {
      stage: step,
      reason: 'synthesis_screen_eliminated' as const,
      stdCellUtilization: m.stdCellUtilization ?? null,
      congestionSeverity: null,
      setupWnsNs: m.setupWns,
      thresholdDetail: lowerBound + ' > ' + area,
      summary: '综合面积超出目标',
    }
  }
  if (step === 'timing_optimization') {
    if (
      outcome.preRouteEarlyWarning?.triggered &&
      outcome.preRouteEarlyWarning.severity === 'PRUNE'
    ) {
      const warning = outcome.preRouteEarlyWarning
      return {
        stage: step,
        reason: 'pruned_pre_route_congestion' as const,
        stdCellUtilization: m.stdCellUtilization ?? null,
        congestionSeverity: m.congestionSeverity ?? null,
        setupWnsNs: m.setupWns,
        thresholdDetail:
          warning.reasons.join('; ') ||
          `std_ut>${warning.std_ut_guard} / cong>${warning.congestion_limit}`,
        summary: warning.recommended_action ?? '布线前早期预警触发剪枝',
      }
    }
    const estimate = estimateBackendInflationSafetyWindow({
      priors: ctx.job.priors,
      cellCount: outcome.cellCount,
      plannedCoreUtil: m.coreUtilization,
    })
    return evaluatePreRouteCongestionGate({
      priors: ctx.job.priors,
      ...m,
      stdCellUtilization:
        m.stdCellUtilization ??
        (m.coreUtilization != null ? estimate.predictedFinalStdUt : null),
      setupWnsNs: m.setupWns,
      clockPeriodNs: outcome.clockPeriodNs,
      completedSteps: outcome.completed,
      currentStep: step,
    })
  }
}
async function targetStep(ctx: ExecutionContext, workspaceId: string, preferred: string) {
  const t = ctx.job.tuning!
  const fallback = persistedStepName(preferred)
  const resolved = await ctx.ecc.resolveTargetStep?.(
    t.projectRoot,
    workspaceId,
    preferred,
  )
  return persistedStepName(resolved ?? fallback)
}
async function evaluate(ctx: ExecutionContext, c: TuningCandidateRecord) {
  const t = ctx.job.tuning!
  const { enableStagePruning, enableSynthesisScreen, enablePreRouteCongestionGate } =
    t.budget
  const from = persistedStepName(c.fromStep ?? t.targets.fromStep)
  const to = await targetStep(
    ctx,
    c.parentWorkspaceId ?? t.sourceWorkspaceId,
    t.targets.toStep,
  )
  if (steps.indexOf(to) < steps.indexOf(from)) throw Error('flow_range_invalid')
  c.toStep = to
  const stages = []
  if (enableStagePruning) {
    if (enableSynthesisScreen && from === 'synthesis' && to !== from)
      stages.push('synthesis')
    if (
      enablePreRouteCongestionGate &&
      steps.indexOf(from) <= steps.indexOf('timing_optimization') &&
      steps.indexOf(to) > steps.indexOf('timing_optimization')
    )
      stages.push('timing_optimization')
  }
  stages.push(to)
  c.status = 'running'
  for (const [index, step] of stages.entries()) {
    const key = c.workspaceId + '-' + step
    c.currentStep = step
    c.funnelStage = step === 'synthesis' ? 'synthesis_screen' : 'full_candidate'
    c.jobId = runIdFor(t.id, key)
    const outcome = await ctx.run({
      workspaceId: c.workspaceId,
      key,
      sourceWorkspaceId: c.parentWorkspaceId!,
      fromStep: index ? undefined : from,
      toStep: step,
      sets: index ? [] : c.sets,
    })
    c.metrics = outcome.metrics
    c.completedSteps = outcome.completed.length
    if (!outcome.ok) {
      c.status = 'failed'
      c.failureSummary = outcome.failedStep ?? 'ECC failed'
      break
    }
    if (index < stages.length - 1) c.pruneDetails = prune(ctx, outcome, step)
    if (c.pruneDetails) {
      c.status = 'pruned'
      c.pruneReason = c.pruneDetails.summary
      break
    }
    if (step === to) {
      c.status = 'succeeded'
      c.goalCheck = evaluateTuningGoal(c.metrics, t.targets)
      c.score = c.goalCheck.totalScore
      c.effectiveParams = parseSetEntries(c.sets)
    }
  }
  ctx.checkpoint('candidate ' + c.status)
}
function rank(t: TuningSessionSnapshot, round: TuningRoundRecord) {
  const candidates = t.rounds
    .flatMap((r) => r.proposedCandidates)
    .filter((c) => c.status === 'succeeded')
  const ranked = rankTuningCandidates(candidates, t.targets)
  const best = ranked.find((c) => round.proposedCandidates.includes(c))
  round.bestWorkspaceId = best?.workspaceId
  round.bestScore = best?.score
  round.improved = !!best && ranked[0] === best
  if (best && round.improved) {
    t.bestMetrics = best.metrics
    t.bestCandidateWorkspaceId = best.workspaceId
    t.bestScore = best.score!
    t.bestEffectiveParams = best.effectiveParams
    t.bestGoalSatisfied = best.goalCheck!.satisfied
  }
  t.stagnationCount = round.improved ? 0 : t.stagnationCount + 1
  t.paretoFrontier = selectParetoFrontier(
    candidates.map((c) => ({
      workspaceId: c.workspaceId,
      label: c.label,
      sets: c.sets,
      metrics: c.metrics,
      score: c.score!,
      goalSatisfied: c.goalCheck!.satisfied,
    })),
    4,
  )
  const cliff = round.proposedCandidates.find(
    (c) => c.pruneDetails || (c.metrics?.setupWns ?? 0) < 0,
  )
  t.rtlRecommendations = buildReadOnlyRtlRecommendations({
    targets: t.targets,
    metrics: t.bestMetrics,
    stagnationCount: t.stagnationCount,
  })
  if (
    (cliff || t.stagnationCount >= t.budget.stagnationLimit) &&
    !t.rtlRecommendations.length
  )
    t.rtlRecommendations.push(
      structuralAdvice(cliff?.pruneReason ?? (cliff ? 'setup_timing' : 'stagnation')),
    )
  round.finishedAt = now()
}
async function cleanup(ctx: ExecutionContext) {
  const t = ctx.job.tuning!
  for (const c of t.rounds.flatMap((r) => r.proposedCandidates)) {
    if (
      c.cleanedUp ||
      c.workspaceId === t.bestCandidateWorkspaceId ||
      t.paretoFrontier?.some((p) => p.workspaceId === c.workspaceId)
    )
      continue
    const revision = ctx.job.outcomes[c.workspaceId + '-' + c.currentStep]?.revision
    if (!revision || !c.parentWorkspaceId) continue
    ctx.signal.throwIfAborted()
    ctx.checkpoint('cleanup ' + c.workspaceId)
    try {
      await ctx.ecc.cleanup(t.projectRoot, c.workspaceId, c.parentWorkspaceId, revision)
      c.cleanedUp = true
    } catch {
      c.cleanedUp = false
    }
  }
}
export async function tuningExecutor(ctx: ExecutionContext) {
  const { job } = ctx
  const t = job.tuning!
  if (job.harden) {
    t.hardenJobId = runIdFor(t.id, 'harden')
    const candidate = t.rounds
      .flatMap((r) => r.proposedCandidates)
      .find((c) => c.workspaceId === job.harden)
    const finalStep = persistedStepName(
      candidate?.currentStep ?? candidate?.toStep ?? t.targets.toStep,
    )
    const result = await ctx.run({
      key: 'harden',
      workspaceId: job.harden,
      expectedRevision:
        job.outcomes[job.harden + '-' + finalStep]?.revision ??
        job.outcomes[job.harden + '-' + persistedStepName(t.targets.toStep)]?.revision,
      sets: [],
      toStep: 'harden',
    })
    t.status = result.ok && result.signoff === 'PASS' ? 'succeeded' : 'failed'
    return
  }
  if (t.baselineMetrics === undefined) {
    t.baselineMetrics = await ctx.ecc.baseline(t.projectRoot, t.sourceWorkspaceId)
    ctx.checkpoint('baseline')
  }
  while (!t.stopReason) {
    ctx.signal.throwIfAborted()
    let round = t.rounds.at(-1)
    if (!round || round.finishedAt) round = await newRound(ctx)
    if (t.status === 'awaiting_approval') return
    if (round.pendingProposals) {
      round.proposedCandidates = round.pendingProposals.map((p, i) => ({
        ...p,
        workspaceId:
          'cand_tune_' +
          sha256(t.id).slice(0, 10) +
          '_r' +
          round.roundIndex +
          '_' +
          (i + 1),
        parentWorkspaceId: p.parentWorkspaceId ?? t.sourceWorkspaceId,
        jobId: null,
        status: 'pending',
        toStep: t.targets.toStep,
      }))
      round.pendingProposals = null
    }
    t.status = 'running_round'
    ctx.checkpoint('running round')
    for (const c of round.proposedCandidates)
      if (['running', 'pending'].includes(c.status)) await evaluate(ctx, c)
    rank(t, round)
    if (
      t.bestGoalSatisfied &&
      (t.budget.mode !== 'deep_pareto' || t.currentRound >= t.budget.maxRounds)
    )
      t.stopReason = 'goal_satisfied'
    else if (t.stagnationCount >= t.budget.stagnationLimit)
      t.stopReason = 'stagnation_limit'
    else if (t.currentRound >= t.budget.maxRounds) t.stopReason = 'max_rounds_reached'
    ctx.checkpoint('ranked')
  }
  await cleanup(ctx)
  t.status =
    t.stopReason === 'goal_satisfied'
      ? 'succeeded'
      : t.stopReason === 'stagnation_limit'
        ? 'stopped_stagnation'
        : 'stopped_budget'
}
