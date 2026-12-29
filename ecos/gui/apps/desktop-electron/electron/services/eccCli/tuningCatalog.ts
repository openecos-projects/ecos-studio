import { createTuningParameterFilter } from '@ecos/ai-core'
import { isProtectedWorkspaceParameter } from '@ecos/ai-core/tuning'
import type { EccCliProcess } from './cliProcess'

type Row = Readonly<Record<string, unknown>>

/** The workspace command omits unset step-scoped options. Query the project
 * catalog, then check the actual workspace's flow and layout independently. */
export async function readTuningCatalog(
  cli: Pick<EccCliProcess, 'run'>,
  root: string,
  signal?: AbortSignal,
): Promise<Row[]> {
  const { stdout } = await cli.run(
    ['param', 'list', '--all', '--project', root, '--json'],
    { cwd: root, timeoutMs: 30000, signal },
  )
  try {
    const rows: unknown = JSON.parse(stdout)
    if (
      Array.isArray(rows) &&
      rows.length &&
      rows.every((row) => typeof row?.param === 'string' && row.param.trim())
    )
      return rows
  } catch {
    // Do not treat malformed or unavailable metadata as a legacy catalog.
  }
  throw Error('missing_tuning_catalog')
}

const frequency = 'design.frequency_mhz'
const parallelism = 'sta.max_parallel_corners'
const targets = new Set([frequency, 'qor.profile', 'qor.power_budget_w'])

/** Scope and values come from the caller, never trust support flags on an action. */
export function validAssignment(key: string, value: unknown) {
  const name = key.split(':').at(-1)!
  return (
    value !== undefined &&
    /^(?:[\w@.-]+:)?[\w@.-]+$/.test(key) &&
    !key.includes('..') &&
    !isProtectedWorkspaceParameter(
      name,
      typeof value === 'string' ? value : JSON.stringify(value),
    )
  )
}

export function isObjectiveSetting(
  step: { key: string; sourceWorkspaceId?: string; sets: string[] },
  key: string,
) {
  if (step.sourceWorkspaceId) return false
  if (step.key === 'first_pass') return targets.has(key)
  return step.key.startsWith('repair-') && step.sets.length === 1 && key === frequency
}

/** Independent, confirmed configuration may be outside the search space,
 * but still requires a writable setting understood by this tool. */
export function supportsManualSetting(catalog: readonly Row[], key: string) {
  const [row, conflict] = catalog.filter((entry) => entry.param === key)
  if (!row || conflict || row.output_only === true || row.outputOnly === true)
    return false
  const support = row.support as Row | null | undefined
  return (
    support === undefined ||
    (support?.schemaVersion === 1 &&
      support.catalogued === true &&
      (support.native === 'supported' || support.native === 'unknown') &&
      (support.consumption === 'observed' || support.consumption === 'unknown'))
  )
}

/** A single, user-confirmed host memory or clock change is fault recovery.
 * Do not admit those controls into a batch of design changes. */
export function acceptsRepair(catalog: readonly Row[], entries: [string, unknown][]) {
  if (!entries.length) return false
  const [[key, value]] = entries
  if (entries.length === 1 && (key === parallelism || key === frequency)) {
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value <= 0 ||
      (key === parallelism && !Number.isSafeInteger(value))
    )
      return false
    return supportsManualSetting(catalog, key)
  }
  const eligible = createTuningParameterFilter(catalog)
  return entries.every(([name]) => eligible(name))
}
