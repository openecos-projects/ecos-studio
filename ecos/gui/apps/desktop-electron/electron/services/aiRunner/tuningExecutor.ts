import {
  activePlanStep,
  buildIcs55_9tClosureRecipes,
  isConfirmedCongestion,
  isUnsupportedTuningKey,
} from '@ecos/ai-core'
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
  readPreRouteWarning,
  buildReadOnlyRtlRecommendations,
  selectParetoFrontier,
} from '@ecos/ai-core/ppa'
import {
  allowsHoldRepair,
  canChangeFloorplan,
  checkPendingSettings,
  HOLD_RECIPE_ID,
  recipeMetrics,
  recipeSettings,
} from './floorplanSettings'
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
  settings: Awaited<ReturnType<typeof recipeSettings>>,
  select: (sets: readonly string[]) => string[],
  restart?: (sets: readonly string[], fromStep: string) => string,
): TuningCandidateProposal[] {
  const m = t.bestMetrics ?? t.baselineMetrics
  const available = buildIcs55_9tClosureRecipes(settings, recipeMetrics(m))
  const congested = isConfirmedCongestion(m)
  const fast =
    t.targets.objective === 'timing' ||
    t.targets.ppaPreference === 'max_frequency' ||
    (m?.setupWns ?? 0) < 0
  // The kit may sort recommendations or omit an inapplicable preset. Preserve
  // the original three-way rotation by ID, independent of its display order.
  const cycle = ['balanced_9t', 'timing_9t', 'congestion_9t']
  const start = cycle.indexOf(
    congested ? 'congestion_9t' : fast ? 'timing_9t' : 'balanced_9t',
  )
  const ids = [...cycle.slice(start), ...cycle.slice(0, start)]
  if ((m?.holdWns ?? 0) < 0) {
    if (!congested && (m?.setupWns ?? 0) >= 0) ids.unshift(HOLD_RECIPE_ID)
    else ids.push(HOLD_RECIPE_ID)
  }
  const recipes = ids.flatMap((id) => available.filter((recipe) => recipe.id === id))
  if (!recipes.length) return []
  const strategies = ['DELAY 4', 'AREA 2', 'DELAY 6', 'AREA 6']
  const primary = fast
    ? 0
    : t.targets.objective === 'area' || t.targets.ppaPreference === 'min_area'
      ? 1
      : t.targets.objective === 'power' || t.targets.ppaPreference === 'min_power'
        ? 3
        : 0
  const trials: TuningCandidateProposal[] = []
  for (
    let index = 0;
    index < t.budget.candidatesPerRound + recipes.length &&
    trials.length < t.budget.candidatesPerRound;
    index++
  ) {
    const recipe = recipes[index % recipes.length]
    const holdRepair = recipe.id === HOLD_RECIPE_ID
    const sets = select([
      ...(!holdRepair && persistedStepName(t.targets.fromStep) === 'synthesis'
        ? [
            'synthesis.strategy=' +
              strategies[(primary + index + t.currentRound - 1) % strategies.length],
          ]
        : []),
      ...recipe.sets,
    ])
    if (!sets.length || trials.some((trial) => trial.sets.join('\n') === sets.join('\n')))
      continue
    trials.push({
      ...(holdRepair && restart ? { fromStep: restart(sets, t.targets.fromStep) } : {}),
      label: recipe.title + ' ' + (index + 1),
      rationale: recipe.title + '，本轮采用 ' + sets.join('、') + '。',
      sets,
      parentWorkspaceId: t.bestCandidateWorkspaceId ?? t.sourceWorkspaceId,
    })
  }
  return trials
}
async function newRound(ctx: ExecutionContext) {
  const t = ctx.job.tuning!
  t.status = 'planning'
  const m = t.bestMetrics ?? t.baselineMetrics
  const parentWorkspaceId = t.bestCandidateWorkspaceId ?? t.sourceWorkspaceId
  const parameters = await ctx.ecc.tuningParameters?.(
    t.projectRoot,
    parentWorkspaceId,
    ctx.signal,
  )
  const through = await targetStep(ctx, parentWorkspaceId, t.targets.toStep)
  if (parameters) ctx.tuningScope = { source: parentWorkspaceId, parameters }
  const settings = await recipeSettings(
    ctx.ecc,
    t.projectRoot,
    parentWorkspaceId,
    m,
    t.bestEffectiveParams?.['floorplan.core_util'],
  )
  const select = (sets: readonly string[]) => {
    const selected =
      parameters?.select(sets, t.targets.fromStep, through) ??
      sets.filter((set) => !isUnsupportedTuningKey(set.split('=')[0]))
    return (m?.holdWns ?? 0) < 0
      ? selected.filter((set) => allowsHoldRepair(set, settings.holdMargin))
      : selected
  }
  // A later fork cannot consume an area change without invalidating the reused prefix.
  if (!canChangeFloorplan(t.targets.fromStep)) settings.fixedOutline = true
  const plannedCoreUtil = settings.coreUtil
  t.inflationEstimate = estimateBackendInflationSafetyWindow({
    priors: ctx.job.priors,
    plannedCoreUtil,
    stdCellUtilization: m?.stdCellUtilization,
    fixedOutline: settings.fixedOutline,
    timingTight: (m?.setupWns ?? 0) < 0,
  })
  const managed = enabled(ctx) && ['auto', 'managed_llm'].includes(t.plannerMode)
  const latestOutcome = Object.entries(ctx.job.outcomes)
    .reverse()
    .find(([key]) => key.startsWith(parentWorkspaceId + '-'))?.[1]
  const qorContext = buildPlannerQorContext(latestOutcome)
  const modelProposals = managed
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
  const proposed = modelProposals?.filter((p) => select(p.sets).length === p.sets.length)
  const round: TuningRoundRecord = {
    roundIndex: ++t.currentRound,
    plannerUsed: proposed?.length ? 'managed_llm' : 'deterministic',
    fallbackReason: managed && !proposed?.length ? '模型不可用或提案未通过校验。' : null,
    analysisSummary:
      plannedCoreUtil == null && m?.stdCellUtilization == null && !settings.fixedOutline
        ? '未测得或配置 core_util，以下估算基于默认先验。' + t.inflationEstimate.summary
        : t.inflationEstimate.summary,
    createdAt: now(),
    improved: false,
    proposedCandidates: [],
    pendingProposals: proposed?.length
      ? proposed.map((p) => ({ ...p, parentWorkspaceId }))
      : proposals(t, settings, select, parameters?.restart),
  }
  if (!round.pendingProposals?.length) throw Error('no_supported_tuning_setting')
  t.rounds.push(round)
  if (t.plannerMode === 'step_approval') t.status = 'awaiting_approval'
  ctx.checkpoint('round ' + round.roundIndex)
  return round
}
function prune(ctx: ExecutionContext, outcome: EccOutcome, step: string) {
  const t = ctx.job.tuning!
  const m = outcome.metrics
  const area = t.targets.maxDieAreaUm2
  // A previous floorplan's die area is not a lower bound on a new synthesis.
  const lowerBound = outcome.cellArea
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
}
function recordPreRouteRisk(ctx: ExecutionContext, outcome: EccOutcome, stage: string) {
  const m = outcome.metrics
  const measured = readPreRouteWarning({
    priors: ctx.job.priors,
    ...m,
    setupWnsNs: m.setupWns,
    clockPeriodNs: outcome.clockPeriodNs,
    completedSteps: outcome.completed,
    currentStep: stage,
  })
  if (measured || outcome.completed.includes('routing')) return measured
  // Preserve a legacy QoR PRUNE as evidence only. Never run its suggested action.
  const warning = outcome.preRouteEarlyWarning
  if (!warning?.triggered) return null
  return {
    stage,
    reason: 'pre_route_risk' as const,
    autoStop: false as const,
    stdCellUtilization: m.stdCellUtilization ?? null,
    congestionSeverity: m.congestionSeverity ?? null,
    setupWnsNs: m.setupWns,
    thresholdDetail: warning.reasons.join('，'),
    summary: 'QoR 布线前风险提示。继续运行并检查布线实测结果。',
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
  return activePlanStep(resolved ?? fallback)
}
async function evaluate(ctx: ExecutionContext, c: TuningCandidateRecord) {
  const t = ctx.job.tuning!
  const { enableStagePruning, enableSynthesisScreen, enablePreRouteCongestionGate } =
    t.budget
  const from = activePlanStep(c.fromStep ?? t.targets.fromStep)
  const to = await targetStep(
    ctx,
    c.parentWorkspaceId ?? t.sourceWorkspaceId,
    t.targets.toStep,
  )
  if (
    steps.indexOf(from) < steps.indexOf(persistedStepName(t.targets.fromStep)) ||
    steps.indexOf(to) < steps.indexOf(from)
  )
    throw Error('flow_range_invalid')
  c.toStep = to
  const source = c.parentWorkspaceId ?? t.sourceWorkspaceId
  if (!ctx.job.step && ctx.tuningScope?.source !== source && ctx.ecc.tuningParameters)
    ctx.tuningScope = {
      source,
      parameters: await ctx.ecc.tuningParameters(t.projectRoot, source, ctx.signal),
    }
  // Only inspect a historical checkpoint when recovering its recorded result.
  // A new run always uses the active PlaceOpt CTS checkpoint.
  const checkpoint = ctx.job.outcomes[c.workspaceId + '-timing_optimization']
  const stages = []
  if (enableStagePruning) {
    if (enableSynthesisScreen && from === 'synthesis' && to !== from)
      stages.push('synthesis')
    if (
      enablePreRouteCongestionGate &&
      (checkpoint || (ctx.tuningScope?.parameters.includes('cts') ?? true)) &&
      steps.indexOf(from) <= steps.indexOf('cts') &&
      steps.indexOf(to) > steps.indexOf('cts')
    )
      stages.push('cts')
  }
  stages.push(to)
  c.status = 'running'
  for (const [index, step] of stages.entries()) {
    const historical = step === 'cts' && step !== to ? checkpoint : undefined
    const stage = historical ? 'timing_optimization' : step
    const key = c.workspaceId + '-' + stage
    c.currentStep = stage
    c.funnelStage = step === 'synthesis' ? 'synthesis_screen' : 'full_candidate'
    c.jobId = runIdFor(t.id, key)
    const outcome =
      historical ??
      (await ctx.run({
        workspaceId: c.workspaceId,
        key,
        sourceWorkspaceId: c.parentWorkspaceId!,
        fromStep: index ? undefined : from,
        toStep: step,
        sets: index ? [] : c.sets,
      }))
    c.metrics = outcome.metrics
    c.completedSteps = outcome.completed.length
    if (!outcome.ok) {
      c.status = 'failed'
      c.failureSummary = outcome.failedStep ?? 'ECC failed'
      break
    }
    if (step === 'cts') c.preRouteWarning = recordPreRouteRisk(ctx, outcome, stage)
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
      // A proposal can outlive its catalog. Check the entire edited round
      // before creating even the first workspace, then recheck at execution.
      if (round.plannerUsed === 'user_approved') {
        for (const candidate of round.proposedCandidates) {
          const source = candidate.parentWorkspaceId ?? t.sourceWorkspaceId
          candidate.toStep = await targetStep(ctx, source, t.targets.toStep)
          await checkPendingSettings(ctx, {
            key: candidate.workspaceId,
            projectRoot: t.projectRoot,
            workspaceId: candidate.workspaceId,
            sourceWorkspaceId: source,
            fromStep: candidate.fromStep ?? t.targets.fromStep,
            toStep: candidate.toStep,
            sets: candidate.sets,
          })
        }
      }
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
