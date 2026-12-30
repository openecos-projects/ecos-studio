import { normalizeAutopilotStepToken } from './flowSteps.js'

export const DISPLAY_PLOT_PARAM_KEYS = [
  'flow.skip_display_plots',
  'geometry.snapshot',
  'geometry.clock_tree',
  'replay.enabled',
] as const
export function isProtectedWorkspaceParameter(
  unqualifiedKey: string,
  valueLiteral: string,
): boolean {
  return (
    /(^|[._-])(pdk|mpc|paths?|root|filelist|scripts?|command|executable|netlist|sdc|tech_lef|liberty|lef|gds)([._-]|$)/i.test(
      unqualifiedKey,
    ) ||
    /(?:^|[\s="'[,])(?:[/\\]|[a-z]:[/\\])|(?:^|[\s="'[,/\\])\.\.(?:[/\\]|$)/i.test(
      valueLiteral,
    ) ||
    Array.from(valueLiteral).some(
      (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
    )
  )
}

const forbiddenKeys = new Set([
  'design.frequency_mhz',
  'design.frequency_max',
  'frequency_max',
  'flow.no_clock',
  ...DISPLAY_PLOT_PARAM_KEYS,
])

type CatalogEntry = Readonly<Record<string, unknown>>

const names = (row: CatalogEntry) =>
  [row.param, row.id, row.knob_id, row.display_key, row.knobId, row.displayKey].filter(
    (name): name is string => typeof name === 'string' && !!name.trim(),
  )

const unqualified = (key: string) => key.slice(key.lastIndexOf(':') + 1).trim()

// Resource budgets and reporting controls do not constitute a design experiment.
// Keep them out of candidate sets even when an older CLI exposes them as writable.
function nonDesignControl(key: string): boolean {
  const name = unqualified(key).toLowerCase()
  return (
    /(?:^|\.)-?(?:thread_num(?:ber)?|num_threads|max_parallel_corners)$/.test(name) ||
    /^(?:route|routing)\.(?:rt\.)?-?output_(?:csv|inter_result)$/.test(name) ||
    /^(?:flow|qor|pdk)\./.test(name) ||
    /^floorplan\.die_builder\.(?:mode|die_size(?:\.|$))/.test(name) ||
    forbiddenKeys.has(name)
  )
}

/** Validate draft syntax and non-design controls. Execution still needs a catalog. */
export function isProtectedTuningKey(rawKey: string): boolean {
  const key = unqualified(rawKey).toLowerCase()
  return (
    !key ||
    retiredParameter(rawKey) ||
    nonDesignControl(key) ||
    isProtectedWorkspaceParameter(key, '') ||
    /(^|[._-])(macros?|rtl|lib|files?)([._-]|$)/.test(key)
  )
}

// Legacy records can still claim native support. They cannot make a retired
// tool or step writable in a new PlaceOpt tuning session.
const retiredScope =
  /^(?:preplace|diff[_ -]?(?:opt|sizing)|legal(?:ization)?|timing[_ -]?opt(?:imization)?|sizer|dreamplace)(?:$|[.:])/i
const retiredRoutingOption = /^(?:route|routing)\.(?:RT\.)?-?enable_timing$/i

export function retiredParameter(key: string): boolean {
  const trimmed = key.trim()
  const colon = trimmed.indexOf(':')
  if (colon >= 0) {
    const scope = trimmed.slice(0, colon).trim()
    const normalized = normalizeAutopilotStepToken(scope)
    const anchor = /^lec@([^@]+)$/.exec(normalized)?.[1]
    if (
      retiredScope.test(scope) ||
      retiredScope.test(normalized) ||
      (anchor !== undefined && retiredScope.test(anchor))
    )
      return true
  }
  // PlaceOpt consumes these two timing_opt parameters at CTS and routing.
  // Match the whole key so a retired step cannot qualify an active parameter.
  if (/^(?:(?:cts|routing):)?timing_opt\.(?:hold_margin|vt_suffixes)$/.test(trimmed))
    return false
  return retiredScope.test(trimmed) || retiredScope.test(unqualified(trimmed))
}

export function isUnsupportedTuningKey(key: string): boolean {
  const name = unqualified(key)
  return (
    nonDesignControl(name) ||
    retiredRoutingOption.test(name) ||
    // VT suffixes require an explicit recommendation from the runtime catalog.
    name === 'timing_opt.vt_suffixes' ||
    retiredParameter(key)
  )
}

/** Eligibility is distinct from observing consumption or measuring improvement. */
export function supportsTuningProposal(row: CatalogEntry, key?: string): boolean {
  const keys = names(row)
  if (!keys.length) return false
  if (key !== undefined) keys.push(key)
  if (
    keys.some(isProtectedTuningKey) ||
    [
      row.firstAffected,
      row.first_affected,
      row.step,
      row.stepId,
      row.step_id,
      row.tool,
    ].some(
      (value) =>
        typeof value === 'string' && retiredParameter(normalizeAutopilotStepToken(value)),
    ) ||
    row.output_only === true ||
    row.outputOnly === true ||
    row.reporting_only === true ||
    row.recommendable === false
  )
    return false
  if (row.support === undefined) return !keys.some(isUnsupportedTuningKey)
  if (!row.support || typeof row.support !== 'object' || Array.isArray(row.support))
    return false
  const support = row.support as CatalogEntry
  return (
    support.schemaVersion === 1 &&
    support.catalogued === true &&
    support.recommendable === true &&
    (support.native === 'supported' ||
      (support.native === 'unknown' &&
        !keys.some((k) => retiredRoutingOption.test(unqualified(k))))) &&
    (support.consumption === 'observed' || support.consumption === 'unknown')
  )
}

export function isForbiddenTuningParam(rawKey: string, row?: CatalogEntry): boolean {
  return row
    ? !supportsTuningProposal(row, rawKey)
    : isProtectedTuningKey(rawKey) || isUnsupportedTuningKey(rawKey)
}

// A scoped name may select one of several step-local options. Reject ambiguous
// bare aliases, including aliases shared by an eligible and a blocked row.
function tuningIndex(catalog: readonly unknown[]) {
  const exact = new Map<string, CatalogEntry | null>()
  const byName = new Map<string, CatalogEntry | null>()
  function add(index: typeof exact, name: string, row: CatalogEntry) {
    index.set(name, index.has(name) ? null : row)
  }
  for (const item of catalog) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const row = item as CatalogEntry
    const fields = names(row)
    const scoped = fields.find((name) => name.includes(':'))
    const prefix = scoped?.slice(0, scoped.indexOf(':') + 1) ?? ''
    for (const name of new Set(fields.map(unqualified))) {
      add(exact, prefix + name, row)
      add(byName, name, row)
    }
  }
  return (key: string) => {
    if (!/^(?:[\w@-]+:)?-?[\w.-]+$/.test(key)) return undefined
    const row = key.includes(':')
      ? exact.has(key)
        ? exact.get(key)
        : exact.get(unqualified(key))
      : byName.get(key)
    return row && supportsTuningProposal(row, key) ? row : undefined
  }
}

export function resolveTuningParameter(
  catalog: readonly unknown[],
  key: string,
): CatalogEntry | undefined {
  return tuningIndex(catalog)(key)
}

export function createTuningParameterFilter(
  catalog: readonly unknown[],
): (key: string) => boolean {
  const resolve = tuningIndex(catalog)
  return (key) => !!resolve(key)
}
