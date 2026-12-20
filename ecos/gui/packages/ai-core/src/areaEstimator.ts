import {
  areaFingerprintMatches,
  DEFAULT_RESOLVED_AGENT_PRIORS,
  type ResolvedAgentPriors,
  type AreaEstimatorV1Prior,
} from './agentPriors.js'
import type { EccAreaMeasurementV1, EccPdkInspectV1 } from './areaMeasurement.js'

type ScenarioName = 'compact' | 'recommended' | 'headroom'
type Macro = { widthUm: number; heightUm: number; count: number }
export interface PhysicalAreaEstimateInput {
  measurement: EccAreaMeasurementV1
  pdkGeometry?: EccPdkInspectV1
  targetProfile: 'mpc-frame' | 'mpw' | 'free'
  aspectRatio?: number
  targetFrequencyMhz?: number | null
  holdMarginNs?: number | null
  cellPaddingSites?: number | null
  signalIoCount?: number | null
  /** Explicit floorplan.core_util fraction, independent of scenario utilization. */
  targetCoreUtilization?: number | null
  /** Studio's ICS55 floorplan option accepts fractions down to 1%. */
  targetCoreUtil?: number
  overrideUtilizations?: Partial<Record<ScenarioName, number>>
  hypotheticalMacros?: (Macro & { name: string })[]
  scenarioMode?: 'measured_baseline' | 'fixed_mapping_projection'
  synthesisStrategy?: string
  priors?: ResolvedAgentPriors
}
export type EvidenceLevel =
  | 'measured_geometry'
  | 'calibrated'
  | 'limited_evidence'
  | 'out_of_distribution'
  | 'incomplete'
export type ImplementationFeasibility =
  | 'unassessed'
  | 'elevated_risk'
  | 'probe_recommended'
  | 'probe_failed'
  | 'probe_passed'
  | 'signoff_verified'
type RiskLevel = 'low' | 'moderate' | 'high' | 'critical' | 'not_applicable'
const risk = (level: RiskLevel, evidence: string) => ({ level, evidence })
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
const box = (widthUm: number, heightUm: number) => ({
  widthUm,
  heightUm,
  areaUm2: widthUm * heightUm,
})
const snap = (x: number, grid: number) => Math.ceil(x / grid) * grid
const defaults = DEFAULT_RESOLVED_AGENT_PRIORS.areaEstimatorV1

// Tier 0 has only a gate-count proxy. Never manufacture a synthesis snapshot for it.
export function estimateGateArea(cells: number, util: number) {
  return Math.round((cells * defaults.nand2RefUm2) / util)
}
export function mappingUtilization(value: number) {
  return value > 1.5 ? value / 100 : value
}
export function minimumRowArea(demand: number, u: number, r: number, p = defaults) {
  const q = p.tapCellWidthUm / p.tapDistanceUm
  const b =
    (2 * p.sideEndcapWidthUm) / Math.sqrt(r) + 2 * p.boundaryCapHeightUm * Math.sqrt(r)
  return ((b + Math.sqrt(b * b + (4 * (1 - q) * demand) / u)) / (2 * (1 - q))) ** 2
}

// First-fit shelves, fixed orientations. Batch identical masters to bound work for large inventories.
export function macrosFit(macros: Macro[], width: number, height: number, halo = 3) {
  let x = 0,
    y = 0,
    rowHeight = 0
  for (const m of [...macros].sort((a, b) => b.heightUm - a.heightUm)) {
    const w = m.widthUm + 2 * halo,
      h = m.heightUm + 2 * halo
    const perRow = Math.floor(width / w)
    if (!perRow) return false
    const first = Math.min(m.count, Math.floor((width - x) / w))
    if (first) {
      x += first * w
      rowHeight = Math.max(rowHeight, h)
    }
    const left = m.count - first
    if (left) {
      const rows = Math.ceil(left / perRow)
      y += rowHeight + (rows - 1) * h
      rowHeight = h
      x = (left % perRow || perRow) * w
    }
    if (y + rowHeight > height) return false
  }
  return true
}
function demand(input: PhysicalAreaEstimateInput, p: AreaEstimatorV1Prior) {
  const { measurement: m } = input
  const aFastSyn = m.mappedStdCellAreaUm2,
    aProdSyn = aFastSyn * p.mappingBiasKMap
  const roots = new Set([...m.clocks.declaredClocks, ...m.clocks.inferredClocks]).size
  const frequency = input.targetFrequencyMhz ?? m.clocks.assumedFrequencyMhz
  const tightness = (frequency * (m.timing.abcDelayPs ?? 0)) / 1e6
  // Planning coefficients, in µm². MPC66's 132 outputs include the ordinary output allowance.
  const ctsAreaUm2 =
    !aFastSyn || m.clocks.confirmedClockless
      ? 0
      : Math.max(1, roots) * 7.2 + 0.18 * m.clocks.clockSinkCount
  const margin = Math.max(0, input.holdMarginNs ?? 0.1)
  const holdRepairAreaUm2 = aFastSyn
    ? m.breakdown.ffCount * (0.09 + (0.54 * margin) / (margin + 0.1))
    : 0
  const outputs = Math.max(
    input.targetProfile === 'mpc-frame' ? 132 : 0,
    m.ports.outputBits + m.ports.inoutBits,
  )
  const boundaryPortBufferAreaUm2 = aFastSyn ? outputs * 1.08 : 0
  const placementAndElectricalRepairUm2 =
    aProdSyn * (0.08 + 0.12 * clamp(tightness - 0.8, 0, 1))
  const dPlaceUm2 = aProdSyn + boundaryPortBufferAreaUm2
  const dEndUm2 =
    dPlaceUm2 + ctsAreaUm2 + holdRepairAreaUm2 + placementAndElectricalRepairUm2
  return {
    aFastSyn,
    aProdSyn,
    ctsAreaUm2,
    holdRepairAreaUm2,
    boundaryPortBufferAreaUm2,
    placementAndElectricalRepairUm2,
    dPlaceUm2,
    dEndUm2,
    tightness,
  }
}
function plan(
  input: PhysicalAreaEstimateInput,
  p: AreaEstimatorV1Prior,
  d: ReturnType<typeof demand>,
  macros: Macro[],
  name: ScenarioName,
) {
  const { measurement: m, pdkGeometry: g, targetProfile } = input
  const r = clamp(input.aspectRatio ?? 1, 0.25, 4)
  const override = input.overrideUtilizations?.[name]
  const u = clamp(
    mappingUtilization(
      override ?? { compact: 0.82, recommended: 0.7, headroom: 0.58 }[name],
    ),
    0.1,
    1,
  )
  const halo = g?.macroPlacementHaloUm ?? 3
  const macroAreaWithHaloUm2 = macros.reduce(
    (a, b) => a + (b.widthUm + 2 * halo) * (b.heightUm + 2 * halo) * b.count,
    0,
  )
  const macroArea = macros.reduce((a, b) => a + b.widthUm * b.heightUm * b.count, 0)
  const requestedPaddingUm2 =
    m.mappedStdCellCount *
    p.paddingPerCellUm2 *
    Math.max(0, Math.floor(input.cellPaddingSites ?? p.cellPaddingSitesDefault))
  const { dPlaceUm2: place, dEndUm2: end } = d
  // Test the padded density on the requested placement grid before solving for the extra space.
  const budget = Math.max(place, end) / u
  const eEffUm2 =
    place + requestedPaddingUm2 <= budget * p.paddingTwoSidedMax
      ? requestedPaddingUm2
      : place + requestedPaddingUm2 / 2 <= budget * p.paddingOneSidedMax
        ? requestedPaddingUm2 / 2
        : 0
  const f = Math.max(place + eEffUm2, end)
  const seed = macros.length ? macroAreaWithHaloUm2 + f / u : minimumRowArea(f, u, r, p)
  const sw = p.siteWidthUm,
    sh = p.siteHeightUm
  const fragmentation = macros.length ? 0.9 : 1
  function capacity(scale: number) {
    const w = snap(Math.sqrt(seed * r) * scale, sw),
      h = Math.max(4 * sh, snap(Math.sqrt(seed / r) * scale, sh))
    const coreBbox = box(w, h)
    const rowAreaUm2 = coreBbox.areaUm2 - macroAreaWithHaloUm2
    const rows = Math.round(h / sh) - 2
    const caps = 2 * w * p.boundaryCapHeightUm + 2 * rows * sh * p.sideEndcapWidthUm
    const taps =
      Math.ceil(Math.max(0, w - 2 * p.sideEndcapWidthUm) / p.tapDistanceUm) *
      rows *
      p.tapCellWidthUm *
      sh
    const physicalAuxTapEndcapUm2 = end ? caps + taps : 0
    const available = rowAreaUm2 - physicalAuxTapEndcapUm2
    return {
      coreBbox,
      rowAreaUm2,
      physicalAuxTapEndcapUm2,
      available,
      fits: available * fragmentation * u >= f && macrosFit(macros, w, h, halo),
    }
  }
  let low = 1,
    high = 1
  while (!capacity(high).fits && high < 1e9) high *= 2
  for (let i = 0; i < 36 && low < high; i++) {
    const mid = (low + high) / 2
    if (capacity(mid).fits) high = mid
    else low = mid
  }
  const { coreBbox, rowAreaUm2, physicalAuxTapEndcapUm2, available, fits } =
    capacity(high)
  if (!fits) throw new RangeError('Infeasible geometry')
  const margin =
    targetProfile === 'mpw'
      ? (g?.ioDieMarginUm ?? 140)
      : targetProfile === 'mpc-frame' || macros.length
        ? (g?.macroDieMarginUm ?? 2)
        : 0
  const die = box(coreBbox.widthUm + 2 * margin, coreBbox.heightUm + 2 * margin)
  const recommendedCoreUtil = (d.aProdSyn + macroArea) / coreBbox.areaUm2
  const overrideReasons: string[] = []
  if (override != null) overrideReasons.push('user_utilization')
  if (macros.length) overrideReasons.push('macro_packing')
  if (eEffUm2 < requestedPaddingUm2) overrideReasons.push('adaptive_padding')
  const routingHaloFits = macrosFit(
    macros,
    coreBbox.widthUm,
    coreBbox.heightUm,
    halo + (g?.macroRoutingHaloUm ?? 3),
  )
  return {
    name,
    coreBbox,
    implementationDieBbox: die,
    submittedLayoutBbox: { ...die },
    billableBbox: null as ReturnType<typeof box> | null,
    billingBasis: 'unknown' as string,
    sealRingTreatment: 'unknown' as string,
    rowAreaUm2,
    requestedPaddingUm2,
    eEffUm2,
    routingHaloFits,
    targetUtilization: u,
    uOccupied: end ? (end + physicalAuxTapEndcapUm2) / rowAreaUm2 : 0,
    uMovable: end ? end / available : 0,
    uPlacementPadded: end ? (place + eEffUm2) / available : 0,
    recommendedCoreUtil,
    appliedCoreUtil: recommendedCoreUtil,
    overrideReasons,
    waterfall: {
      measuredFastSynUm2: d.aFastSyn,
      mappingBiasDeltaUm2: d.aProdSyn - d.aFastSyn,
      ctsUm2: d.ctsAreaUm2,
      holdRepairUm2: d.holdRepairAreaUm2,
      boundaryBufferUm2: d.boundaryPortBufferAreaUm2,
      placementAndElectricalUm2: d.placementAndElectricalRepairUm2,
      physicalAuxTapEndcapUm2,
      macroAreaWithHaloUm2,
      routingAndMarginSlackUm2: available - end,
      ioRingAndMarginUm2: die.areaUm2 - coreBbox.areaUm2,
      totalDieAreaUm2: die.areaUm2,
    },
  }
}

interface FloorplanDiagnostics {
  configuredFloorplan?: {
    targetCoreUtil: number
    coreAreaUm2: number
    dieAreaUm2: number
  }
  configuredFloorplanReference?: {
    targetCoreUtilization: number
    coreAreaUm2: number
    dieAreaUm2: number
    marginPerSideUm: number
  }
}

// Unsnapped, macro-free floorplan diagnostic. The four ICS55 9T benchmarks
// used DELAY 4 mapped areas, without the capacity planner's mapping bias.
function configuredFloorplan(
  input: PhysicalAreaEstimateInput,
  hardMacroCount: number,
): FloorplanDiagnostics {
  const { targetCoreUtil, targetCoreUtilization, measurement } = input
  if (input.targetProfile !== 'free' || hardMacroCount > 0) return {}
  const utilization = targetCoreUtilization ?? targetCoreUtil
  if (utilization == null) return {}
  const studio = targetCoreUtilization == null
  if (studio) {
    if (
      measurement.provenance.pdkId.toLowerCase() !== 'ics55' ||
      !(utilization > 0 && utilization <= 1)
    )
      return {}
  } else {
    if (
      measurement.macroInventory.some(
        (item) => item.category === 'io_pad' && item.count > 0,
      )
    )
      return {}
    if (!(utilization >= 0.1 && utilization <= 1))
      throw new RangeError('Target core utilization must be between 0.1 and 1')
  }
  const coreAreaUm2 = measurement.mappedStdCellAreaUm2 / utilization
  const ratio = clamp(input.aspectRatio ?? 1, 0.25, 4)
  const marginPerSideUm = 2
  const dieAreaUm2 =
    (Math.sqrt(coreAreaUm2 * ratio) + 2 * marginPerSideUm) *
    (Math.sqrt(coreAreaUm2 / ratio) + 2 * marginPerSideUm)
  return studio
    ? { configuredFloorplan: { targetCoreUtil: utilization, coreAreaUm2, dieAreaUm2 } }
    : {
        configuredFloorplanReference: {
          targetCoreUtilization: utilization,
          coreAreaUm2,
          dieAreaUm2,
          marginPerSideUm,
        },
      }
}

export function estimatePhysicalImplementation(input: PhysicalAreaEstimateInput) {
  const { measurement: m, pdkGeometry: g } = input
  const prior = input.priors?.areaEstimatorV1 ?? defaults
  const p = { ...prior, ...g }
  const mismatch =
    prior.fingerprintMatch === 'mismatched' ||
    !areaFingerprintMatches(prior, m.provenance) ||
    input.priors?.matchLevel === 'mismatched' ||
    Boolean(
      g &&
      (g.libraryDigest !== m.provenance.libraryDigest ||
        g.pdkDigest !== m.provenance.pdkDigest),
    )
  const projection =
    input.scenarioMode === 'fixed_mapping_projection' ||
    Boolean(input.hypotheticalMacros?.length) ||
    (input.targetFrequencyMhz != null &&
      input.targetFrequencyMhz !== m.clocks.assumedFrequencyMhz) ||
    (input.synthesisStrategy != null && input.synthesisStrategy !== m.synthesisStrategy)
  const warnings = [...m.warnings]
  if (mismatch) warnings.push('PDK/library fingerprint mismatch')
  const base = {
    knownMappedAreaUm2: m.mappedStdCellAreaUm2,
    inferredMemories: m.inferredMemories,
    warnings,
    fingerprintMatch: mismatch ? ('mismatched' as const) : ('matched' as const),
    scenarioMode: projection
      ? ('fixed_mapping_projection' as const)
      : ('measured_baseline' as const),
    requiresResynthesisForVerification: projection,
  }
  const blocked = (
    estimateStatus: 'incomplete' | 'unmapped_memory' | 'empty_design',
    reasonCode: string,
  ) => ({
    ...base,
    estimateStatus,
    reasonCode,
    evidenceLevel: 'incomplete' as const,
    implementationFeasibility: 'unassessed' as const,
    scenarios: null,
    dieAreaUm2: null,
    riskMatrix: null,
  })
  if (m.status === 'unmapped_memory') {
    for (const mem of m.inferredMemories)
      warnings.push(
        mem.name +
          ' · SRAM 需核对 ' +
          mem.readPorts +
          'R/' +
          mem.writePorts +
          'W · ' +
          (mem.syncRead ? '同步读' : '异步读不能直接替换同步 SRAM') +
          (mem.hasWriteMask == null
            ? ' · 写掩码未知，需核对'
            : mem.hasWriteMask
              ? ' · 需写掩码支持'
              : ' · 无写掩码'),
      )
    return blocked('unmapped_memory', 'MEMORY_EXPANSION_LIMIT')
  }
  if (
    m.status === 'unresolved_blackbox' ||
    m.unresolvedInstances.some((u) => u.category === 'unknown_cell')
  )
    return blocked('incomplete', 'UNRESOLVED_MACRO_GEOMETRY')
  if (m.status !== 'complete' || m.unresolvedInstances.length)
    return blocked('incomplete', 'INCOMPLETE_MAPPING')
  const macros: Macro[] = [
    ...m.macroInventory.filter((i) => i.category === 'macro'),
    ...(input.hypotheticalMacros ?? []),
  ]
  const hardMacroCount = macros.reduce((n, b) => n + b.count, 0)
  if (!m.mappedStdCellAreaUm2 && !hardMacroCount)
    return blocked('empty_design', 'EMPTY_DESIGN')
  if (m.mappedStdCellAreaUm2 > 0 && m.mappedStdCellAreaUm2 < 1500)
    warnings.push(
      '小模块（映射标准单元面积 < 1500 µm²）的边界、Tap、Endcap 和布线固定开销占比高于中型模块，实际 Die 面积可能达到映射面积的约 3 倍或更高。' +
        (m.provenance.pdkId.toLowerCase() === 'ics55'
          ? 'ICS55 9T gcd 签核 Core 约为映射面积的 3×，仅供参考。'
          : ''),
    )
  const floorplan = configuredFloorplan(input, hardMacroCount)
  const d = demand(input, p)
  const scenario = (name: ScenarioName) => plan(input, p, d, macros, name)
  const scenarios = {
    compact: scenario('compact'),
    recommended: scenario('recommended'),
    headroom: scenario('headroom'),
  }
  const rec = scenarios.recommended
  const ratio = rec.waterfall.macroAreaWithHaloUm2 / rec.coreBbox.areaUm2
  const macroProbe = hardMacroCount > 1 || ratio > 0.4 || !rec.routingHaloFits
  if (macroProbe) warnings.push('建议进行 Tier 2 Floorplan Probe，核对硬宏通道及行碎片')
  const ioMappingRequired = input.targetProfile === 'mpw' && input.signalIoCount == null
  const die = rec.implementationDieBbox
  // Necessary perimeter bound only. ECC remains authoritative for power groups and package pitch.
  const padUpperBound = [die.widthUm, die.heightUm].reduce(
    (n, side) =>
      n +
      2 *
        Math.floor(
          Math.max(0, side - 2 * (g?.cornerWidthUm ?? 119.5)) /
            (g?.signalPadWidthUm ?? 30),
        ),
    0,
  )
  if (ioMappingRequired)
    warnings.push('io_mapping_required · RTL 总线位数不能替代封装引脚映射')
  const s = m.structureFeatures
  const tight =
    d.tightness >= 1.25 ||
    (input.targetFrequencyMhz ?? 0) >= 1.25 * m.clocks.assumedFrequencyMhz
  if (tight) warnings.push('目标频率偏紧，需 STA 验证')
  const riskMatrix = {
    placementCapacity: risk(
      rec.uPlacementPadded > 0.85
        ? 'high'
        : rec.uPlacementPadded > 0.7
          ? 'moderate'
          : 'low',
      'U padded ' + rec.uPlacementPadded.toFixed(3),
    ),
    globalRouting: risk(
      s.fanoutP95 > 12 ||
        s.highFanoutNetCount > 32 ||
        s.muxCellCount > m.mappedStdCellCount * 0.2
        ? 'high'
        : 'moderate',
      'P95 ' +
        s.fanoutP95 +
        ' · 高扇出 ' +
        s.highFanoutNetCount +
        ' · MUX ' +
        s.muxCellCount +
        ' · ' +
        p.routingLayers.join('/'),
    ),
    pinAccessibility: risk(
      s.logicPinDensityPerUm2 == null
        ? 'not_applicable'
        : s.logicPinDensityPerUm2 > 1.5
          ? 'high'
          : 'low',
      'pins/µm² ' + (s.logicPinDensityPerUm2?.toFixed(3) ?? '—'),
    ),
    timingClosure: risk(
      tight ? 'high' : m.timing.abcDelayPs == null ? 'not_applicable' : 'moderate',
      'ABC ' + (m.timing.abcDelayPs ?? '—') + ' ps · 非 STA',
    ),
    holdBloat: risk(
      !m.breakdown.ffCount
        ? 'not_applicable'
        : d.holdRepairAreaUm2 > d.aProdSyn * 0.05
          ? 'high'
          : 'low',
      m.breakdown.ffCount + ' FF · ' + d.holdRepairAreaUm2.toFixed(2) + ' µm²',
    ),
    macroPacking: risk(
      !hardMacroCount ? 'not_applicable' : macroProbe ? 'high' : 'moderate',
      hardMacroCount +
        ' macros · ' +
        ratio.toFixed(3) +
        ' core · routing halo ' +
        rec.routingHaloFits,
    ),
    ioRing: risk(
      input.targetProfile !== 'mpw'
        ? 'not_applicable'
        : ioMappingRequired
          ? 'high'
          : (input.signalIoCount ?? 0) > padUpperBound
            ? 'critical'
            : 'moderate',
      m.ports.totalPortBits +
        ' RTL bits · IO ' +
        (input.signalIoCount ?? '未映射') +
        ' · 上限 ' +
        padUpperBound,
    ),
  }
  if (m.mappedStdCellCount > p.supportedMaxCells)
    warnings.push('Cell count exceeds calibration range')
  const evidenceLevel: EvidenceLevel =
    mismatch || m.mappedStdCellCount > p.supportedMaxCells
      ? 'out_of_distribution'
      : p.evidenceMode
  const implementationFeasibility: ImplementationFeasibility = macroProbe
    ? 'probe_recommended'
    : Object.values(riskMatrix).some((r) => ['critical', 'high'].includes(r.level))
      ? 'elevated_risk'
      : 'unassessed'
  return {
    ...base,
    ...d,
    estimateStatus: 'complete' as const,
    reasonCode: null,
    hardMacroCount,
    scenarios,
    ...floorplan,
    ioMappingRequired,
    dieAreaUm2: die.areaUm2,
    riskMatrix,
    macroPackingRisk: riskMatrix.macroPacking,
    evidenceLevel,
    implementationFeasibility,
  }
}
export type PhysicalAreaEstimate = ReturnType<typeof estimatePhysicalImplementation>
