import type { EngineeringVerificationSummary as Verification } from '@ecos-studio/shared'
import type { StepFiles, StepLookup } from './stepDirectoryLookup'
import { gateTotals, validatedCount, violationTotal } from './violationTotals'
import {
  decimal,
  fields,
  finite,
  isRecord,
  label,
  rows,
  strings,
  type Fields,
} from './values'

const PREVIEW_LIMIT = 100

function counts(input: unknown): Record<string, number> {
  return Object.fromEntries(
    Object.entries(fields(input)).flatMap(([key, value]) => {
      const count = validatedCount(value) ?? validatedCount(fields(value).number)
      return count === null ? [] : [[key, count]]
    }),
  )
}

function box(
  value: unknown,
  scale: number | null = 1,
): [number, number, number, number] | null {
  if (!scale || scale < 0 || !Array.isArray(value) || value.length !== 4) return null
  const [a, b, c, d] = value.map(finite)
  return a === null || b === null || c === null || d === null
    ? null
    : [a / scale, b / scale, c / scale, d / scale]
}

async function dbu(step: StepFiles) {
  return finite(fields((await step.feature('db'))['Design Layout']).design_dbu)
}

function run(step: StepFiles, data: Fields) {
  return { stepId: step.id, runState: label(fields(data.run).state) ?? step.state }
}

async function readDrc(step: StepFiles): Promise<Verification['drc']> {
  const [data, summary] = await Promise.all([
    step.feature(),
    step.json('analysis/qor_summary.json'),
  ])
  const drc = fields(data.drc)
  const distribution = fields(drc.distribution)
  const rules = Object.keys(distribution)
  const scale = rules.length ? await dbu(step) : null
  const layers = new Set<string>()
  const violations: Verification['drc']['violations'] = []
  let previewLength = 0
  let hasPositiveEvidence = isRecord(drc.sample_violation)
  const matrix: Verification['drc']['matrix'] = Object.create(null)
  for (const rule of rules) {
    const buckets = fields(fields(distribution[rule]).layers)
    const countsByLayer: Record<string, number> = Object.create(null)
    matrix[rule] = countsByLayer
    for (const [layer, value] of Object.entries(buckets)) {
      layers.add(layer)
      const bucket = fields(value)
      const list = rows(bucket.list)
      const count = validatedCount(bucket.number) ?? validatedCount(value)
      if (count != null) countsByLayer[layer] = count
      if (count && count > 0) hasPositiveEvidence = true
      previewLength += list.length
      for (const item of list.slice(0, PREVIEW_LIMIT - violations.length)) {
        violations.push({
          id: finite(item.id) ?? violations.length + 1,
          rule,
          layer,
          nets: strings(item.net ?? item.nets),
          insts: strings(item.inst ?? item.insts),
          bboxUm:
            box(item.bbox_um) ?? box([item.llx, item.lly, item.urx, item.ury], scale),
        })
      }
    }
  }
  const truncated =
    drc.violations_truncated === true || data.violations_truncated === true
  const totalViolations = violationTotal({
    reported: [drc.number, ...gateTotals(summary, 'drc', 'drc_count')],
    previewLength,
    truncated,
    hasPositiveEvidence,
  })
  return {
    ...run(step, data),
    available: totalViolations !== null || isRecord(data.drc),
    totalViolations,
    ruleCount: rules.length,
    layerCount: layers.size,
    rules,
    layers: [...layers],
    matrix,
    violations,
    violationsTruncated:
      truncated || (totalViolations ?? previewLength) > violations.length,
  }
}

async function readLvs(step: StepFiles): Promise<Verification['lvs']> {
  const [data, summary] = await Promise.all([
    step.feature(),
    step.json('analysis/qor_summary.json'),
  ])
  const supply = fields(data.non_routing_supply_summary)
  const list = rows(data.violations)
  const scale = list.length ? await dbu(step) : null
  const violationSummary = counts(data.violation_summary)
  const violationCount = violationTotal({
    reported: [data.violation_count, ...gateTotals(summary, 'lvs', 'lvs_count')],
    previewLength: list.length,
    truncated: data.violations_truncated === true,
    hasPositiveEvidence: Object.values(violationSummary).some((count) => count > 0),
  })
  const violations = list.slice(0, PREVIEW_LIMIT).map((row) => ({
    type: label(row.type) ?? '',
    net: label(row.net) ?? strings(row.nets).join(', '),
    detail:
      label(row.detail) ??
      [label(row.instance), label(row.driver), ...strings(row.terminals)]
        .filter(Boolean)
        .join(', '),
    bboxUm: box(row.bbox_um) ?? box(row.bbox, scale),
  }))
  return {
    ...run(step, data),
    available:
      violationCount !== null ||
      Array.isArray(data.entity) ||
      Array.isArray(data.violations),
    violationCount,
    violations,
    violationsTruncated:
      data.violations_truncated === true ||
      (violationCount ?? list.length) > violations.length,
    entities: rows(data.entity).map((row) => ({
      entity: label(row.entity) ?? '',
      netlist: finite(row.netlist) ?? 0,
      def: finite(row.def) ?? 0,
      difference: finite(row.difference) ?? 0,
    })),
    connectivity: rows(data.connectivity).map((row) => ({
      name: label(row.connectivity) ?? '',
      total: finite(row.total) ?? 0,
      open: finite(fields(row.open).count) ?? 0,
      openPct: finite(fields(row.open).percentage) ?? 0,
      short: finite(fields(row.short).count) ?? 0,
      shortPct: finite(fields(row.short).percentage) ?? 0,
      connected: finite(fields(row.connected).count) ?? 0,
      connectedPct: finite(fields(row.connected).percentage) ?? 0,
    })),
    nonRoutingSupplyTotal: finite(supply.total),
    nonRoutingSupplyByPin: counts(supply.by_pin),
    violationSummary,
  }
}

async function readAntenna(step: StepFiles): Promise<Verification['antenna']> {
  const [data, summary] = await Promise.all([
    step.feature(),
    step.json('analysis/qor_summary.json'),
  ])
  const check = fields(data.antenna_check)
  const list = rows(data.violations)
  const violations = list.slice(0, PREVIEW_LIMIT).map((row) => {
    // The antenna step serializes location in microns, unlike LVS shape selections.
    const location = fields(row.location)
    return {
      rule: label(row.type ?? row.rule) ?? '',
      layer: label(row.layer) ?? '',
      net: label(row.net) ?? '',
      ratio: finite(row.ratio),
      limit: finite(row.threshold ?? row.limit),
      bboxUm:
        box(row.bbox_um) ?? box([location.lx, location.ly, location.hx, location.hy]),
    }
  })
  const distribution = Object.fromEntries(
    Object.entries(fields(data.distribution)).map(([rule, value]) => [
      rule,
      validatedCount(value) ??
        validatedCount(fields(value).number) ??
        Object.values(counts(fields(value).layers)).reduce(
          (sum, count) => sum + count,
          0,
        ),
    ]),
  )
  const violationCount = violationTotal({
    reported: [
      check.violation_count,
      ...gateTotals(summary, 'antenna_check', 'antenna_violation_count'),
    ],
    previewLength: list.length,
    truncated: data.violations_truncated === true,
    hasPositiveEvidence: Object.values(distribution).some((count) => count > 0),
  })
  return {
    ...run(step, data),
    available: violationCount !== null || Object.keys(check).length > 0,
    violationCount,
    distribution,
    violations,
    violationsTruncated:
      data.violations_truncated === true ||
      (violationCount ?? list.length) > violations.length,
    signalNetCount: finite(check.signal_net_count),
    pinsWithGateArea: finite(check.pins_with_gate_area),
    pinsMissingAntennaInfo: finite(check.pins_missing_antenna_info),
    skippedSegments: finite(check.skipped_segments),
    conductorsOutOfRange: finite(check.conductors_out_of_range),
    partialAreasDropped: finite(check.partial_areas_dropped),
    componentsWithoutGate: finite(check.components_without_gate),
  }
}

async function legacyLec(step: StepFiles): Promise<Fields> {
  const [result, equiv, status, miter] = await Promise.all([
    step.lecResult(),
    step.report('equiv_status.rpt'),
    step.report('run_lec_status.rpt'),
    step.report('miter_log.txt'),
  ])
  if (!Object.keys(result).length && !equiv && !status && !miter) return {}
  const sizes = new Map(
    [...miter.matchAll(/size of ([^:\r\n]+):[ \t]*(\d+)/g)].map((match) => [
      match[1],
      decimal(match[2]),
    ]),
  )
  return {
    ...result,
    verdict: (equiv + '\n' + miter).match(
      /Circuits are (?:NOT IDENTICAL|DIFFERENT|IDENTICAL)\b/,
    )?.[0],
    sat_result: miter.match(/SAT solver finished:\s*(UNSAT|SAT)\b/)?.[1],
    status_message: status,
    equiv_status_lines: equiv.trim().split(/\r?\n/),
    pi_count_golden: sizes.get('PIs in circuit 0'),
    pi_count_gate: sizes.get('PIs in circuit 1'),
    po_count_golden: sizes.get('POs in circuit 0'),
    po_count_gate: sizes.get('POs in circuit 1'),
    common_inputs: sizes.get('common inputs'),
    diff0_inputs: sizes.get('diff0 inputs'),
    diff1_inputs: sizes.get('diff1 inputs'),
    common_outputs: sizes.get('common outputs'),
    diff0_outputs: sizes.get('diff0 outputs'),
    diff1_outputs: sizes.get('diff1 outputs'),
  }
}

async function readLec(step: StepFiles): Promise<Verification['lec']> {
  const data = await step.feature()
  const structured = isRecord(data.lec) || isRecord(data.post_route_lec)
  const lec = structured ? fields(data.lec ?? data.post_route_lec) : await legacyLec(step)
  const available = Object.keys(lec).length > 0
  // A partial solver log alone cannot establish a completed proof.
  const status = !available
    ? 'not-run'
    : lec.status === 'proven' && lec.proven !== false
      ? 'proven'
      : lec.status === 'failed'
        ? 'failed'
        : 'incomplete'
  return {
    available,
    stepId: step.id,
    status,
    proven: status === 'proven',
    verdict: label(lec.verdict),
    satResult: label(lec.sat_result),
    goldenKind: label(lec.golden_kind),
    goldenVerilog: label(lec.golden_verilog),
    gateVerilog: label(lec.gate_verilog),
    piCountGolden: finite(lec.pi_count_golden),
    piCountGate: finite(lec.pi_count_gate),
    poCountGolden: finite(lec.po_count_golden),
    poCountGate: finite(lec.po_count_gate),
    commonInputs: finite(lec.common_inputs),
    diff0Inputs: finite(lec.diff0_inputs),
    diff1Inputs: finite(lec.diff1_inputs),
    commonOutputs: finite(lec.common_outputs),
    diff0Outputs: finite(lec.diff0_outputs),
    diff1Outputs: finite(lec.diff1_outputs),
    statusMessage: label(lec.status_message)?.slice(0, 2048) ?? null,
    reportExcerpt: strings(lec.equiv_status_lines ?? lec.report_excerpt)
      .slice(-20)
      .map((line) => line.slice(0, 512)),
    sourceKind: !available ? 'none' : structured ? 'step_json' : 'legacy_report',
  }
}

export async function readVerification(lookup: StepLookup): Promise<Verification> {
  const [drc, lvs, antenna, lec] = await Promise.all([
    readDrc(lookup.step('drc')),
    readLvs(lookup.step('lvs')),
    readAntenna(lookup.step('antenna_check')),
    readLec(lookup.step('post_route_lec')),
  ])
  return { drc, lvs, antenna, lec }
}
