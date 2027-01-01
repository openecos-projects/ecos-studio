import type { ProjectStepStatus } from '../contracts/backendProjectComparison.ts'
import type { FlowStepState } from '../contracts/backendWorkspace.ts'

/**
 * Single source of truth for backend (RTL-to-GDS) flow-step identity.
 *
 * One row per canonical step carries every cross-cutting fact the GUI mirrors
 * from the ECC runtime: persisted flow.json names, display label, alias
 * spellings, metric attribution (scope / id prefix), the default tool binding,
 * and shared classifications (layout imagery, signoff gate, structural,
 * skippable, flow-start disabled). Alias maps, label maps, ordering, and
 * classification lists elsewhere in shared/desktop/renderer derive from this
 * table — add or rename a step here (and in ECC `data/types.py` /
 * `tools/ecc/metrics.py`) instead of editing parallel tables.
 *
 * ECC persists its own step names (`synthesis`, `legalization`, ...); the
 * registry mirrors them in `eccNames` and consistency tests pin the mirror.
 * Pre-rename spellings (`Synthesis`, `place`) stay reachable as aliases so
 * both ledger eras resolve.
 */

export const flowStepCanonicalIds = [
  'Synth',
  'LEC',
  'Floor',
  'Place',
  'CTS',
  'Legal',
  'Timing Opt',
  'Route',
  'Filler',
  'LVS',
  'DRC',
  'Antenna Check',
  'Post-route LEC',
  'RCX',
  'STA',
  'Power Analysis',
  'EMIR',
  'Harden',
] as const

export type ProjectManifestFlowStep = (typeof flowStepCanonicalIds)[number]

export interface FlowStepDefinition {
  /** Historical workspace display only. */
  readonly legacy?: boolean
  /** Canonical GUI step id, e.g. 'Legal'. */
  id: ProjectManifestFlowStep
  /** Persisted flow.json step names in flow order; one entry per family member. */
  eccNames: readonly string[]
  /** Full display label, e.g. 'Legalization'. */
  label: string
  /** Extra spellings that resolve to this step beyond id/label/eccNames. */
  aliases: readonly string[]
  /**
   * Producer `scope` values for this step's metrics (ECC
   * `_metric_scope_and_roles`): the six pinned signoff/final scopes plus the
   * default lowercased step names.
   */
  metricScopes: readonly string[]
  /** Canonical metric ids are namespaced by their emitting step. */
  metricIdPrefixes: readonly string[]
  /** Default tool binding per ECC `rtl2gds/builder.py`. */
  tool: string
  /** ECC steps that can publish this canonical step's QoR artifacts, in priority order. */
  qorProducerEccNames?: readonly string[]
  /** ECC's scoring contract consumes this step when present and successful. */
  qorScored?: boolean
  /** ECC publishes checklist/report evidence instead of a QoR artifact trio. */
  reportOnly?: boolean
  /** Advisory report steps must not be promoted to blocking analysis failures. */
  analysisRequirement?: 'required' | 'advisory' | 'optional'
  /** Optional check/optimization step a project may exclude from its ledger. */
  skippable?: boolean
  /** Home/step dashboards may present layout imagery for this step. */
  layout?: boolean
  /** Persisted ECC names in this family that actually publish layout imagery. */
  layoutEccNames?: readonly string[]
  /** Signoff gate step (QoR project gate). */
  gate?: boolean
  /** Structural-change step for db trend jump attribution (filler inserts). */
  structural?: boolean
  /** Step cannot start a flow (LEC self-compare guard). */
  flowStartDisabled?: boolean
}

export const flowStepRegistry: readonly FlowStepDefinition[] = [
  {
    id: 'Synth',
    eccNames: ['synthesis'],
    label: 'Synthesis',
    aliases: [],
    metricScopes: ['synthesis'],
    metricIdPrefixes: ['synthesis'],
    tool: 'yosys',
    qorScored: true,
  },
  {
    id: 'LEC',
    eccNames: ['lec'],
    label: 'LEC',
    aliases: [],
    metricScopes: ['lec'],
    metricIdPrefixes: [],
    tool: 'kepler_formal',
    skippable: true,
    flowStartDisabled: true,
  },
  {
    id: 'Floor',
    // One canonical step spans the three persisted floorplan-phase steps.
    eccNames: ['pre_floorplan', 'macro_placement', 'post_floorplan'],
    label: 'Floorplan',
    aliases: ['macro', 'macroplace'],
    metricScopes: ['prefloorplan', 'macroplacement', 'postfloorplan', 'floorplan'],
    metricIdPrefixes: [],
    qorProducerEccNames: ['post_floorplan', 'pre_floorplan', 'macro_placement'],
    qorScored: true,
    tool: 'ecc',
    layout: true,
  },
  {
    id: 'Place',
    eccNames: ['placement'],
    label: 'Place',
    aliases: ['place', 'preplace', 'diff_opt', 'diff_sizing'],
    metricScopes: ['placement'],
    metricIdPrefixes: ['place'],
    qorProducerEccNames: ['placement', 'preplace', 'diff_sizing'],
    qorScored: true,
    tool: 'placeopt',
    layout: true,
    layoutEccNames: ['placement'],
  },
  {
    id: 'CTS',
    eccNames: ['cts'],
    label: 'CTS',
    aliases: [],
    metricScopes: ['cts'],
    metricIdPrefixes: ['clock', 'cts'],
    tool: 'placeopt',
    qorScored: true,
    layout: true,
  },
  {
    id: 'Legal',
    legacy: true,
    eccNames: ['legalization'],
    label: 'Legalization',
    aliases: [],
    metricScopes: ['legalization'],
    metricIdPrefixes: [],
    tool: 'dreamplace',
    qorScored: true,
    layout: true,
  },
  {
    id: 'Timing Opt',
    legacy: true,
    eccNames: ['timing_optimization'],
    label: 'Timing Optimization',
    aliases: ['sizer'],
    metricScopes: ['timing_optimization'],
    metricIdPrefixes: [],
    tool: 'sizer',
    skippable: true,
    layout: true,
  },
  {
    id: 'Route',
    eccNames: ['routing'],
    label: 'Route',
    aliases: ['routing', 'route'],
    metricScopes: ['final_route'],
    metricIdPrefixes: ['route'],
    tool: 'placeopt',
    qorScored: true,
    layout: true,
  },
  {
    id: 'Filler',
    eccNames: ['filler'],
    label: 'Filler',
    aliases: [],
    metricScopes: ['filler'],
    metricIdPrefixes: [],
    tool: 'ecc',
    layout: true,
    structural: true,
  },
  {
    id: 'LVS',
    eccNames: ['lvs'],
    label: 'LVS',
    aliases: [],
    metricScopes: ['final_lvs'],
    metricIdPrefixes: ['lvs'],
    tool: 'ecc',
    layout: true,
    gate: true,
    qorScored: true,
  },
  {
    id: 'DRC',
    eccNames: ['drc'],
    label: 'DRC',
    aliases: [],
    metricScopes: ['final_drc'],
    metricIdPrefixes: ['drc'],
    tool: 'ecc',
    layout: true,
    gate: true,
    qorScored: true,
  },
  {
    id: 'Antenna Check',
    eccNames: ['antenna_check'],
    label: 'Antenna Check',
    aliases: ['antenna', 'antenna check'],
    metricScopes: ['antennacheck'],
    metricIdPrefixes: [],
    tool: 'ecc',
    reportOnly: true,
    analysisRequirement: 'advisory',
  },
  {
    id: 'Post-route LEC',
    eccNames: ['post_route_lec'],
    label: 'Post-route LEC',
    aliases: ['postlec', 'postRouteLec'],
    metricScopes: ['postroutelec'],
    metricIdPrefixes: [],
    tool: 'kepler_formal',
    skippable: true,
    flowStartDisabled: true,
    reportOnly: true,
    analysisRequirement: 'required',
  },
  {
    id: 'RCX',
    eccNames: ['rcx'],
    label: 'RCX',
    aliases: [],
    metricScopes: ['signoff_rcx'],
    metricIdPrefixes: ['rcx'],
    tool: 'ecc',
    layout: true,
    gate: true,
    structural: true,
    qorScored: true,
  },
  {
    id: 'STA',
    eccNames: ['sta'],
    label: 'STA',
    aliases: [],
    metricScopes: ['all_configured_corners'],
    metricIdPrefixes: ['sta'],
    tool: 'ecc',
    layout: true,
    gate: true,
    qorScored: true,
  },
  {
    id: 'Power Analysis',
    eccNames: ['power_analysis'],
    label: 'Power Analysis',
    aliases: [],
    metricScopes: ['poweranalysis'],
    metricIdPrefixes: [],
    tool: 'ecc',
  },
  {
    id: 'EMIR',
    eccNames: ['emir'],
    label: 'EMIR',
    aliases: [],
    metricScopes: ['emir'],
    metricIdPrefixes: [],
    tool: 'ecc',
    reportOnly: true,
    analysisRequirement: 'advisory',
  },
  {
    id: 'Harden',
    eccNames: ['harden'],
    label: 'Harden',
    aliases: ['gds', 'signoff'],
    metricScopes: ['final_delivery'],
    metricIdPrefixes: ['harden'],
    tool: 'ecc',
    layout: true,
    structural: true,
    qorScored: true,
  },
]

export const activeFlowStepRegistry: readonly FlowStepDefinition[] =
  flowStepRegistry.filter((step) => !step.legacy)
export const activeFlowStepCanonicalIds: readonly ProjectManifestFlowStep[] =
  activeFlowStepRegistry.map((step) => step.id)

/** GUI identity only. Retired placement substages share the active Place card. */
export function isLegacyFlowStep(id: string): boolean {
  const step = parseProjectManifestFlowStep(id)
  return step !== null && flowStepDefinition(step).legacy === true
}

/** Steps ECC once persisted but the GUI no longer surfaces (removed from flows). */
const OBSOLETE_FLOW_STEP_NAMES = ['fixfanout'] as const

export function normalizeFlowState(
  value: string,
  failure?: { kind?: string; summary?: string; code?: string },
): FlowStepState {
  switch (value.trim().toLowerCase()) {
    case 'success':
    case 'succeeded':
    case 'completed':
    case 'complete':
    case 'reused':
      return 'succeeded'
    case 'warning':
      return 'warning'
    case 'ongoing':
    case 'running':
    case 'in_progress':
      return 'running'
    case 'incomplete':
    case 'invalid':
    case 'failed':
    case 'failure':
    case 'error':
      return /^cancell?ed$/i.test(failure?.kind ?? '') ||
        /\bcancell?ed\b/i.test(failure?.summary ?? '') ||
        /(?:^|[._])cancell?ed$/i.test(failure?.code ?? '')
        ? 'cancelled'
        : 'failed'
    case 'blocked':
      return 'blocked'
    case 'pending':
    case 'unstart':
    case 'unstarted':
    case 'not_started':
    case 'not-started':
    case 'not started':
      return 'not-started'
    case 'skipped':
      return 'skipped'
    case 'cancelled':
    case 'canceled':
    case 'interrupted':
      return 'cancelled'
    default:
      return value.trim() ? 'unknown' : 'not-started'
  }
}

export function projectStepStatus(
  value: unknown,
  failure?: Parameters<typeof normalizeFlowState>[1],
): ProjectStepStatus | undefined {
  if (typeof value !== 'string') return
  const token = value.trim().toLowerCase()
  if (token === 'reused') return 'reused'
  if (token === 'interrupted') return 'failed'
  const state = normalizeFlowState(token, failure)
  if (state === 'unknown' || !token) return
  if (state === 'succeeded') return 'success'
  if (state === 'not-started') return 'unstart'
  if (state === 'blocked') return 'failed'
  return state
}

export function normalizeFlowStepName(value: string): string {
  return String(value)
    .trim()
    .toLowerCase()
    .replace(/[\s_-]/g, '')
}

/** Match persisted ECC step names across versions without grouping substages. */
export function eccFlowStepKey(value: string): string {
  const key = normalizeFlowStepName(value)
  if (key === 'sizer') return 'timingoptimization'
  if (key === 'place') return 'placement'
  if (key === 'route') return 'routing'
  return key
}

// CLI range selectors retain word boundaries that comparison keys discard.
const cliStepIds = new Map<string, string>()
for (const { eccNames } of flowStepRegistry) {
  for (const name of eccNames) {
    const key = eccFlowStepKey(name)
    const snakeCase = name
      .replace(/([a-z])([A-Z])/g, '$1_$2')
      .replace(/\s+/g, '_')
      .toLowerCase()
    // The comparison key also expands the legacy names place and route.
    cliStepIds.set(key, key === normalizeFlowStepName(name) ? snakeCase : key)
  }
}

/** Resolve known ECC step names while preserving runtime-specific selectors verbatim. */
export function eccCliFlowStepId(value: string): string {
  return cliStepIds.get(eccFlowStepKey(value)) ?? value
}

const KNOWN_ECC_STEP_DIR_SUFFIX =
  /_(?:kepler_formal|yosys_lec|dreamplace|placeopt|klayout|kepler|yosys|sizer|ecc)$/i

/**
 * Resolve a known ECC step directory name (e.g. `07_routing_placeopt`,
 * `08_filler_ecc`, `12_post_route_lec_kepler_formal`, `place_dreamplace`) to
 * its normalized ECC step key. Returns `null` for bare names or unknown
 * runtime selectors (such as `routing_magic` or `01_cts`).
 */
export function eccStepDirectoryKey(value: string): string | null {
  const trimmed = String(value).trim()
  if (!trimmed || trimmed.toLowerCase().startsWith('lec@')) return null
  const withoutIndex = trimmed.replace(/^\d+_/, '')
  if (!KNOWN_ECC_STEP_DIR_SUFFIX.test(withoutIndex)) return null
  const stem = withoutIndex.replace(KNOWN_ECC_STEP_DIR_SUFFIX, '')
  if (!stem) return null
  const key = eccFlowStepKey(stem)
  return cliStepIds.has(key) ? key : null
}

/** Normalized-name → canonical id index built from id, label, eccNames, aliases. */
const FLOW_STEP_BY_NAME: ReadonlyMap<string, ProjectManifestFlowStep> = (() => {
  const map = new Map<string, ProjectManifestFlowStep>()
  for (const step of flowStepRegistry) {
    for (const name of [step.id, step.label, ...step.eccNames, ...step.aliases]) {
      const key = normalizeFlowStepName(name)
      if (key) map.set(key, step.id)
    }
  }
  return map
})()

const FLOW_STEP_BY_ID: ReadonlyMap<ProjectManifestFlowStep, FlowStepDefinition> = new Map(
  flowStepRegistry.map((step) => [step.id, step]),
)

export function flowStepDefinition(id: ProjectManifestFlowStep): FlowStepDefinition {
  const definition = FLOW_STEP_BY_ID.get(id)
  if (!definition) throw new Error(`Unknown flow step: ${id}`)
  return definition
}

export function flowStepLabel(id: ProjectManifestFlowStep): string {
  return flowStepDefinition(id).label
}

/**
 * Resolve any known step spelling (canonical id, ECC persisted name, display
 * label, or alias) to the canonical step id. Returns null for unknown input.
 */
export function parseProjectManifestFlowStep(
  step: ProjectManifestFlowStep | string,
): ProjectManifestFlowStep | null {
  if ((flowStepCanonicalIds as readonly string[]).includes(step)) {
    return step as ProjectManifestFlowStep
  }
  return FLOW_STEP_BY_NAME.get(normalizeFlowStepName(step)) ?? null
}

export function normalizeProjectManifestFlowStep(
  step: ProjectManifestFlowStep | string,
): ProjectManifestFlowStep {
  return parseProjectManifestFlowStep(step) ?? 'Synth'
}

export function sameProjectManifestFlowStep(left: string, right: string): boolean {
  const canonical = parseProjectManifestFlowStep(left)
  return canonical !== null && canonical === parseProjectManifestFlowStep(right)
}

/** True for steps ECC once persisted but the GUI no longer surfaces. */
export function isObsoleteFlowStepName(value: string): boolean {
  return OBSOLETE_FLOW_STEP_NAMES.includes(
    normalizeFlowStepName(value) as (typeof OBSOLETE_FLOW_STEP_NAMES)[number],
  )
}

/** True when home/step dashboards may present layout imagery for the step. */
export function isLayoutFlowStep(value: string): boolean {
  const step = parseProjectManifestFlowStep(value)
  if (step === null) return false
  const definition = flowStepDefinition(step)
  if (!definition.layout) return false
  if (!definition.layoutEccNames) return true
  return definition.layoutEccNames.some(
    (name) => eccFlowStepKey(name) === eccFlowStepKey(value),
  )
}
