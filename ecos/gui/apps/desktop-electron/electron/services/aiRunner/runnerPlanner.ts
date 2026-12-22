import { redactCopilotText } from '@ecos/ai-core'
import { providerUrl } from '../copilot/copilotProviderStream'
import {
  extractProviderText,
  parseStructuredJsonWithRepair,
} from '../copilot/providerProbe'
import { providerRequest } from '../copilot/providerTransport'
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

const ALLOWED_PLANNER_SET_RE =
  /^(?:floorplan\.(?:core_util|aspect_ratio)|(?:placement:)?place\.(?:target_density|stop_overflow|cell_padding_sites|routability_opt_flag|timing_objective_lane)|(?:cts:)?cts\.(?:max_fanout|skew_bound)|synthesis\.strategy|(?:timing_optimization:)?(?:timing_opt|sizer)\.(?:hold_margin|vt_suffixes)|route\.enable_timing|qor\.profile)=/

// Send only numeric evidence and a bounded catalog of permitted knobs. The model
// cannot specify paths, tool calls, workspace identities or executable commands.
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
      ' PPA proposals [{"label":"...","rationale":"...","sets":["floorplan.core_util=0.45","placement:place.target_density=0.55","placement:place.cell_padding_sites=1","placement:place.routability_opt_flag=true","cts.max_fanout=8"]}]. Permitted calibrated ICS55 9T knobs: floorplan.core_util (0.1-0.65), floorplan.aspect_ratio, placement:place.target_density (0.25-0.68), placement:place.stop_overflow, placement:place.cell_padding_sites (0-4), placement:place.routability_opt_flag (true/false), placement:place.timing_objective_lane (timing/timing_slew_cap/balanced/wirelength), cts.max_fanout, cts.skew_bound, synthesis.strategy (DELAY 4/6, AREA 2/6, BALANCE 2), timing_opt.hold_margin, timing_opt.vt_suffixes (["_9TLVT","_9TSVT"] or ["_9THVT","_9TSVT"]), route.enable_timing (true/false), qor.profile (balanced/timing_critical/low_power/area_optimized). ' +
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
