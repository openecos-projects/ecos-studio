const diagnosisTitles = new Map([
  ['diag.timing.over_provisioned', 'Timing · Over-provisioned'],
  ['diag.timing.setup', 'Timing · Setup'],
  ['diag.timing.hold', 'Timing · Hold'],
  ['diag.quality.interconnect', 'Quality · Interconnect'],
  ['diag.place.congestion', 'Placement · Congestion'],
  ['diag.drc.violations', 'DRC · Violations'],
  ['diag.power.dynamic', 'Power · Dynamic power'],
  ['diag.power.leakage', 'Power · Leakage power'],
])

const domainTitles = new Map([
  ['cts', 'CTS'],
  ['drc', 'DRC'],
  ['emir', 'EMIR'],
  ['lvs', 'LVS'],
  ['place', 'Placement'],
  ['route', 'Routing'],
  ['sta', 'STA'],
])

function humanize(value: string): string {
  const words = value.replace(/[._-]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function formatDiagnosisTitle(id: string): string {
  const title = diagnosisTitles.get(id)
  if (title) return title

  const match = /^diag\.([^.]+)\.(.+)$/.exec(id)
  if (!match) return humanize(id)

  const [, domain, slug] = match
  return `${domainTitles.get(domain) ?? humanize(domain)} · ${humanize(slug)}`
}

const gateNames = new Map([
  ['GATE_DRC', 'Design rule checks'],
  ['GATE_LVS', 'Layout versus schematic'],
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
