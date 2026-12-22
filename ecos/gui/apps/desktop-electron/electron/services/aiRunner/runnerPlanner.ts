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
      if (
        proposal.sets.some(
          (set) =>
            !/^(floorplan\.core_util|placement:place\.target_density|cts\.max_fanout)=/.test(
              set,
            ),
        )
      )
        throw Error('Unexpected planner knob')
    return v
  }
  const prompt = redactCopilotText(
    'Return only a JSON array of 1 to ' +
      max +
      ' PPA proposals [{"label":"...","rationale":"...","sets":["floorplan.core_util=0.5","placement:place.target_density=0.6","cts.max_fanout=8"]}]. Use only these numeric knobs. ' +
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
