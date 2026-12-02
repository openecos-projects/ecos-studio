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
