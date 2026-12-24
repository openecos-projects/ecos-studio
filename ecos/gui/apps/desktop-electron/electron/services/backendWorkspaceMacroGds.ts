import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ReadSection,
  WorkspaceChecklistSummary,
  WorkspaceFlowSummary,
} from '@ecos-studio/shared'
import { fields, finite, label, strings } from './engineering-analysis/values'
import { stepDirectoryLookup } from './engineering-analysis/stepDirectoryLookup'
import { withSourceDirectory } from './studioSourcesJail'

// Older streamouts recorded only the missing count. LEF filenames are
// inspection hints, never proof of which master was omitted.
function describeMasters(list: unknown, parameters: unknown) {
  if (Array.isArray(list)) {
    const names = list.slice(0, 64).flatMap((item) => {
      const row = fields(item)
      const name =
        label(item) ?? label(row.master) ?? label(row.name) ?? label(row.master_name)
      const count =
        finite(row.instance_count) ??
        finite(row.instances) ??
        (Array.isArray(row.instances) ? row.instances.length : null)
      if (!name) return []
      return [name.slice(0, 256) + (count == null ? '' : ' × ' + count)]
    })
    if (names.length) return names.join(', ')
  }
  const lefs = strings(fields(fields(parameters).pdk_overrides).lefs)
    .filter((path) => /[/\\]macros?[/\\]/i.test(path))
    .slice(0, 16)
    .map((path) => path.split(/[/\\]/).at(-1))
  return lefs.length ? 'Check macro LEF: ' + lefs.join(', ') : ''
}

export async function enrichMacroGds(
  root: string,
  flow: ReadSection<WorkspaceFlowSummary>,
  checklist: ReadSection<WorkspaceChecklistSummary>,
  parameters: unknown,
) {
  if (checklist.status !== 'ready' && checklist.status !== 'partial') return
  if (flow.status !== 'ready' && flow.status !== 'partial') return
  if (
    !flow.data.steps.some(
      (s) =>
        s.name.toLowerCase() === 'filler' && ['succeeded', 'warning'].includes(s.state),
    )
  )
    return
  const findings = checklist.data.findings
  const step = (await stepDirectoryLookup(root)).step('filler')
  if (!step.id) return
  const files = await withSourceDirectory(join(root, step.id, 'output'), (dir) =>
    readdir(dir, { withFileTypes: true }),
  ).catch(() => [])
  const reports = files.filter((f) => f.isFile() && f.name.endsWith('.merge.json'))
  if (reports.length !== 1) return
  const merge = await step.json('output/' + reports[0].name)
  const masters = [merge.unmerged_abstract_masters, merge.missing_macro_gds].find(
    (value) => Array.isArray(value) && value.length > 0,
  )
  const missing = finite(merge.missing_count) ?? finite(merge.missing)
  if (merge.status !== 'partial' && (missing ?? 0) <= 0 && !masters) return
  const summary = [
    describeMasters(masters, parameters),
    missing == null ? '' : 'Missing masters: ' + missing,
    label(merge.advisory),
  ]
    .filter(Boolean)
    .join(' · ')
    .slice(0, 4096)
  const previous = findings.find(
    (f) => f.id === 'quality.gds.macro_complete' && f.step.toLowerCase() === 'filler',
  )
  const issue = {
    id: 'quality.gds.macro_complete',
    step: 'filler',
    category: 'quality_gate',
    title: 'Missing macro GDS',
    state: 'failed',
    blocked: true,
    summary: [summary, previous?.summary].filter(Boolean).join(' · '),
  }
  if (previous) Object.assign(previous, issue)
  else findings.push(issue)
}
