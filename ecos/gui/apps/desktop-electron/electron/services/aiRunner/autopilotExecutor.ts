import { randomUUID } from 'node:crypto'
import { buildIcs55_9tClosureRecipes } from '@ecos/ai-core'
import type {
  AutopilotStage,
  AutopilotStatus,
  AutopilotRepairCategory,
} from '@ecos-studio/shared'
import { sha256 } from '../rtlPatch'
import type { EccOutcome } from './eccExecutionAdapter'
import { runIdFor } from './runnerIds'
import type { ExecutionContext } from './orchestration'
import {
  buildPpaObjectiveContract,
  estimateBackendInflationSafetyWindow,
  diagnosePpaSymptoms,
  selectParetoFrontier,
} from '@ecos/ai-core/ppa'
import {
  activePlanStep,
  estimateScoutFrequency,
  isFillerStep,
  isPhysicalImplementationStep,
} from '@ecos/ai-core/autopilot'
import { evaluateTuningGoal, mergeTuningTargets } from '@ecos/ai-core/tuning'
import { structuralAdvice } from './pareto'
import {
  allowsHoldRepair,
  HOLD_RECIPE_ID,
  recipeMetrics,
  recipeSettings,
} from './floorplanSettings'
import { buildPlannerQorContext, enabled, plan } from './runnerPlanner'
import { preflight, pause, expert } from './autopilotRtl'
import { delivery } from './autopilotDelivery'

const statuses: Record<AutopilotStage, AutopilotStatus> = {
  preflight: 'preflight',
  scout: 'scouting',
  first_pass: 'running_first_pass',
  repair: 'diagnosing',
  harden: 'hardening',
  delivery: 'hardening',
}
const now = () => new Date().toISOString()
function stage(ctx: ExecutionContext, name: AutopilotStage) {
  const a = ctx.job.autopilot!
  a.currentStage = name
  a.status = statuses[name]
  if (a.timeline.at(-1)?.stage !== name)
    a.timeline.push({
      id: randomUUID(),
      timestamp: now(),
      stage: name,
      level: 'info',
      title: name,
      detail: '执行 ' + name,
    })
  ctx.checkpoint(name)
}
function scout(ctx: ExecutionContext, r: EccOutcome) {
  const a = ctx.job.autopilot!
  const m = r.metrics
  const period =
    r.clockPeriodNs ?? (a.config.frequencyMhz ? 1000 / a.config.frequencyMhz : null)
  const estimate = estimateScoutFrequency({
    clockPeriodNs: period,
    setupWnsNs: a.config.noClock ? null : m.setupWns,
    measuredFrequencyMaxMhz: a.config.noClock ? null : m.frequencyMaxMhz,
  })
  const frequency =
    a.targetFrequencyMhz ??
    (a.goalMode === 'safe_pass'
      ? estimate.recommendedSafeMhz
      : estimate.recommendedBalancedMhz) ??
    a.config.frequencyMhz
  const area =
    m.dieArea ??
    (r.cellArea && m.plannedCoreUtil && !m.fixedOutline && !a.config.useMpc66
      ? r.cellArea / m.plannedCoreUtil
      : null)
  const ratio =
    area === null || !a.config.useMpc66
      ? null
      : area / (a.hardTargets?.maxDieAreaUm2 ?? 250000)
  a.scout = {
    workspaceId: a.workspaceId,
    jobId: runIdFor(a.id, 'scout'),
    mode: estimate.estimatedFmaxMhz == null ? 'fast_floorplan' : 'full_sta',
    status: r.ok ? 'succeeded' : 'failed',
    cellCount: r.cellCount ?? null,
    dieAreaUm2: area,
    setupWnsNs: m.setupWns,
    clockPeriodNs: period,
    ...estimate,
    appliedFrequencyMhz: frequency,
    mpcAreaFit:
      ratio === null
        ? 'not_applicable'
        : ratio > 1
          ? 'exceeds'
          : ratio >= 0.85
            ? 'tight'
            : 'fits',
    summary: '综合和布局估算',
  }
  a.inflationEstimate = estimateBackendInflationSafetyWindow({
    priors: ctx.job.priors,
    cellCount: r.cellCount,
    plannedCoreUtil: m.plannedCoreUtil,
    stdCellUtilization: m.stdCellUtilization,
    fixedOutline: m.fixedOutline || a.config.useMpc66,
    timingTight: (m.setupWns ?? 1) < 0,
    useMpc66: a.config.useMpc66,
  })
}
function diagnose(
  ctx: ExecutionContext,
  r: EccOutcome,
): AutopilotRepairCategory | 'emir_configuration' | undefined {
  if (r.emirTechnologyProblem) return 'emir_configuration'
  if (r.category) return r.category
  const a = ctx.job.autopilot!
  const m = r.metrics
  const step = r.failedStep ?? ''
  if (/synthesis|lec/.test(step)) return 'rtl_syntax_or_port'
  if (r.antennaViolations || /antenna|lvs/.test(step) || (m.lvsCount ?? 0) > 0)
    return 'lvs_or_antenna'
  if (
    r.emViolations ||
    (r.irDropRatio ?? 0) > 0.05 ||
    /emir/.test(step) ||
    (m.irDropMv ?? 0) > (a.hardTargets?.maxIrDropMv ?? Infinity)
  )
    return 'emir_ir_drop'
  const symptoms = diagnosePpaSymptoms({
    metrics: m,
    targets: { ...a.hardTargets, targetFrequencyMhz: a.targetFrequencyMhz },
    priors: ctx.job.priors,
  })
  switch (symptoms.find((item) => item.kind !== 'density_risk')?.kind) {
    case 'residual_hold':
      return 'hold_timing'
    case 'setup_shortfall':
      return a.repairRound >= 2 ? 'rtl_hard_bottleneck' : 'setup_timing'
    case 'area_over_target':
    case 'power_over_target':
    case 'congestion_cliff':
    case 'physical_violations':
    case 'tdrc_violations':
      return 'drc_or_congestion'
  }
  const topRootCause = r.prescriptions?.[0]?.root_cause_code
  if (
    topRootCause &&
    (!r.ok ||
      r.feasibilityVerdict === 'TIMING_FAIL' ||
      r.feasibilityVerdict === 'PHYSICAL_FAIL')
  ) {
    if (topRootCause === 'hold.violation') return 'hold_timing'
    if (topRootCause === 'setup.rtl_logic_depth_bound')
      return a.repairRound >= 2 ? 'rtl_hard_bottleneck' : 'setup_timing'
    if (topRootCause.startsWith('setup.')) return 'setup_timing'
    if (
      topRootCause === 'physical.congestion_cliff' ||
      topRootCause === 'tdrc.slew_cap_violation'
    )
      return 'drc_or_congestion'
  }
  if (!r.ok)
    return /routing|placement|drc/.test(step)
      ? 'drc_or_congestion'
      : /sta/.test(step)
        ? 'setup_timing'
        : 'flow_or_infra'
}
function mergeSets(base: readonly string[], overrides: readonly string[]): string[] {
  const out = new Map<string, string>()
  for (const entry of [...base, ...overrides]) {
    const idx = entry.indexOf('=')
    if (idx <= 0) continue
    out.set(entry.slice(0, idx), entry)
  }
  return [...out.values()]
}

async function targetStep(
  ctx: ExecutionContext,
  workspaceId: string,
  preferred = 'emir',
) {
  return activePlanStep(
    (await ctx.ecc.resolveTargetStep?.(
      ctx.session.projectRoot,
      workspaceId,
      preferred,
    )) ?? preferred,
  )
}

async function repair(ctx: ExecutionContext) {
  const { job, session } = ctx
  const a = job.autopilot!
  for (;;) {
    const previous = a.repairHistory.at(-1)
    if (previous?.status === 'running') {
      const round = previous.round
      const result = await ctx.run({
        workspaceId: a.workspaceId,
        key: 'repair-' + round,
        fromStep: activePlanStep(previous.fromStep),
        toStep: await targetStep(ctx, a.workspaceId),
        sets: previous.appliedSets,
      })
      previous.status = result.ok ? 'succeeded' : 'failed'
      previous.afterMetrics = result.metrics
      previous.finishedAt = now()
      const metrics: Record<string, string | number | boolean | null> = {}
      if (result.metrics.frequencyMaxMhz != null)
        metrics.frequencyMaxMhz = result.metrics.frequencyMaxMhz
      if (result.metrics.setupWns != null) metrics.setupWns = result.metrics.setupWns
      if (result.metrics.holdWns != null) metrics.holdWns = result.metrics.holdWns
      if (result.metrics.drcCount != null) metrics.drcCount = result.metrics.drcCount
      a.timeline.push({
        id: randomUUID(),
        timestamp: previous.finishedAt,
        stage: 'repair',
        level: result.ok ? 'success' : 'warn',
        title: `第 ${round} 轮修复${result.ok ? '完成' : '未通过'}`,
        detail: result.ok
          ? `已应用 ${previous.actionSummary}`
          : [
              result.failedStep ? `停在步骤 ${result.failedStep}` : '流程未通过签核检查',
              previous.actionSummary ? `参数：${previous.actionSummary}` : '',
            ]
              .filter(Boolean)
              .join(' · '),
        ...(Object.keys(metrics).length ? { metrics } : {}),
      })
      ctx.checkpoint('repair ' + round)
    }
    const r = job.outcomes[previous ? 'repair-' + previous.round : 'first_pass']
    const category = diagnose(ctx, r)
    if (category === 'flow_or_infra' || category === 'emir_configuration') {
      a.status = 'failed'
      a.stopReason = 'unrecoverable_failure'
      a.errorMessage =
        category === 'emir_configuration'
          ? '请在 EMIR 配置中将 emir.technology_file_path 设为实际工艺 .tech 文件的绝对路径，然后重新运行。'
          : 'ECC 流程异常，请检查工作区和运行日志。'
      return false
    }
    if (!category) return true
    if (a.repairRound >= a.budget.maxRepairRounds) {
      a.stopReason = 'max_repair_rounds'
      a.status = 'stopped_budget'
      a.rtlRecommendations = [structuralAdvice(category)]
      return false
    }
    if (
      enabled(ctx) &&
      session.profile?.credentialKind === 'session_memory' &&
      !ctx.ephemeralKey
    ) {
      pause(a, 'credentials_needed', '请提供临时模型凭据或继续离线修复。', [
        {
          id: 'provide_credentials',
          kind: 'provide_credentials',
          label: '提供临时凭据',
          description: '仅保存在内存中。',
        },
        {
          id: 'fallback_offline',
          kind: 'fallback_offline',
          label: '离线继续',
          description: '使用确定性修复。',
        },
      ])
      return false
    }
    const m = r.metrics
    const symptoms = diagnosePpaSymptoms({
      metrics: m,
      targets: { ...a.hardTargets, targetFrequencyMhz: a.targetFrequencyMhz },
      priors: ctx.job.priors,
    })
    const primarySymptom = symptoms.find((item) => item.kind !== 'density_risk')?.kind
    const settings = await recipeSettings(ctx.ecc, a.projectRoot, a.workspaceId, m)
    if (a.config.useMpc66) settings.fixedOutline = true
    const recipes = buildIcs55_9tClosureRecipes(settings, recipeMetrics(m))
    const timing = category === 'setup_timing' || category === 'hold_timing'
    const hold =
      category === 'hold_timing'
        ? recipes.find((x) => x.id === HOLD_RECIPE_ID)
        : undefined
    const fallback = recipes.find(
      (x) => x.id === (timing ? 'timing_9t' : 'congestion_9t'),
    )
    let sets = (hold ?? fallback)?.sets ?? []
    if (category === 'hold_timing' && !hold)
      sets = mergeSets(sets, [
        'cts.skew_bound=' + (a.repairRound % 2 === 1 ? '0.04' : '0.05'),
      ])
    if (category === 'setup_timing' && a.repairRound >= 1)
      sets = mergeSets(sets, ['synthesis.strategy=DELAY 6'])
    if (category === 'drc_or_congestion' && primarySymptom === 'area_over_target') {
      sets = ['synthesis.strategy=AREA 2']
    } else if (
      category === 'drc_or_congestion' &&
      primarySymptom === 'power_over_target'
    ) {
      sets = ['synthesis.strategy=' + (a.repairRound >= 1 ? 'AREA 6' : 'AREA 2')]
    }
    if (category === 'emir_ir_drop') sets = mergeSets(sets, ['synthesis.strategy=AREA 6'])
    let approvedFrequency = false
    const structural =
      category === 'rtl_hard_bottleneck' || category === 'rtl_syntax_or_port'
    if (structural) a.rtlRecommendations = [structuralAdvice(category)]
    if (category === 'rtl_syntax_or_port') {
      if (
        job.patchedRound !== a.repairRound &&
        !(await preflight(ctx, true, r.failedStep))
      )
        return false
      sets = []
    } else if (
      structural ||
      (category === 'setup_timing' && previous?.category === category)
    ) {
      const mhz = Math.max(
        1,
        Math.floor((m.frequencyMaxMhz ?? a.scout?.appliedFrequencyMhz ?? 100) * 0.9),
      )
      if (job.decision !== 'relax_frequency') {
        pause(a, 'frequency_compromise', '关键路径受限，是否降低频率？', [
          {
            id: 'relax_frequency',
            label: mhz + ' MHz',
            kind: 'relax_frequency',
            description: '降低频率后重新签核。',
            proposedFrequencyMhz: mhz,
          },
          expert,
        ])
        return false
      }
      a.targetFrequencyMhz = mhz
      sets = ['design.frequency_mhz=' + mhz]
      approvedFrequency = true
    } else {
      const qorContext = buildPlannerQorContext(r)
      const proposed = await plan(
        ctx,
        { category, metrics: m, ...(qorContext ? { qorContext } : {}) },
        1,
      )
      const safe = (set: string) =>
        (category !== 'hold_timing' && (m.holdWns ?? 0) >= 0) ||
        allowsHoldRepair(set, settings.holdMargin)
      if (proposed?.[0]?.sets.every(safe)) sets = proposed[0].sets
      else sets = sets.filter(safe)
      if (!sets.length) throw Error('no_supported_tuning_setting')
    }
    let fromStep = 'synthesis'
    if (sets.length && !approvedFrequency && ctx.ecc.tuningParameters) {
      const parameters = await ctx.ecc.tuningParameters(
        a.projectRoot,
        a.workspaceId,
        ctx.signal,
      )
      ctx.tuningScope = { source: a.workspaceId, parameters }
      sets = parameters.select(sets, fromStep, await targetStep(ctx, a.workspaceId))
      if (!sets.length) throw Error('no_supported_tuning_setting')
      fromStep = activePlanStep(parameters.restart(sets, fromStep))
    }
    delete job.decision
    const round = ++a.repairRound
    const createdAt = now()
    a.repairHistory.push({
      round,
      category,
      diagnosisSummary: category,
      actionSummary: sets.join(', ') || 'RTL Fastcheck',
      fromStep,
      appliedSets: sets,
      jobId: runIdFor(a.id, 'repair-' + round),
      status: 'running',
      beforeMetrics: m,
      createdAt,
      finishedAt: null,
    })
    a.timeline.push({
      id: randomUUID(),
      timestamp: createdAt,
      stage: 'repair',
      level: 'action',
      title: `启动第 ${round} 轮修复`,
      detail: sets.length ? `应用参数：${sets.join(', ')}` : '重新执行流程修复',
    })
    a.status = 'repairing'
    ctx.checkpoint('repair plan')
  }
}

async function pareto(ctx: ExecutionContext) {
  const { job, session } = ctx
  const a = job.autopilot!
  const base = session.workspaceId
  const solutions = [
    {
      workspaceId: base,
      sets: [] as string[],
      r: job.outcomes[a.repairRound ? 'repair-' + a.repairRound : 'first_pass'],
    },
  ]
  if (a.searchMode === 'deep_pareto') {
    const id = 'cand_auto_' + sha256(a.id).slice(0, 12)
    // A Pareto comparison changes logic synthesis while retaining the source floorplan.
    const sets = [
      a.goalMode === 'min_area' || a.goalMode === 'min_power'
        ? 'synthesis.strategy=AREA 6'
        : 'synthesis.strategy=DELAY 6',
    ]
    const r = await ctx.run({
      key: 'pareto',
      workspaceId: id,
      sourceWorkspaceId: base,
      sets,
      fromStep: 'synthesis',
      toStep: await targetStep(ctx, base),
    })
    if (r.ok) solutions.push({ workspaceId: id, sets, r })
  }
  const targets = mergeTuningTargets(a.hardTargets, {
    objective:
      a.goalMode === 'min_area'
        ? 'area'
        : a.goalMode === 'min_power'
          ? 'power'
          : a.goalMode === 'target_frequency'
            ? 'timing'
            : 'balanced',
  })
  a.paretoSolutions = selectParetoFrontier(
    solutions.map(({ workspaceId, sets, r }) => {
      const goal = evaluateTuningGoal(r.metrics, targets)
      return {
        workspaceId,
        sets,
        label: workspaceId,
        metrics: r.metrics,
        goalSatisfied: goal.satisfied,
        score: goal.totalScore,
      }
    }),
  )
  if (a.paretoSolutions.length > 1 && !job.decision) {
    pause(
      a,
      'pareto_choice',
      '选择签核方案',
      a.paretoSolutions.map((p) => ({
        id: p.workspaceId,
        kind: 'select_pareto',
        workspaceId: p.workspaceId,
        label: p.tradeoffLabel,
        description: p.label,
      })),
    )
    return false
  }
  a.workspaceId =
    a.paretoSolutions.find((p) => p.workspaceId === job.decision)?.workspaceId ??
    a.paretoSolutions[0]?.workspaceId ??
    base
  delete job.decision
  return true
}

async function assessBeforeScout(ctx: ExecutionContext) {
  const { job, assess, signal } = ctx
  if (!assess) return
  if (job.decision === 'continue_ppa') {
    delete job.decision
    return
  }
  const a = job.autopilot!
  const c = a.config
  const { estimate, error } = await assess(
    {
      workspacePath: a.projectRoot,
      targetProfile: c.useMpc66 ? 'mpc-frame' : 'free',
      topModule: c.topModule ?? undefined,
      clockPort: c.noClock ? undefined : (c.clockPort ?? undefined),
      noClock: c.noClock,
      targetFrequencyMhz: a.targetFrequencyMhz ?? c.frequencyMhz ?? undefined,
    },
    signal,
  ).catch(() => ({
    estimate: undefined,
    error: '快速 PPA 评估失败，已跳过（不影响后续流程）。',
  }))
  signal.throwIfAborted()
  const detail =
    error ??
    [
      '零线负载 · 非签核',
      '预期 ' + (estimate?.expected ?? '—') + ' MHz',
      (estimate?.levels ?? '—') + ' 级逻辑',
      estimate?.scope,
      ...(estimate?.hints ?? []),
    ]
      .filter(Boolean)
      .join(' · ')
  a.timeline.push({
    id: randomUUID(),
    timestamp: now(),
    stage: 'preflight',
    level: error || estimate?.hints.length ? 'warn' : 'info',
    title: '快速 PPA 估算',
    detail,
  })
}

function hydrateScoutFromOutcome(ctx: ExecutionContext, outcome: EccOutcome) {
  const a = ctx.job.autopilot!
  if (!a.scout || !a.inflationEstimate) {
    scout(ctx, outcome)
    return
  }
  if (a.scout.estimatedFmaxMhz == null && !a.config.noClock) {
    const estimates = estimateScoutFrequency({
      clockPeriodNs: outcome.clockPeriodNs ?? a.scout.clockPeriodNs ?? null,
      setupWnsNs: outcome.metrics.setupWns,
      measuredFrequencyMaxMhz: outcome.metrics.frequencyMaxMhz,
    })
    if (estimates.estimatedFmaxMhz)
      Object.assign(a.scout, estimates, { mode: 'full_sta' })
  }
}

function canStartRepair(first?: EccOutcome) {
  return (
    first?.completed.some(isFillerStep) &&
    !first.skippedSteps?.some(isFillerStep) &&
    !isPhysicalImplementationStep(first.failedStep)
  )
}

export async function autopilotExecutor(ctx: ExecutionContext) {
  const { job } = ctx
  const a = job.autopilot!
  if (job.decision === 'switch_expert') {
    a.status = 'cancelled'
    a.stopReason = 'rtl_policy_blocked'
    return
  }
  // Recheck restored sessions too, before emitting a repair event or running a plan.
  if (a.currentStage === 'repair' && !canStartRepair(job.outcomes.first_pass))
    throw Error('flow_range_invalid')
  stage(ctx, a.currentStage)
  if (a.currentStage === 'preflight') {
    if (!(await preflight(ctx))) return
    if (ctx.session.autopilot?.ppaPreflight === true) await assessBeforeScout(ctx)
    if (job.decision === 'continue_ppa') delete job.decision
    stage(ctx, 'scout')
  }
  if (a.currentStage === 'scout') {
    let sets: string[] = []
    if (!job.step && !job.outcomes.scout && !a.config.useMpc66) {
      const baseline = await ctx.ecc.baseline(a.projectRoot, a.workspaceId)
      const settings = await recipeSettings(
        ctx.ecc,
        a.projectRoot,
        a.workspaceId,
        baseline,
      )
      const balanced = buildIcs55_9tClosureRecipes(
        settings,
        recipeMetrics(baseline),
      ).find((recipe) => recipe.id === 'balanced_9t')
      sets = balanced?.sets.filter((set) => set.startsWith('floorplan.core_util=')) ?? []
    }
    const r = await ctx.run({
      key: 'scout',
      workspaceId: a.workspaceId,
      fromStep: 'synthesis',
      toStep: await targetStep(ctx, a.workspaceId, 'post_floorplan'),
      sets,
    })
    scout(ctx, r)
    const safe = a.scout!.recommendedSafeMhz
    const max = a.scout!.estimatedFmaxMhz
    if (
      r.ok &&
      a.goalMode === 'target_frequency' &&
      a.targetFrequencyMhz &&
      safe &&
      max &&
      a.targetFrequencyMhz > max * 1.25
    ) {
      if (!job.decision) {
        pause(a, 'frequency_compromise', '目标频率超出摸底结果', [
          {
            id: 'relax_frequency',
            kind: 'relax_frequency',
            label: safe + ' MHz',
            description: '采用安全频率。',
            proposedFrequencyMhz: safe,
          },
          {
            id: 'continue_anyway',
            kind: 'continue_anyway',
            label: '保持目标',
            description: '按原频率运行。',
          },
          expert,
        ])
        return
      }
      if (job.decision === 'relax_frequency')
        a.scout!.appliedFrequencyMhz = a.targetFrequencyMhz = safe
      delete job.decision
    }
    if (!r.ok) {
      // A synthesis retry belongs to intake, before the first physical pass.
      if (diagnose(ctx, r) !== 'rtl_syntax_or_port') {
        a.status = 'failed'
        a.stopReason = 'unrecoverable_failure'
        a.errorMessage = 'ECC 摸底失败，请检查工作区和运行日志。'
        return
      }
      if (!(await preflight(ctx, true, r.failedStep))) return
      delete job.decision
    }
    stage(ctx, 'first_pass')
  }
  if (a.currentStage === 'first_pass') {
    const startMode = a.startMode ?? 'fresh'
    if (startMode === 'fresh') {
      const sets: string[] = []
      const { qorProfile, powerBudgetW } = buildPpaObjectiveContract(a)
      const strategy = {
        area_optimized: 'AREA 2',
        low_power: 'AREA 2',
        timing_critical: 'DELAY 4',
        balanced: null,
      }[qorProfile]
      if (strategy)
        sets.push('qor.profile=' + qorProfile, 'synthesis.strategy=' + strategy)
      if (qorProfile === 'timing_critical') sets.push('cts.skew_bound=0.06')
      if (powerBudgetW != null) sets.push('qor.power_budget_w=' + powerBudgetW)
      if (!a.config.noClock && a.scout?.appliedFrequencyMhz)
        sets.push('design.frequency_mhz=' + a.scout.appliedFrequencyMhz)
      await ctx.run({
        key: 'first_pass',
        workspaceId: a.workspaceId,
        fromStep: 'synthesis',
        toStep: await targetStep(ctx, a.workspaceId),
        sets,
      })
      if (a.scout?.estimatedFmaxMhz == null && !a.config.noClock) {
        const first = job.outcomes.first_pass
        const estimates = estimateScoutFrequency({
          clockPeriodNs: first.clockPeriodNs ?? a.scout?.clockPeriodNs ?? null,
          setupWnsNs: first.metrics.setupWns,
          measuredFrequencyMaxMhz: first.metrics.frequencyMaxMhz,
        })
        if (a.scout && estimates.estimatedFmaxMhz)
          Object.assign(a.scout, estimates, { mode: 'full_sta' })
      }
    } else if (startMode === 'attach_active') {
      const toStep = await targetStep(ctx, a.workspaceId)
      let outcome: EccOutcome | undefined = job.outcomes.first_pass_resume
      if (!outcome && job.step?.key !== 'first_pass_resume') {
        outcome = job.outcomes.first_pass
        if (!outcome) {
          const liveRunId = (await ctx.ecc.activeRun?.(a.projectRoot, a.workspaceId))
            ?.runId
          const attachRunId = job.step?.runId ?? liveRunId ?? job.attachRunId
          if (!attachRunId) throw Error('No active run to attach')
          outcome = await ctx.run({
            key: 'first_pass',
            workspaceId: a.workspaceId,
            toStep,
            sets: [],
            attach: true,
            attachRunId,
          })
        }
        if (
          !outcome.ok &&
          (await ctx.ecc.workspaceOutcome?.(a.projectRoot, a.workspaceId, toStep))
            ?.state === 'partial'
        ) {
          a.timeline.push({
            id: randomUUID(),
            timestamp: now(),
            stage: 'first_pass',
            level: 'action',
            title: '已接管的阶段任务完成，继续执行剩余流程',
            detail: '将保留已完成步骤，通过 --resume 续跑剩余后端与签核步骤。',
          })
          delete job.outcomes.first_pass
          outcome = undefined
        }
      }
      outcome ??= await ctx.run({
        key: 'first_pass_resume',
        workspaceId: a.workspaceId,
        toStep,
        sets: [],
      })
      job.outcomes.first_pass = outcome
      hydrateScoutFromOutcome(ctx, outcome)
    } else if (job.outcomes.first_pass) {
      hydrateScoutFromOutcome(ctx, job.outcomes.first_pass)
    } else {
      const existing = await ctx.ecc.workspaceOutcome?.(
        a.projectRoot,
        a.workspaceId,
        await targetStep(ctx, a.workspaceId),
      )
      if (
        existing &&
        (existing.state === 'failed' || existing.state === 'completed') &&
        existing.outcome
      ) {
        job.outcomes.first_pass = existing.outcome
        a.timeline.push({
          id: randomUUID(),
          timestamp: now(),
          stage: 'first_pass',
          level: 'info',
          title: '检测到工作区已有流程结果，直接进入 AI 诊断与签核评估',
          detail:
            existing.state === 'completed'
              ? '沿用工作区已完成的流程进度。'
              : '将直接针对已记录的失败步骤进行诊断与修复。',
        })
        hydrateScoutFromOutcome(ctx, existing.outcome)
      } else {
        const outcome = await ctx.run({
          key: 'first_pass',
          workspaceId: a.workspaceId,
          toStep: await targetStep(ctx, a.workspaceId),
          sets: [],
        })
        hydrateScoutFromOutcome(ctx, outcome)
      }
    }
    const first = job.outcomes.first_pass
    if (!canStartRepair(first)) {
      a.status = 'failed'
      a.stopReason = 'unrecoverable_failure'
      a.errorMessage = '未完成 filler，无法启动智能签核修复。请检查工作区流程与运行日志。'
      a.delivery = delivery(a, { ...first, ok: false })
      return
    }
    stage(ctx, 'repair')
  }
  if (a.currentStage === 'repair') {
    if (!(await repair(ctx)) || !(await pareto(ctx))) return
    stage(ctx, 'harden')
  }
  if (a.currentStage === 'harden') {
    const attached = job.outcomes.first_pass
    const alreadyHardened =
      a.startMode === 'attach_active' &&
      a.repairRound === 0 &&
      !job.outcomes.pareto &&
      !!attached?.ok &&
      attached.completed.includes('harden')
    if (alreadyHardened) job.outcomes.harden = attached
    else
      await ctx.run({
        key: 'harden',
        workspaceId: a.workspaceId,
        fromStep: 'harden',
        toStep: 'harden',
        sets: [],
      })
    stage(ctx, 'delivery')
  }
  a.delivery = delivery(a, job.outcomes.harden)
  a.status = a.delivery.readyForTapeout ? 'succeeded' : 'failed'
  a.stopReason = a.delivery.readyForTapeout ? 'signoff_passed' : 'unrecoverable_failure'
}
