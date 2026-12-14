import type { EngineeringPowerIntegrity } from '@ecos-studio/shared'
import type { StepFiles, StepLookup } from './stepDirectoryLookup'
import type { StaExecution } from './timingEnrichmentReader'
import { readEmir } from './emirReader'
import { decimal, fields, finite, label, percent, rows } from './values'

type Power = EngineeringPowerIntegrity['power']
const units = new Map([
  ['W', 1e6],
  ['mW', 1000],
  ['uW', 1],
  ['µW', 1],
  ['μW', 1],
  ['nW', 1e-3],
  ['pW', 1e-6],
])

function microwatts(text: string | undefined, scale: number | undefined) {
  const value = decimal(text)
  return value === null || scale === undefined ? null : finite(value * scale)
}

function legacyPower(report: string) {
  const lines = report.split(/\r?\n/).map((line) => line.trim())
  const assignments = new Map(
    lines
      .filter((line) => line.includes('='))
      .map((line) => {
        const [key, value] = line.split('=')
        return [key.trim(), value.trim()]
      }),
  )
  function measurement(key: string) {
    const [value, unit] = assignments.get(key)?.split(/\s+/) ?? []
    return microwatts(value, units.get(unit))
  }
  function columnScale(key: string) {
    return units.get(assignments.get(key)?.replace(/^1\s*/, '') ?? '')
  }
  const dynamic = columnScale('Dynamic Power Units')
  const leakage = columnScale('Leakage Power Units')
  const groups: Power['groups'] = []
  let totalUw: number | null = null
  for (const line of lines) {
    const parts = line.split(/\s+/)
    if (parts[0] === 'Total' && parts.length === 9)
      totalUw = microwatts(parts[7], units.get(parts[8]))
    const match = line.match(/^([^()]+)\(\s*([^%\s]+)\s*%\s*\)\s*(.*)$/)
    if (!match) continue
    const [group, internal, switching, leak, total] = match[1].trim().split(/\s+/)
    const internalUw = microwatts(internal, dynamic)
    const switchingUw = microwatts(switching, dynamic)
    const leakageUw = microwatts(leak, leakage)
    const combined = microwatts(total, dynamic)
    const share = decimal(match[2])
    if (
      internalUw !== null &&
      switchingUw !== null &&
      leakageUw !== null &&
      combined !== null &&
      share !== null
    )
      groups.push({
        group,
        internalUw,
        switchingUw,
        leakageUw,
        totalUw: combined,
        percent: share,
        attrs: match[3],
      })
  }
  return {
    groups,
    totalUw,
    operatingVoltageV: decimal(assignments.get('Global Operating Voltage')),
    internalUw: measurement('Cell Internal Power'),
    switchingUw: measurement('Net Switching Power'),
    dynamicUw: measurement('Total Dynamic Power'),
    leakageUw: measurement('Cell Leakage Power'),
  }
}

async function readPower(step: StepFiles): Promise<Power> {
  const data = await step.feature()
  const summary = fields(data.power_summary)
  const structured = Array.isArray(data.power_groups)
  const legacy =
    !structured || finite(data.operating_voltage_v) === null
      ? legacyPower(await step.report('power_analysis.rpt'))
      : null
  const groups = structured
    ? rows(data.power_groups).flatMap((row) => {
        const group = label(row.group)
        const internalUw = finite(row.internal_uw)
        const switchingUw = finite(row.switching_uw)
        const leakageUw = finite(row.leakage_uw)
        const totalUw = finite(row.total_uw)
        const share = finite(row.percent)
        if (
          !group ||
          internalUw === null ||
          switchingUw === null ||
          leakageUw === null ||
          totalUw === null ||
          share === null
        )
          return []
        return [
          {
            group,
            internalUw,
            switchingUw,
            leakageUw,
            totalUw,
            percent: share,
            attrs: label(row.attrs) ?? '',
          },
        ]
      })
    : (legacy?.groups ?? [])
  const internalUw = finite(summary.internal_uw) ?? legacy?.internalUw ?? null
  const switchingUw = finite(summary.switching_uw) ?? legacy?.switchingUw ?? null
  const dynamicUw =
    finite(summary.dynamic_uw) ??
    legacy?.dynamicUw ??
    (internalUw !== null && switchingUw !== null ? internalUw + switchingUw : null)
  const leakageUw = finite(summary.leakage_uw) ?? legacy?.leakageUw ?? null
  const totalUw =
    finite(data.total_uw) ??
    finite(summary.total_uw) ??
    legacy?.totalUw ??
    (dynamicUw !== null && leakageUw !== null ? dynamicUw + leakageUw : null)
  const available =
    groups.length > 0 ||
    [totalUw, dynamicUw, leakageUw, internalUw, switchingUw].some((v) => v !== null)
  const usedReport =
    legacy &&
    (legacy.groups.length ||
      legacy.operatingVoltageV !== null ||
      legacy.totalUw !== null ||
      legacy.dynamicUw !== null ||
      legacy.leakageUw !== null)
  return {
    available,
    stepId: step.id,
    operatingVoltageV:
      finite(data.operating_voltage_v) ?? legacy?.operatingVoltageV ?? null,
    internalUw,
    switchingUw,
    dynamicUw,
    leakageUw,
    totalUw,
    groups,
    dynamicPct: percent(dynamicUw, totalUw),
    leakagePct: percent(leakageUw, totalUw),
    sourceKind: !available ? 'none' : usedReport ? 'legacy_report' : 'step_json',
  }
}

function matchesSta(corner: string, executed: StaExecution['executed']) {
  const suffix = corner.match(/^(.+)_(m?-?\d+(?:\.\d+)?)C$/i)
  const base = suffix?.[1] ?? corner
  const temperature = suffix ? Number(suffix[2].replace(/^m/i, '-')) : null
  return executed.some((sta) => {
    const rc = sta.rcCorner ?? sta.corner.split('/').at(-1)
    if (base !== rc) return false
    if (temperature === null) return true
    const encoded = sta.corner.match(/_(m?-?\d+(?:\.\d+)?)\//)?.[1]
    return temperature === (sta.temperatureC ?? Number(encoded?.replace(/^m/, '-')))
  })
}

async function readRcx(
  step: StepFiles,
  sta: StaExecution,
): Promise<EngineeringPowerIntegrity['rcx']> {
  const rcx = fields((await step.feature()).rcx)
  const envelope = fields(fields(rcx.signoff_metrics).parasitic_envelope)
  const corners = rows(fields(rcx.electrical_summary).corners).flatMap((row) => {
    const corner = label(row.corner)
    if (!corner) return []
    const coupling = finite(row.coupling_capacitance_ff)
    const total = finite(row.total_capacitance_ff)
    return [
      {
        corner,
        netCount: finite(row.net_count) ?? 0,
        groundCapFf: finite(row.ground_capacitance_ff) ?? 0,
        couplingCapFf: coupling ?? 0,
        couplingRatioPct: percent(coupling, total),
        totalCapFf: total ?? 0,
        totalResOhm: finite(row.total_resistance_ohm) ?? 0,
        usedBySta: matchesSta(corner, sta.executed),
      },
    ]
  })
  return {
    available: Object.keys(rcx).length > 0,
    stepId: step.id,
    spefFileCount: finite(rcx.spef_file_count),
    expectedCornerCount: finite(rcx.expected_corner_count),
    missingCornerCount: finite(rcx.missing_corner_count),
    worstTotalCapFf: finite(envelope.worst_total_capacitance_ff),
    worstCouplingCapFf: finite(envelope.worst_coupling_capacitance_ff),
    worstTotalResOhm: finite(envelope.worst_total_resistance_ohm),
    corners,
  }
}

export async function readPowerIntegrity(
  lookup: StepLookup,
  sta: StaExecution,
): Promise<EngineeringPowerIntegrity> {
  const [power, rcx, emir] = await Promise.all([
    readPower(lookup.step('power_analysis')),
    readRcx(lookup.step('rcx'), sta),
    readEmir(lookup),
  ])
  return { power, rcx, emir }
}
