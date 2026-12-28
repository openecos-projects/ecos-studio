import { buildIcs55_9tClosureRecipes, isUnsupportedTuningKey } from '@ecos/ai-core'
import {
  ECC_FLOW_STEPS,
  persistedStepName,
  type ProjectManifest,
  type WorkspaceMetricsSummary,
} from '@ecos-studio/shared'
import { isIcs55Family, isIcs55V2Release } from '../ics55Pdk'
import { isObjectiveSetting } from '../eccCli/tuningCatalog'
import type { EccExecutionAdapter, EccStep } from './eccExecutionAdapter'
import type { ExecutionContext } from './orchestration'

export interface FloorplanSettings {
  plannedCoreUtil?: number
  holdMargin?: number | null
  fixedOutline: boolean
  ics55: boolean
}

// This optional preset is supplied only by kits that support Hold repair.
export const HOLD_RECIPE_ID: string = 'hold_closure_9t'

const HOLD_SETTING =
  /^(?:(?:cts|routing|timing_optimization):)?(?:timing_opt|sizer(?:\.hold_stage)?)\.hold_margin=/

export function allowsHoldRepair(set: string, current?: number | null) {
  if (!HOLD_SETTING.test(set)) return true
  const value = set.slice(set.indexOf('=') + 1).trim()
  if (!value || current === null) return false
  const target = Number(value)
  return Number.isFinite(target) && target >= (current ?? 0)
}

function param(input: unknown, path: string): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  const record = input as Record<string, unknown>
  if (Object.hasOwn(record, path)) return record[path]
  const dot = path.indexOf('.')
  if (dot > 0) return param(record[path.slice(0, dot)], path.slice(dot + 1))
}

/** Persisted ECC configuration only. Core area readings vary as cells are added. */
export function floorplanSettings(
  project: Pick<ProjectManifest, 'base_design' | 'mpc'> | undefined,
  ...sources: unknown[]
): FloorplanSettings {
  const base = project?.base_design
  const version = base?.pdk_requirement?.version
  const family = base?.pdk_requirement?.familyId ?? base?.pdk
  const records = [...sources, base?.parameters]
  let plannedCoreUtil: number | undefined
  let holdMargin: number | null | undefined
  let fixedOutline = !!(project?.mpc || base?.origin_def?.trim())
  for (const record of records) {
    if (holdMargin === undefined) {
      const margin =
        param(record, 'routing:timing_opt.hold_margin') ??
        param(record, 'step_params.routing.timing_opt.hold_margin') ??
        param(record, 'cts:timing_opt.hold_margin') ??
        param(record, 'step_params.cts.timing_opt.hold_margin') ??
        param(record, 'timing_optimization:timing_opt.hold_margin') ??
        param(record, 'step_params.timing_optimization.timing_opt.hold_margin') ??
        param(record, 'timing_opt.hold_margin') ??
        param(record, 'placeopt.hold_stage.hold_margin') ??
        param(record, 'config_overrides.placeopt.hold_stage.hold_margin') ??
        param(record, 'sizer.hold_stage.hold_margin') ??
        param(record, 'config_overrides.sizer.hold_stage.hold_margin')
      if (margin != null) {
        const number =
          typeof margin === 'string' && margin.trim() ? Number(margin) : margin
        holdMargin =
          typeof number === 'number' && Number.isFinite(number) && number >= 0
            ? number
            : null
      }
    }
    const modes = [
      param(record, 'floorplan.die_builder.mode'),
      param(record, 'config_overrides.floorplan.die_builder.mode'),
    ]
    const size = param(record, 'die.size') ?? param(record, 'Die.Size')
    if (
      modes.some((mode) => mode != null && mode !== 'die_util') ||
      (size != null && (!Array.isArray(size) || size.length > 0)) ||
      param(record, 'origin_def') ||
      param(record, 'mpc.template') ||
      param(record, 'mpc.core_template')
    )
      fixedOutline = true
    if (plannedCoreUtil != null) continue
    const raw =
      param(record, 'floorplan.core_util') ??
      param(record, 'floorplan.die_builder.die_util.utilization') ??
      param(record, 'config_overrides.floorplan.die_builder.die_util.utilization') ??
      param(record, 'core_utilization') ??
      param(record, 'core.utilization') ??
      param(record, 'core.utilitization')
    if (raw == null) continue
    const value = typeof raw === 'string' ? Number(raw) : raw
    if (typeof value === 'number' && value > 0 && value <= 1) plannedCoreUtil = value
    else fixedOutline = true // Never replace a malformed explicit value with a default.
  }
  return {
    plannedCoreUtil,
    ...(holdMargin === undefined ? {} : { holdMargin }),
    fixedOutline,
    ics55: isIcs55Family(family) && (!version || isIcs55V2Release(version)),
  }
}

export function recipeMetrics(metrics?: WorkspaceMetricsSummary | null) {
  return {
    ...metrics,
    setupWnsNs: metrics?.setupWns,
    holdWnsNs: metrics?.holdWns,
    dieAreaUm2: metrics?.dieArea && metrics.dieArea > 0 ? metrics.dieArea : null,
  }
}

const flow = ECC_FLOW_STEPS.map(persistedStepName)
export function canChangeFloorplan(fromStep: string) {
  const index = flow.indexOf(persistedStepName(fromStep))
  return index >= 0 && index <= flow.indexOf('pre_floorplan')
}

/** Sessions can survive an upgrade. Revalidate before any new workspace or batch edit. */
export async function checkPendingSettings(
  ctx: ExecutionContext,
  step: Omit<EccStep, 'runId'>,
) {
  const keys = step.sets.map((set) => set.split('=')[0])
  const repair = !!ctx.job.autopilot && step.key.startsWith('repair-')
  const changesDesign = keys.filter(
    (key) => !ctx.job.autopilot || !isObjectiveSetting(step, key),
  )
  if (!ctx.ecc.tuningParameters && changesDesign.some(isUnsupportedTuningKey))
    throw Error('unsupported_tuning_setting')
  if ((ctx.job.tuning || repair) && changesDesign.length && ctx.ecc.tuningParameters) {
    if (!step.fromStep) throw Error('no_supported_tuning_setting')
    const source = step.sourceWorkspaceId ?? step.workspaceId
    if (ctx.tuningScope?.source !== source) {
      ctx.tuningScope = {
        source,
        parameters: await ctx.ecc.tuningParameters(step.projectRoot, source, ctx.signal),
      }
    }
    const selected = ctx.tuningScope.parameters.select(
      step.sets,
      step.fromStep,
      ctx.job.tuning?.rounds
        .at(-1)
        ?.proposedCandidates.find(
          (candidate) => candidate.workspaceId === step.workspaceId,
        )?.toStep ?? step.toStep,
    )
    if (!selected.length || selected.length !== step.sets.length)
      throw Error('no_supported_tuning_setting')
  }
  const changes = keys.filter((key) => key.split(':').at(-1)?.startsWith('floorplan.'))
  const { tuning, autopilot, outcomes } = ctx.job
  const metrics = tuning
    ? (tuning.bestMetrics ?? tuning.baselineMetrics)
    : (autopilot?.repairHistory.at(-1)?.beforeMetrics ?? outcomes.scout?.metrics)
  const approved = tuning?.rounds.at(-1)?.plannerUsed === 'user_approved'
  const checkHold =
    !approved &&
    ((metrics?.holdWns ?? 0) < 0 ||
      (repair && autopilot?.repairHistory.at(-1)?.category === 'hold_timing')) &&
    step.sets.some((set) => HOLD_SETTING.test(set))
  if (!changes.length && !checkHold) return
  const settings = await recipeSettings(
    ctx.ecc,
    step.projectRoot,
    step.sourceWorkspaceId ?? step.workspaceId,
    metrics,
    tuning?.bestEffectiveParams?.['floorplan.core_util'],
  )
  if (checkHold && step.sets.some((set) => !allowsHoldRepair(set, settings.holdMargin)))
    throw Error('no_supported_tuning_setting')
  if (!changes.length) return
  if (
    settings.fixedOutline ||
    autopilot?.config.useMpc66 ||
    !canChangeFloorplan(step.fromStep ?? '')
  )
    throw Error('unsafe_floorplan_setting')
  if (approved) return
  const allowed = buildIcs55_9tClosureRecipes(settings, recipeMetrics(metrics))
  const change = step.sets[keys.indexOf(changes[0])]
  if (
    changes.length !== 1 ||
    changes[0] !== 'floorplan.core_util' ||
    !allowed.some((recipe) => recipe.sets.includes(change))
  )
    throw Error('unsafe_floorplan_setting')
}

/** Old adapters expose only the configured ratio. Never infer it from measured utilization. */
export async function recipeSettings(
  ecc: EccExecutionAdapter,
  root: string,
  workspaceId: string,
  metrics?: WorkspaceMetricsSummary | null,
  inherited?: unknown,
) {
  const configured = await ecc.configuredFloorplan?.(root, workspaceId)
  const current = configured
    ? configured.plannedCoreUtil
    : await ecc.configuredCoreUtil?.(root, workspaceId)
  return {
    holdMargin: configured?.holdMargin,
    coreUtil:
      current ??
      metrics?.plannedCoreUtil ??
      (typeof inherited === 'number' ? inherited : undefined),
    fixedOutline: !!(
      metrics?.fixedOutline ||
      configured?.fixedOutline ||
      configured?.ics55 === false
    ),
  }
}
