import { redactCopilotText } from '@ecos/ai-core'
import { providerUrl } from '../copilot/copilotProviderStream'
import {
  extractProviderText,
  parseStructuredJsonWithRepair,
} from '../copilot/providerProbe'
import { providerRequest } from '../copilot/providerTransport'
import type { EccOutcome } from './eccExecutionAdapter'
import { StructuredCliAdapter } from './structuredCliAdapter'
import type { ExecutionContext } from './orchestration'
import { validateProposals } from './runnerValidation'

export function enabled(ctx: ExecutionContext) {
  const p = ctx.session.profile
  return (
    !!p &&
    !ctx.job.offline &&
    p.sourceKind !== 'offline' &&
    !!(p.model || p.sourceKind === 'local-cli')
  )
}

export function buildPlannerQorContext(outcome?: EccOutcome) {
  if (!outcome) return undefined
  const anatomy = outcome.criticalPathAnatomy
    ? {
        analysisType: outcome.criticalPathAnatomy.analysis_type,
        worstCorner: outcome.criticalPathAnatomy.worst_corner,
        slackNs: outcome.criticalPathAnatomy.slack_ns,
        logicLevels: outcome.criticalPathAnatomy.logic_levels,
        bufferCount: outcome.criticalPathAnatomy.buffer_count,
        cellDelayPct: outcome.criticalPathAnatomy.cell_delay_pct,
        netDelayPct: outcome.criticalPathAnatomy.net_delay_pct,
        isIoPath: outcome.criticalPathAnatomy.is_io_path,
        bottleneckClass: outcome.criticalPathAnatomy.bottleneck_class,
      }
    : undefined
  const earlyWarning = outcome.preRouteEarlyWarning?.triggered
    ? {
        severity: outcome.preRouteEarlyWarning.severity,
        reasons: outcome.preRouteEarlyWarning.reasons.slice(0, 6),
        recommendedAction: outcome.preRouteEarlyWarning.recommended_action,
        rerunFromStep: outcome.preRouteEarlyWarning.rerun_from_step,
      }
    : undefined
  const prescriptions = outcome.prescriptions?.length
    ? outcome.prescriptions.slice(0, 3).map((item) => ({
        priorityRank: item.priority_rank,
        priorityTier: item.priority_tier,
        rootCauseCode: item.root_cause_code,
        title: item.title,
        rerunFromStep: item.rerun_from_step,
        recommendedRecipe: item.recommended_recipe,
        paramPatch: item.param_patch,
        expectedImpact: item.expected_impact,
        guardrails: item.guardrails.slice(0, 4),
        confidence: item.confidence,
      }))
    : undefined
  const context = {
    ...(outcome.feasibilityVerdict !== undefined
      ? { feasibilityVerdict: outcome.feasibilityVerdict }
      : {}),
    ...(outcome.failureDomain !== undefined
      ? { failureDomain: outcome.failureDomain }
      : {}),
    ...(outcome.closureGap ? { closureGap: outcome.closureGap } : {}),
    ...(outcome.qualityPotentialScore != null
      ? { qualityPotentialScore: outcome.qualityPotentialScore }
      : {}),
    ...(anatomy ? { criticalPathAnatomy: anatomy } : {}),
    ...(earlyWarning ? { preRouteEarlyWarning: earlyWarning } : {}),
    ...(prescriptions ? { prescriptions } : {}),
  }
  return Object.keys(context).length > 0 ? context : undefined
}

const ALLOWED_PLANNER_SET_RE =
  /^(?:floorplan\.(?:core_util|aspect_ratio)|(?:placement:)?place\.(?:target_density|stop_overflow|cell_padding_sites|routability_opt_flag|timing_objective_lane)|(?:cts:)?cts\.(?:max_fanout|skew_bound)|synthesis\.strategy|(?:timing_optimization:)?(?:timing_opt|sizer)\.(?:hold_margin|vt_suffixes)|route\.(?:RT\.-)?enable_timing|qor\.profile)=/

// Send only numeric/structured QoR evidence and a bounded catalog of permitted knobs.
// The model cannot specify paths, tool calls, workspace identities or executable commands.
export async function plan(ctx: ExecutionContext, evidence: unknown, max: number) {
  const { profile: p } = ctx.session
  if (!p || !enabled(ctx)) return
  const key = ctx.ephemeralKey
  const secrets = key ? [key] : []
  const validate = (v: unknown) => {
    validateProposals(v, max)
    if (v.some((item) => item.parentWorkspaceId != null || item.fromStep != null))
      throw Error('Untrusted model scope')
    for (const proposal of v)
      if (proposal.sets.some((set) => !ALLOWED_PLANNER_SET_RE.test(set)))
        throw Error('Unexpected planner knob')
    return v
  }
  const prompt = redactCopilotText(
    'Return only a JSON array of 1 to ' +
      max +
      ' PPA proposals [{"label":"...","rationale":"...","sets":["floorplan.core_util=0.55","placement:place.target_density=0.65","timing_opt.hold_margin=0.05","placement:place.routability_opt_flag=1","cts.max_fanout=16"]}]. When qorContext provides feasibilityVerdict, closureGap, criticalPathAnatomy, preRouteEarlyWarning, or prescriptions, prioritize proposals aligned with their rootCauseCode, paramPatch, and guardrails within the permitted knob set. Permitted calibrated ICS55 9T knobs: floorplan.core_util (0.1-0.65; 0.55 balanced sweet spot, 0.42 congestion relief, <=0.25 tiny MPC66), floorplan.aspect_ratio, placement:place.target_density (0.25-0.75; typically core_util+0.10), placement:place.stop_overflow (0.08-0.12), placement:place.cell_padding_sites (0-4; 1 default), placement:place.routability_opt_flag (1/0 integer), placement:place.timing_objective_lane (timing_only/timing_slew_cap), cts.max_fanout (16 default), cts.skew_bound (0.06 timing, 0.04-0.05 hold repair), synthesis.strategy (DELAY 4/6, AREA 2/6; avoid BALANCE 2), timing_opt.hold_margin (0.05 setup/area optimal, 0.14-0.16 hold repair), timing_opt.vt_suffixes (["_9TLVT","_9TSVT"] only on setup fail, ["_9THVT","_9TSVT"] for low power), route.RT.-enable_timing (1/0), qor.profile (balanced/timing_critical/low_power/area_optimized). ' +
      JSON.stringify(evidence),
    secrets,
  )
  const egressPolicy = p.egressPolicy ?? 'local_only'
  try {
    if (p.sourceKind === 'local-cli')
      return await new StructuredCliAdapter().run({
        tool: p.localCliTool,
        egressPolicy,
        prompt,
        signal: ctx.signal,
        validate,
        secrets,
      })
    if (!key && p.credentialKind !== 'none') return
    const anthropic = p.byokProvider === 'anthropic'
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (anthropic) headers['anthropic-version'] = '2023-06-01'
    if (key)
      headers[anthropic ? 'x-api-key' : 'Authorization'] = anthropic
        ? key
        : 'Bearer ' + key
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(60000)])
    const res = await providerRequest(
      providerUrl(p.baseUrl, p.byokProvider),
      { ...p, egressPolicy },
      {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify({
          model: p.model,
          temperature: 0,
          max_tokens: 4096,
          messages: [{ role: 'user', content: prompt }],
        }),
      },
      undefined,
      !!key,
    )
    if (!res.body) return
    const reader = res.body.getReader()
    try {
      if (!res.ok) return
      let size = 0
      const chunks: Uint8Array[] = []
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if ((size += value.length) > 256 * 1024) return
        chunks.push(value)
      }
      const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const raw = extractProviderText(data, p.byokProvider)
      if (!raw || data?.error) return
      const parsed = parseStructuredJsonWithRepair(raw, (v): v is unknown[] =>
        Array.isArray(v),
      )
      if (!parsed) return
      const text = JSON.stringify(parsed)
      if (text === redactCopilotText(text, secrets)) return validate(parsed)
    } finally {
      void reader.cancel().catch(() => undefined)
    }
  } catch {
    ctx.signal.throwIfAborted()
  }
}
