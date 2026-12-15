import type { EngineeringPhysicalRouting } from '@ecos-studio/shared'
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
    if (state && !/^(success|succeeded|completed|warning)$/i.test(state)) continue
    if (name === 'routing') routing = fields(data.routing)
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

async function congestion(lookup: StepLookup) {
  const steps = [
    { stepId: 'placement', stepLabel: 'Placement' },
    { stepId: 'diff_sizing', stepLabel: 'Diff sizing' },
    { stepId: 'cts', stepLabel: 'CTS' },
  ]
  const maps = await Promise.all(
    steps.map(({ stepId }) => lookup.step(stepId).feature('map')),
  )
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
  return { congestionByStep, placement: fields(maps[0].Wirelength) }
}

export async function readPhysicalRouting(
  lookup: StepLookup,
): Promise<EngineeringPhysicalRouting> {
  const [{ id, db, routed, routing }, { congestionByStep, placement }] =
    await Promise.all([physicalDb(lookup), congestion(lookup)])
  const dbu = finite(fields(db['Design Layout']).design_dbu)
  // Only the placement map is in DBU. iDB Nets, Layers and routing iterations are in µm.
  const placementHpwlUm = ratio(finite(placement.HPWL), dbu)
  const placementGrwlUm = ratio(finite(placement.GRWL), dbu)
  const nets = fields(routed ? db.Nets : null)
  const layers = fields(routed ? db.Layers : null)
  const vr = fields(routing.VR)
  const routedTotalUm = finite(nets.wire_len) ?? finite(vr.total_wire_length)
  const routedClockUm = finite(nets.wire_len_clock)
  const detourRatio = ratio(routedTotalUm, placementHpwlUm)
  const grRatio = ratio(placementGrwlUm, placementHpwlUm)
  return {
    available:
      id !== null || congestionByStep.length > 0 || Object.keys(routing).length > 0,
    sourceStepId: id,
    area: area(db),
    fanout: fanout(fields(db.Pins)),
    congestionByStep,
    wirelength: {
      placementHpwlUm,
      placementFluteUm: ratio(finite(placement.FLUTE), dbu),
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
      wireLenUm: finite(row.wire_len) ?? 0,
      wireRatioPct: percent(finite(row.wire_ratio)) ?? 0,
      wireNum: finite(row.wire_num) ?? 0,
      patchNum: finite(row.patch_num) ?? 0,
    })),
    cutLayers: rows(layers.cut_layers).map((row) => ({
      layerName: label(row.layer_name) ?? '',
      layerOrder: finite(row.layer_order) ?? 0,
      viaNum: finite(row.via_num) ?? 0,
      viaRatioPct: percent(finite(row.via_ratio)) ?? 0,
    })),
    drConvergence: rows(routing.DR).map((row) => ({
      iter: finite(row.iter) ?? 0,
      violations: finite(row.total_violation_num) ?? 0,
      wireLengthUm: finite(row.total_wire_length) ?? 0,
      viaCount: finite(row.total_via_num) ?? 0,
      patchCount: finite(row.total_patch_num) ?? 0,
    })),
  }
}
