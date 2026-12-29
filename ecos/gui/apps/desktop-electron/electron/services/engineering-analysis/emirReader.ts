import type { EngineeringPowerIntegrity } from '@ecos-studio/shared'
import type { StepLookup } from './stepDirectoryLookup'
import {
  decimal,
  fields,
  finite,
  isRecord,
  label,
  percent,
  rows,
  type Fields,
} from './values'

type Emir = EngineeringPowerIntegrity['emir']

function supplyReport(text: string): Fields {
  return Object.fromEntries(
    text.split(/\r?\n/).flatMap((line) => {
      const [key, value] = line.trim().split(/\s+/)
      const amount = decimal(value)
      return amount === null ? [] : [[key, amount]]
    }),
  )
}

function summaryCsv(csv: string): Fields {
  const [keys, values] = csv.trim().split(/\r?\n/)
  if (!values) return {}
  const cells = values.split(',')
  return Object.fromEntries(
    keys.split(',').map((key, i) => [key.trim(), decimal(cells[i]?.trim())]),
  )
}

function coverage(row: Fields, allowUnmapped: boolean): Emir['supplyCoverage'] {
  if (!Object.keys(row).length) return null
  const total = finite(row.total_explicit_supply_power_w)
  const analyzed = finite(row.power_side_analyzed_w)
  return {
    allowUnmappedPgPins: allowUnmapped,
    totalExplicitSupplyPowerW: total,
    powerSideAnalyzedW: analyzed,
    incompleteSupplyPowerW: finite(row.incomplete_supply_power_w),
    coveragePercent: finite(row.coverage_percent) ?? percent(analyzed, total),
    unmappedPowerCurrentA: finite(row.unmapped_power_current_a),
    unmappedGroundCurrentA: finite(row.unmapped_ground_current_a),
    suppliesWithoutBothContacts: finite(row.supplies_without_both_contacts),
  }
}

function summary(row: Fields): Emir['emSummary'] {
  const applicable = finite(row.applicable)
  const evaluated = finite(row.evaluated)
  const violations = finite(row.violations)
  if (applicable === null || evaluated === null || violations === null) return null
  return {
    applicable,
    evaluated,
    noRule: finite(row.no_rule) ?? 0,
    invalidInput: finite(row.invalid_input) ?? 0,
    excluded: finite(row.excluded) ?? 0,
    violations,
    coveragePercent: finite(row.coverage_percent) ?? percent(evaluated, applicable) ?? 0,
    thresholdPercent: finite(row.threshold_percent) ?? 0,
  }
}

// Both native reports separate locations with parentheses. Ignore header and
// truncation lines and keep only the worst 20 rows even for full dumps.
function* locations(text: string) {
  for (const line of text.matchAll(/^[^#\r\n][^\r\n]*/gm)) {
    const start = line[0].indexOf('(')
    const end = line[0].indexOf(')', start + 1)
    if (start < 1 || end < start) continue
    const coords = line[0]
      .slice(start + 1, end)
      .trim()
      .split(/[,\s]+/)
      .map(decimal)
    if ((coords.length !== 2 && coords.length !== 4) || coords.includes(null)) continue
    yield {
      prefix: line[0].slice(0, start).trim(),
      coords,
      suffix: line[0].slice(end + 1).trim(),
    }
  }
}

function* irReport(text: string): Generator<Fields> {
  for (const { prefix, coords, suffix } of locations(text)) {
    const [v, ideal, net] = prefix.split(/\s+/)
    yield {
      voltage_v: decimal(v),
      ideal_voltage_v: decimal(ideal),
      net,
      x_um: coords[0],
      y_um: coords[1],
      layer: suffix,
    }
  }
}

function* emReport(text: string): Generator<Fields> {
  for (const { prefix, coords, suffix } of locations(text)) {
    const [ratio, current, net, width] = suffix.split(/\s+/)
    if (!ratio.endsWith('%')) continue
    const via = coords.length === 2
    yield {
      kind: via ? 'via' : 'wire',
      layer: prefix.replace(/^via\s+/i, ''),
      net,
      em_ratio_percent: decimal(ratio.slice(0, -1)),
      current_a: decimal(current),
      x1_um: coords[0],
      y1_um: coords[1],
      x2_um: coords[2],
      y2_um: coords[3],
      width_um: via ? null : decimal(width),
    }
  }
}

function irHotspots(input: Iterable<Fields>): Emir['topIrHotspots'] {
  const result: Emir['topIrHotspots'] = []
  let nominal = Infinity
  for (const row of input) {
    const voltageV = finite(row.voltage_v)
    const idealVoltageV = finite(row.ideal_voltage_v)
    const xUm = finite(row.x_um)
    const yUm = finite(row.y_um)
    const net = label(row.net)
    const layer = label(row.layer)
    if (
      voltageV === null ||
      idealVoltageV === null ||
      xUm === null ||
      yUm === null ||
      !net ||
      !layer
    )
      continue
    if (idealVoltageV > 0) nominal = Math.min(nominal, idealVoltageV)
    const dropMv = finite(row.drop_mv) ?? Math.abs(idealVoltageV - voltageV) * 1000
    if (result.length === 20 && result[19].dropMv >= dropMv) continue
    result.push({
      voltageV,
      idealVoltageV,
      dropMv,
      dropPercent: finite(row.drop_percent),
      net,
      xUm,
      yUm,
      layer,
    })
    result.sort((a, b) => b.dropMv - a.dropMv)
    if (result.length > 20) result.pop()
  }
  // ECC normalizes ground bounce to the lowest positive supply on multi-rail designs.
  for (const row of result) {
    const reference = Math.abs(row.idealVoltageV) || finite(nominal)
    row.dropPercent ??= percent(row.dropMv / 1000, reference)
  }
  return result
}

function emHotspots(input: Iterable<Fields>): Emir['topEmHotspots'] {
  const result: Emir['topEmHotspots'] = []
  for (const row of input) {
    const kind = row.kind
    const layer = label(row.layer)
    const net = label(row.net)
    const emRatioPercent = finite(row.em_ratio_percent)
    const currentA = finite(row.current_a)
    const x1Um = finite(row.x1_um)
    const y1Um = finite(row.y1_um)
    if (
      (kind !== 'via' && kind !== 'wire') ||
      !layer ||
      !net ||
      emRatioPercent === null ||
      currentA === null ||
      x1Um === null ||
      y1Um === null
    )
      continue
    if (result.length === 20 && result[19].emRatioPercent >= emRatioPercent) continue
    result.push({
      kind,
      layer,
      net,
      emRatioPercent,
      currentA,
      x1Um,
      y1Um,
      widthUm: finite(row.width_um),
      x2Um: finite(row.x2_um),
      y2Um: finite(row.y2_um),
    })
    result.sort((a, b) => b.emRatioPercent - a.emRatioPercent)
    if (result.length > 20) result.pop()
  }
  return result
}

export async function readEmir(lookup: StepLookup): Promise<Emir> {
  const step = lookup.step('emir')
  const data = fields((await step.feature()).emir)
  const [config, ir, em, csv, supply] = await Promise.all([
    step.id && typeof data.technology_is_synthetic !== 'boolean'
      ? lookup.emirConfig()
      : fields(null),
    Array.isArray(data.top_ir_hotspots) ? '' : step.report('ir.rpt'),
    Array.isArray(data.top_em_hotspots) ? '' : step.report('em.rpt'),
    isRecord(data.em_summary) ? '' : step.report('em_summary.csv'),
    isRecord(data.supply_coverage) ? '' : step.report('supply_coverage.rpt'),
  ])
  const supplyRow = supply ? supplyReport(supply) : fields(data.supply_coverage)
  const allowUnmapped =
    supplyRow.allow_unmapped_pg_pins === true ||
    supplyRow.allow_unmapped_pg_pins === 1 ||
    config.allow_unmapped_pg_pins === true
  const supplyCoverage = coverage(supplyRow, allowUnmapped)
  const emSummary = summary(csv ? summaryCsv(csv) : fields(data.em_summary))
  const topIrHotspots = irHotspots(ir ? irReport(ir) : rows(data.top_ir_hotspots))
  const topEmHotspots = emHotspots(em ? emReport(em) : rows(data.top_em_hotspots))
  const worst = Math.max(...topIrHotspots.map((row) => row.dropPercent ?? -1))
  const vddWorstDropRatio = finite(data.emir_vdd_worst_drop_ratio)
  const vssWorstBounceRatio = finite(data.emir_vss_worst_bounce_ratio)
  const irDropRatio =
    finite(data.emir_ir_drop_ratio) ??
    (vddWorstDropRatio !== null || vssWorstBounceRatio !== null
      ? Math.max(vddWorstDropRatio ?? 0, vssWorstBounceRatio ?? 0)
      : worst >= 0
        ? worst / 100
        : null)
  const emViolationCount =
    finite(data.emir_em_violation_count) ??
    (emSummary?.evaluated ? emSummary.violations : null)
  const available =
    irDropRatio !== null ||
    emViolationCount !== null ||
    !!emSummary ||
    !!supplyCoverage ||
    topIrHotspots.length > 0 ||
    topEmHotspots.length > 0
  const legacy =
    (ir && topIrHotspots.length) ||
    (em && topEmHotspots.length) ||
    (csv && emSummary) ||
    (supply && supplyCoverage)
  return {
    available,
    stepId: step.id,
    irDropRatio,
    vddWorstDropRatio,
    vssWorstBounceRatio,
    emViolationCount,
    technologyIsSynthetic:
      data.technology_is_synthetic === true ||
      label(config.technology_file_path)?.split(/[/\\]/).at(-1) ===
        'ics55_synthetic.tech',
    exploratory:
      data.exploratory === true ||
      allowUnmapped ||
      /^#.*EXPLORATORY/m.test(ir) ||
      /^#.*EXPLORATORY/m.test(em),
    supplyCoverage,
    emSummary,
    topIrHotspots,
    topEmHotspots,
    sourceKind: !available ? 'none' : legacy ? 'legacy_report' : 'step_json',
  }
}
