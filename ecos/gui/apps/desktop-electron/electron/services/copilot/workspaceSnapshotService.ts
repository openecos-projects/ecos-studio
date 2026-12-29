import { redactCopilotText } from '@ecos/ai-core/playbook'
import { constants, open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { CopilotWindowContext } from '@ecos-studio/shared'
import { redactSecrets } from './copilotRedaction'
import { object } from './copilotRuntime'

async function read(root: string | null, file: string, tail = false) {
  if (!root) return ''
  try {
    const path = join(root, file)
    if ((await realpath(path)) !== path) return ''
    const handle = await open(
      path,
      constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_RDONLY,
    )
    try {
      const info = await handle.stat()
      if (!info.isFile() || (!tail && info.size > 4 * 1024 * 1024)) return ''
      const bytes = Buffer.alloc(tail ? Math.min(info.size, 4096) : info.size)
      const { bytesRead } = await handle.read(
        bytes,
        0,
        bytes.length,
        info.size - bytes.length,
      )
      return bytes.toString('utf8', 0, bytesRead)
    } finally {
      await handle.close()
    }
  } catch {
    return ''
  }
}
async function json(root: string | null, file: string) {
  try {
    return object(JSON.parse(await read(root, file)))
  } catch {
    return {}
  }
}
function scalarMap(input: unknown, clean: (text: string) => string, limit = 8) {
  const rows = Array.isArray(input)
    ? input.map((item) => [object(item).id, object(item).value])
    : Object.entries(object(input))
  return Object.fromEntries(
    rows
      .filter(
        ([k, v]) =>
          typeof k === 'string' &&
          !/key|token|password|secret|auth|path|root|file/i.test(k) &&
          ['string', 'number', 'boolean'].includes(typeof v),
      )
      .slice(0, limit)
      .map(([k, v]) => [
        clean(String(k)).slice(0, 48),
        typeof v === 'string' ? clean(v).slice(0, 60) : v,
      ]),
  )
}
export async function readWorkspaceSituation(
  context: CopilotWindowContext,
  key: string | null = null,
) {
  const { workspacePath: root, projectRoot, workspaceId } = context
  const [project, snapshot, flow, manifest] = await Promise.all([
    json(projectRoot, 'project.json'),
    json(root, 'home/engineering-snapshot.json'),
    json(root, 'home/flow.json'),
    json(root, 'home/workspace.json'),
  ])
  const clean = (text: string) =>
    redactCopilotText(redactSecrets(text, key), key ? [key] : [])
  const short = (value: unknown) =>
    typeof value === 'string' ? clean(value).slice(0, 64) : ''
  const base = object(project.base_design)
  const spec = object(snapshot.workspaceSpec)
  const pdk = object(spec.pdk)
  const pdkId = short(
    pdk.familyId || object(base.pdk_requirement).familyId || base.pdk || manifest.pdk,
  )
  const pdkVersion = short(pdk.version || object(base.pdk_requirement).version)
  const workspaces = Array.isArray(project.workspaces)
    ? project.workspaces.map(object)
    : []
  const current = workspaces.find((row) => row.workspace_id === workspaceId) ?? manifest
  const siblings = workspaces
    .filter((row) => row.workspace_id !== workspaceId)
    .slice(-64)
    .reverse()
  const success = siblings.filter((row) =>
    /^(succeeded|completed|success|warning)$/i.test(String(row.status)),
  )
  const best =
    success.find(
      (row) => row.workspace_id === object(project.best_workspace).workspace_id,
    ) ??
    success.sort(
      (a, b) =>
        Number(object(b.metrics_summary).wns ?? -Infinity) -
        Number(object(a.metrics_summary).wns ?? -Infinity),
    )[0]
  const memory = (row: Record<string, unknown>) => ({
    id: short(row.workspace_id),
    step: short(row.failed_step) || undefined,
    params: scalarMap(row.parameter_patch, clean, 3),
  })
  const steps = flow.steps ?? object(snapshot.flow).steps
  const recent = (Array.isArray(steps) ? steps.map(object) : []).filter(
    (s) => !/^(pending|unstart(ed)?|not[-_ ]started|idle)$/i.test(String(s.state)),
  )
  const failed = recent.findLast((step) =>
    /^(failed|error|blocked|incomplete)$/i.test(String(step.state)),
  )
  const step = short(failed?.name || current.failed_step)
  const run = workspaceId ? object(object(project.runtime_processes)[workspaceId]) : {}
  const log =
    typeof run.log_path === 'string' && /^log\/[a-zA-Z0-9_-]+\.log$/.test(run.log_path)
      ? run.log_path
      : null
  const excerpt = step
    ? (log ? await read(root, log, true) : '') ||
      (await read(root, 'home/run.log', true)) ||
      (/^[\w-]+$/.test(step) ? await read(root, 'log/' + step + '.log', true) : '')
    : ''
  // Committed ECC snapshots repeat metrics across steps. Prefer final signoff data.
  const metrics = Array.isArray(snapshot.metrics)
    ? Object.fromEntries(
        snapshot.metrics
          .map(object)
          .filter((m) => typeof m.id === 'string')
          .map((m) => [m.id, m.value]),
      )
    : object(snapshot.metrics)
  const priority = Object.entries(metrics).filter(([name]) =>
    /wns|tns|drc_count|core_utilization/i.test(name),
  )
  const qor = Object.keys(metrics).length
    ? { ...Object.fromEntries(priority), ...metrics }
    : (current.metrics_summary ?? flow.metrics)
  const sections: [string, unknown, number][] = [
    [
      'manifest',
      {
        workspaceId,
        design: short(base.top_module || project.design_name),
        pdkId,
        revision: snapshot.workspaceRevision,
        status: short(current.status),
      },
      240,
    ],
    ['recentSteps', recent.slice(-8).map((s) => [short(s.name), short(s.state)]), 295],
    ['qor', scalarMap(qor, clean, 12), 315],
    ['failedStep', step, 75],
    [
      'overrides',
      {
        ...scalarMap(current.parameter_patch, clean),
        ...scalarMap(spec.parameters ?? snapshot.parameters, clean),
      },
      310,
    ],
    [
      'bestWorking',
      best ? { ...memory(best), qor: scalarMap(best.metrics_summary, clean, 3) } : null,
      265,
    ],
    [
      'failedAttempts',
      siblings
        .filter((row) => /^(failed|error)$/i.test(String(row.status)))
        .slice(0, 3)
        .map(memory),
      365,
    ],
    [
      'logExcerpt',
      excerpt ||
        object(failed?.failure).summary ||
        object(failed?.failure).message ||
        failed?.message ||
        '',
      465,
    ],
  ]
  const lines = sections.map(([name, value, budget]) => {
    const safe = clean(JSON.stringify(value))
      .replace(
        /\b(?:[\w-]*(?:api[_-]?key|password|secret|token|authorization))["']?\s*[:=]\s*["']?[^"\s,}]+/gi,
        '[REDACTED]',
      )
      .replaceAll('<', '\\u003c')
    return (
      name + '=' + (name === 'logExcerpt' ? safe.slice(-budget) : safe.slice(0, budget))
    )
  })
  const content = lines.join('\n').slice(0, 2550)
  return {
    snapshot: content,
    pdkId,
    pdkVersion,
    text: '<workspace_snapshot>\n' + content + '\n</workspace_snapshot>',
  }
}
export async function buildWorkspaceSnapshot(
  context: CopilotWindowContext,
  key?: string | null,
) {
  return (await readWorkspaceSituation(context, key)).text
}
