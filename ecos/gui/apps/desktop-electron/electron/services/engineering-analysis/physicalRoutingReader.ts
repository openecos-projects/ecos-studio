import { wirelengthDivisor, type EngineeringPhysicalRouting } from '@ecos-studio/shared'
import type { StepLookup } from './stepDirectoryLookup'
import {
  fields,
  finite,
  isRecord,
  label,
  percent,
  ratio,
  rows,
  type Fields,
} from './values'

async function physicalDb(lookup: StepLookup) {
  // A completed routing step can still supply VR and DR when its DB is unavailable.
  let routing: Fields = {}
  for (const name of ['routing', 'cts', 'placement', 'post_floorplan']) {
    const step = lookup.step(name)
    if (!step.id) continue
    const [db, data] = await Promise.all([step.feature('db'), step.feature()])
    const state = step.state ?? label(fields(data.run).state)
    if (state && !/^(success|succeeded|completed)$/i.test(state)) continue
    if (name === 'routing') routing = fields(data.routing ?? data.route)
    if (
      ['Design Layout', 'Design Statis', 'Nets', 'Pins', 'Layers', 'Instances'].some(
        (key) => isRecord(db[key]) && Object.keys(db[key]).length,
      )
    ) {
      return {
        id: step.id,
        db,
        routed: name === 'routing',
        routing,
      }
    }
  }
  return { id: null, db: fields(null), routed: false, routing }
}

function area(db: Fields): EngineeringPhysicalRouting['area'] {
  const layout = fields(db['Design Layout'])
  const stats = fields(db['Design Statis'])
  const instances = fields(db.Instances)
  const macro = fields(instances.macros)
  const logic = fields(instances.logic)
  const clock = fields(instances.clock)
  const coreAreaUm2 = finite(layout.core_area)
  return {
    dieAreaUm2: finite(layout.die_area),
    dieWidthUm: finite(layout.die_bounding_width),
    dieHeightUm: finite(layout.die_bounding_height),
    coreAreaUm2,
    coreWidthUm: finite(layout.core_bounding_width),
    coreHeightUm: finite(layout.core_bounding_height),
    coreUtilizationPct: percent(finite(layout.core_usage)),
    dieUtilizationPct: percent(finite(layout.die_usage)),
    effectiveStdCellUtilizationPct: percent(finite(layout.std_cell_utilization)),
    corePhysicalOccupancyPct: percent(finite(layout.core_physical_occupancy)),
    diePhysicalOccupancyPct: percent(finite(layout.die_physical_occupancy)),
    totalInstances: finite(stats.num_instances) ?? finite(fields(instances.total).num),
    totalNets: finite(stats.num_nets) ?? finite(fields(db.Nets).num_total),
    ioPins: finite(stats.num_iopins),
    macroCount: finite(macro.num),
    macroAreaUm2: finite(macro.area),
    macroAreaPctOfCore:
      percent(finite(macro.core_usage)) ?? percent(finite(macro.area), coreAreaUm2),
    logicCount: finite(logic.num),
    logicAreaUm2: finite(logic.area),
    logicAreaPctOfCore:
      percent(finite(logic.core_usage)) ?? percent(finite(logic.area), coreAreaUm2),
    clockSubsetCount: finite(clock.num),
    clockSubsetAreaUm2: finite(clock.area),
    clockSubsetAreaPctOfTotal:
      percent(finite(clock.area_ratio)) ??
      percent(finite(clock.area), finite(fields(instances.total).area)),
  }
}

function fanout(pins: Fields): EngineeringPhysicalRouting['fanout'] {
  return {
    maxFanout: finite(pins.max_fanout),
    distribution: rows(pins.pin_distribution).flatMap((row) => {
      const overflow = label(row.pin_num)?.match(/^>\s*(\d+)$/)
      const pinCount = overflow ? Number(overflow[1]) + 1 : finite(row.pin_num)
      if (pinCount === null) return []
      return [
        {
          pinCount,
          netCount: finite(row.net_num) ?? 0,
          netRatioPct: percent(finite(row.net_ratio)) ?? 0,
          instCount: finite(row.inst_num) ?? 0,
          instRatioPct: percent(finite(row.inst_ratio)) ?? 0,
        },
      ]
    }),
  }
}

async function successful(lookup: StepLookup, name: string) {
  const step = lookup.step(name)
  if (!step.id) return null
  const state = step.state ?? label(fields((await step.feature()).run).state)
  return state && !/^(success|succeeded|completed)$/i.test(state) ? null : step
}

async function fillerSnapshot(lookup: StepLookup) {
  const filler = await successful(lookup, 'filler')
  if (!filler?.id) return
  const db = await filler.feature('db')
  if (isRecord(db['Design Layout'])) return { stepId: filler.id, area: area(db) }
}

function count(value: unknown) {
  const n = finite(value)
  return n !== null && Number.isSafeInteger(n) && n >= 0 ? n : null
}

async function congestion(lookup: StepLookup) {
  const steps = [
    { stepId: 'placement', stepLabel: 'Placement' },
    // Historical ledgers may have a separate differential-sizing map.
    { stepId: 'diff_opt', stepLabel: 'Diff opt' },
    { stepId: 'diff_sizing', stepLabel: 'Diff sizing' },
    { stepId: 'cts', stepLabel: 'CTS' },
  ]
  const available = await Promise.all(
    steps.map(({ stepId }) => successful(lookup, stepId)),
  )
  const maps = await Promise.all(
    available.map(async (step) => (step ? step.feature('map') : fields(null))),
  )
  const placementDb = (await available[0]?.feature('db')) ?? fields(null)
  const congestionByStep = maps.flatMap((map, index) => {
    if (!Object.keys(map).length) return []
    const overflow = fields(fields(map.Congestion).overflow)
    const max = fields(overflow.max)
    const avg = fields(overflow.top_average)
    const total = fields(overflow.total)
    return [
      {
        ...steps[index],
        overflowMaxH: finite(max.horizontal),
        overflowMaxV: finite(max.vertical),
        overflowMaxUnion: finite(max.union),
        overflowTopAvgH: finite(avg.horizontal),
        overflowTopAvgV: finite(avg.vertical),
        overflowTopAvgUnion: finite(avg.union),
        overflowTotalH: finite(total.horizontal),
        overflowTotalV: finite(total.vertical),
        overflowTotalUnion: finite(total.union),
        vhRatio: ratio(finite(total.vertical), finite(total.horizontal)),
      },
    ]
  })
  return { congestionByStep, placement: fields(maps[0].Wirelength), placementDb }
}

export async function readPhysicalRouting(
  lookup: StepLookup,
): Promise<EngineeringPhysicalRouting> {
  const [
    { id, db, routed, routing },
    { congestionByStep, placement, placementDb },
    filler,
  ] = await Promise.all([physicalDb(lookup), congestion(lookup), fillerSnapshot(lookup)])
  const dbu = wirelengthDivisor(
    placement,
    fields(placementDb['Design Layout']).design_dbu,
  )
  // Only the placement map is in DBU. iDB Nets, Layers and routing iterations are in µm.
  const placementLength = (raw: unknown) => {
    const n = finite(raw)
    return n !== null && n >= 0 ? ratio(n, dbu) : null
  }
  const placementHpwlUm = placementLength(placement.HPWL)
  const placementGrwlUm = placementLength(placement.GRWL)
  const nets = fields(routed ? db.Nets : null)
  const layers = fields(routed ? db.Layers : null)
  const status = fields(routing.stage_measured)
  const vr = fields('stage_measured' in routing && status.VR !== true ? null : routing.VR)
  const dr = rows('stage_measured' in routing && status.DR !== true ? null : routing.DR)
  const committed = count(routing.committed_dr_iter)
  const isUm = !('wirelength_unit' in routing) || routing.wirelength_unit === 'um'
  const routedTotalUm =
    finite(nets.wire_len) ?? (isUm ? finite(vr.total_wire_length) : null)
  const routedClockUm = finite(nets.wire_len_clock)
  const detourRatio = ratio(routedTotalUm, placementHpwlUm)
  const grRatio = ratio(placementGrwlUm, placementHpwlUm)
  return {
    available:
      id !== null ||
      !!filler ||
      congestionByStep.length > 0 ||
      dr.some((row) => count(row.iter) !== null) ||
      Object.keys(vr).length > 0,
    sourceStepId: id,
    ...(filler ? { fillerSnapshot: filler } : {}),
    committedDrIteration:
      committed !== null && dr.filter((row) => row.iter === committed).length === 1
        ? committed
        : null,
    area: area(db),
    fanout: fanout(fields(db.Pins)),
    congestionByStep,
    wirelength: {
      placementHpwlUm,
      placementFluteUm: placementLength(placement.FLUTE),
      placementGrwlUm,
      routedTotalUm,
      routedSignalUm: finite(nets.wire_len_signal),
      routedClockUm,
      clockWireRatioPct:
        percent(finite(nets.ratio_clock)) ?? percent(routedClockUm, routedTotalUm),
      detourRatio,
      grDetourPct: grRatio === null ? null : (grRatio - 1) * 100,
      drDetourPct: detourRatio === null ? null : (detourRatio - 1) * 100,
      totalVias: finite(nets.num_via) ?? finite(vr.total_via_num),
      totalPatches: finite(nets.num_patch) ?? finite(vr.total_patch_num),
      totalSegments: finite(nets.num_segment),
    },
    routingLayers: rows(layers.routing_layers).map((row) => ({
      layerName: label(row.layer_name) ?? '',
      layerOrder: finite(row.layer_order) ?? 0,
      wireLenUm: finite(row.wire_len),
      wireRatioPct: percent(finite(row.wire_ratio)),
      wireNum: finite(row.wire_num),
      patchNum: finite(row.patch_num),
    })),
    cutLayers: rows(layers.cut_layers).map((row) => ({
      layerName: label(row.layer_name) ?? '',
      layerOrder: finite(row.layer_order) ?? 0,
      viaNum: finite(row.via_num),
      viaRatioPct: percent(finite(row.via_ratio)),
    })),
    drConvergence: dr.flatMap((row) => {
      const iter = count(row.iter)
      return iter === null
        ? []
        : [
            {
              iter,
              violations: count(row.total_violation_num),
              wireLengthUm: isUm ? finite(row.total_wire_length) : null,
              viaCount: count(row.total_via_num),
              patchCount: count(row.total_patch_num),
            },
          ]
    }),
  }
}
