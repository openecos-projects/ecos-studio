import { legacyTuningEligibility } from '@/composables/useTuningEligibility'

const diagnosisTitles = new Map([
  ['missing_macro_gds', 'Missing macro GDS · Not foundry tapeout GDS'],
  ['diag.signoff.missing_macro_gds', 'Missing macro GDS · Not foundry tapeout GDS'],
  ['diag.timing.over_provisioned', 'Timing · Over-provisioned'],
  ['diag.timing.setup', 'Timing · Setup'],
  ['diag.timing.hold', 'Timing · Hold'],
  ['diag.quality.interconnect', 'Quality · Interconnect'],
  ['diag.place.congestion', 'Placement · Congestion'],
  ['diag.drc.violations', 'DRC · Violations'],
  ['diag.power.dynamic', 'Power · Dynamic power'],
  ['diag.power.leakage', 'Power · Leakage power'],
])

const rootCauseTitles = new Map([
  ['missing_macro_gds', 'Missing macro GDS · Not foundry tapeout GDS'],
  ['signoff.missing_macro_gds', 'Missing macro GDS · Not foundry tapeout GDS'],
  ['setup.caused_by_congestion', 'Setup · Caused by congestion'],
  ['setup.caused_by_hold_bloat', 'Setup · Caused by hold-buffer bloat'],
  ['setup.caused_by_drv_slew', 'Setup · Caused by DRV / slew'],
  ['setup.rtl_logic_depth_bound', 'Setup · RTL logic-depth bound'],
  ['physical.congestion_cliff', 'Physical · Congestion cliff'],
  ['area.mpc66_io_overhead', 'Area · MPC66 I/O overhead'],
  ['hold.violation', 'Hold · Violation'],
  ['tdrc.slew_cap_violation', 'tDRC · Slew / capacitance violation'],
  ['power.over_provisioned_vt_or_cts', 'Power · Over-provisioned Vt / CTS'],
])

const domainTitles = new Map([
  ['area', 'Area'],
  ['cts', 'CTS'],
  ['drc', 'DRC'],
  ['emir', 'EMIR'],
  ['hold', 'Hold'],
  ['lvs', 'LVS'],
  ['physical', 'Physical'],
  ['place', 'Placement'],
  ['power', 'Power'],
  ['route', 'Routing'],
  ['setup', 'Setup'],
  ['sta', 'STA'],
  ['tdrc', 'tDRC'],
])

function humanize(value: string): string {
  const words = value.replace(/[._-]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function formatRootCauseTitle(code: string): string {
  const title = rootCauseTitles.get(code)
  if (title) return title

  const match = /^([^.]+)\.(.+)$/.exec(code)
  if (!match) return humanize(code)

  const [, domain, slug] = match
  return `${domainTitles.get(domain) ?? humanize(domain)} · ${humanize(slug)}`
}

export function formatDiagnosisTitle(id: string): string {
  const title = diagnosisTitles.get(id) ?? rootCauseTitles.get(id)
  if (title) return title

  const match = /^diag\.([^.]+)\.(.+)$/.exec(id)
  if (!match) return humanize(id)

  const [, domain, slug] = match
  const rootCauseTitle = rootCauseTitles.get(`${domain}.${slug}`)
  if (rootCauseTitle) return rootCauseTitle
  return `${domainTitles.get(domain) ?? humanize(domain)} · ${humanize(slug)}`
}

const gateNames = new Map([
  ['quality.gds.macro_complete', 'Macro GDS completeness'],
  ['GATE_GDS_COMPLETENESS', 'Macro GDS completeness'],
  ['GATE_DRC', 'Design rule checks'],
  ['GATE_LVS', 'Layout versus schematic'],
  ['GATE_LEC', 'Logical equivalence check'],
  ['GATE_ANTENNA', 'Antenna checks'],
  ['GATE_SETUP_SLACK', 'Setup slack'],
  ['GATE_HOLD_SLACK', 'Hold slack'],
  ['GATE_SETUP_NVP', 'Violating setup paths'],
  ['GATE_HOLD_NVP', 'Violating hold paths'],
  ['GATE_MAX_CAPACITANCE', 'Maximum capacitance'],
  ['GATE_MAX_FANOUT', 'Maximum fanout'],
  ['GATE_MAX_TRANSITION', 'Maximum transition'],
  ['GATE_HARDEN_ARTIFACTS', 'Hardened design artifacts'],
])

export function formatGateTitle(id: string): string {
  return gateNames.get(id) ?? humanize(id.replace(/^(?:gate|qor)[._]/i, '').toLowerCase())
}

const feasibilityVerdictTitles = new Map([
  ['PASS', 'Pass'],
  ['TIMING_FAIL', 'Timing fail'],
  ['PHYSICAL_FAIL', 'Physical fail'],
  ['NOT_VERIFIED', 'Not verified'],
  ['UNKNOWN', 'Unknown'],
])

export function formatFeasibilityVerdict(verdict: string): string {
  return (
    feasibilityVerdictTitles.get(verdict.toUpperCase()) ?? humanize(verdict.toLowerCase())
  )
}

const failureDomainTitles = new Map([
  ['none', 'None'],
  ['timing_only', 'Timing only'],
  ['physical_only', 'Physical only'],
  ['physical_and_timing', 'Physical and timing'],
  ['artifacts_only', 'Artifacts only'],
])

export function formatFailureDomain(domain: string): string {
  return failureDomainTitles.get(domain.toLowerCase()) ?? humanize(domain.toLowerCase())
}

const bottleneckClassTitles = new Map([
  ['logic_dominated', 'Logic-dominated'],
  ['interconnect_dominated', 'Interconnect-dominated'],
  ['balanced', 'Balanced'],
  ['io_constrained', 'I/O-constrained'],
])

export function formatBottleneckClass(bottleneckClass: string): string {
  return (
    bottleneckClassTitles.get(bottleneckClass.toLowerCase()) ??
    humanize(bottleneckClass.toLowerCase())
  )
}

export function formatParamPatchEntries(
  patch: Record<string, string | number | boolean | string[]> | null | undefined,
  allowed = legacyTuningEligibility,
): string[] {
  if (!patch) return []
  return Object.entries(patch)
    .filter(([key]) => allowed(key))
    .map(([key, value]) =>
      Array.isArray(value)
        ? `${key}=${JSON.stringify(value)}`
        : `${key}=${String(value)}`,
    )
}
