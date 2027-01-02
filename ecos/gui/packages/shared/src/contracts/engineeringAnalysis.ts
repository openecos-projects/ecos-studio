export type EngineeringAnalysisDomain =
  | 'timing'
  | 'physical'
  | 'verification'
  | 'power'
  | 'all'

export interface EngineeringAnalysisRequest {
  workspacePath: string
  /** Omit to read all four domains. */
  domain?: EngineeringAnalysisDomain
}

export interface WorkspaceEngineeringAnalysisSnapshot {
  workspacePath: string
  timing?: EngineeringTimingEnrichment
  physical?: EngineeringPhysicalRouting
  verification?: EngineeringVerificationSummary
  power?: EngineeringPowerIntegrity
}

export interface EngineeringTimingSlack {
  wnsNs: number | null
  tnsNs: number | null
  nvp: number | null
}

export interface EngineeringSetupSlack extends EngineeringTimingSlack {
  frequencyMhz: number | null
}

export interface EngineeringTimingCorner {
  corner: string
  configuredRole: string | null
  processCorner: string | null
  temperatureC: number | null
  rcCorner: string | null
  setup: EngineeringSetupSlack
  hold: EngineeringTimingSlack
  pathGroups: Array<{
    name: string
    setup: EngineeringSetupSlack | null
    hold: EngineeringTimingSlack | null
  }>
}

export interface EngineeringTimingPathSummary {
  pathId: string
  corner: string
  analysisType: 'setup' | 'hold'
  pathGroup: string
  startPoint: string
  endPoint: string
  launchClock: string
  captureClock: string
  slackNs: number | null
  arrivalNs: number | null
  requiredNs: number | null
  cpprNs: number | null
  launchClockDelayNs: number | null
  captureClockDelayNs: number | null
  /** Capture network delay minus launch network delay. */
  clockSkewNs: number | null
  logicDepth: number
  cellDelayNs: number
  netDelayNs: number
  cellDelayPct: number | null
  netDelayPct: number | null
  topSlowStages: Array<{
    index: number
    kind: string
    pin: string
    instance: string
    cell: string
    transition: string
    delayNs: number
    arrivalNs: number | null
  }>
}

export interface EngineeringTimingEnrichment {
  available: boolean
  stepId: string | null
  /** STA execution coverage, independent of the number of extracted SPEFs. */
  loadedCorners: string[]
  missingCorners: string[]
  targetFrequencyMhz: number | null
  minimumFrequencyMhz: number | null
  minimumFrequencyCorner: string | null
  drv: {
    status: 'pass' | 'blocked' | 'warning' | 'unknown'
    maxTransitionViolations: number | null
    maxCapacitanceViolations: number | null
    maxFanoutViolations: number | null
  }
  corners: EngineeringTimingCorner[]
  /** Up to 100 paths per executed corner, worst slack first. */
  pathsByCorner: Record<string, EngineeringTimingPathSummary[]>
  cts: {
    available: boolean
    /** True when a CTS geometry manifest or materializable DEF is present for Chip Viewer. */
    layoutAvailable?: boolean
    bufferNum: number | null
    bufferArea: number | null
    maxLevel: number | null
    minBufferDepth: number | null
    maxBufferDepth: number | null
    /** Total clock network length in µm. */
    totalClockWirelength: number | null
    /** Longest clock net in µm. */
    maxClockWirelength: number | null
    worstSkewNs: number | null
    worstLatencyNs: number | null
    targetUnmetCount: number | null
    /** Clock-domain instance count from cts.db.json / qor_metrics.json (PlaceOpt). */
    clockCellCount?: number | null
    /** Clock-domain cell area (µm²) from cts.db.json / qor_metrics.json. */
    clockCellArea?: number | null
    /** PlaceOpt CTS internal timing estimates (ns) when available. */
    setupWnsNs?: number | null
    setupTnsNs?: number | null
    holdWnsNs?: number | null
    holdTnsNs?: number | null
    clocks: Array<{
      clock: string
      sinkCount: number
      targetSkewNs: number | null
      initialSkewNs: number | null
      optimizedSkewNs: number | null
      minLatencyNs: number | null
      meanLatencyNs: number | null
      maxLatencyNs: number | null
      targetMet: boolean | null
    }>
  }
}

export interface EngineeringPhysicalRouting {
  fillerSnapshot?: { stepId: string; area: EngineeringPhysicalRouting['area'] }
  committedDrIteration?: number | null
  available: boolean
  sourceStepId: string | null
  area: {
    dieAreaUm2: number | null
    dieWidthUm: number | null
    dieHeightUm: number | null
    coreAreaUm2: number | null
    coreWidthUm: number | null
    coreHeightUm: number | null
    coreUtilizationPct: number | null
    dieUtilizationPct: number | null
    effectiveStdCellUtilizationPct: number | null
    corePhysicalOccupancyPct: number | null
    diePhysicalOccupancyPct: number | null
    totalInstances: number | null
    totalNets: number | null
    ioPins: number | null
    macroCount: number | null
    macroAreaUm2: number | null
    macroAreaPctOfCore: number | null
    logicCount: number | null
    logicAreaUm2: number | null
    logicAreaPctOfCore: number | null
    /** iDB already includes these clock instances in logic. */
    clockSubsetCount: number | null
    clockSubsetAreaUm2: number | null
    clockSubsetAreaPctOfTotal: number | null
  }
  fanout: {
    maxFanout: number | null
    distribution: Array<{
      /** Inclusive lower bound. The overflow bucket starts at maxFanout + 1. */
      pinCount: number
      netCount: number
      netRatioPct: number
      instCount: number
      instRatioPct: number
    }>
  }
  wirelength: {
    placementHpwlUm: number | null
    placementFluteUm: number | null
    placementGrwlUm: number | null
    routedTotalUm: number | null
    routedSignalUm: number | null
    routedClockUm: number | null
    clockWireRatioPct: number | null
    /** Routed length divided by placement HPWL. */
    detourRatio: number | null
    /** Global and detailed routing excess over placement HPWL, in percent. */
    grDetourPct: number | null
    drDetourPct: number | null
    totalVias: number | null
    totalPatches: number | null
    totalSegments: number | null
  }
  congestionByStep: Array<{
    stepId: string
    stepLabel: string
    overflowMaxH: number | null
    overflowMaxV: number | null
    overflowMaxUnion: number | null
    overflowTopAvgH: number | null
    overflowTopAvgV: number | null
    overflowTopAvgUnion: number | null
    overflowTotalH: number | null
    overflowTotalV: number | null
    overflowTotalUnion: number | null
    vhRatio: number | null
  }>
  routingLayers: Array<{
    layerName: string
    layerOrder: number
    wireLenUm: number | null
    wireRatioPct: number | null
    wireNum: number | null
    patchNum: number | null
  }>
  cutLayers: Array<{
    layerName: string
    layerOrder: number
    viaNum: number | null
    viaRatioPct: number | null
  }>
  drConvergence: Array<{
    iter: number
    violations: number | null
    wireLengthUm: number | null
    viaCount: number | null
    patchCount: number | null
  }>
}

/** Mixed records use legacy_report when a report supplied missing detail. */
type AnalysisSource = 'step_json' | 'legacy_report' | 'none'
type BoundingBoxUm = [number, number, number, number]

interface VerificationRun {
  available: boolean
  stepId: string | null
  runState: string | null
  violationsTruncated: boolean
}

export interface EngineeringVerificationSummary {
  drc: VerificationRun & {
    /** A missing or conflicting total is not a clean check. */
    totalViolations: number | null
    ruleCount: number
    layerCount: number
    rules: string[]
    layers: string[]
    /** Rule → layer → violation count. */
    matrix: Record<string, Record<string, number>>
    violations: Array<{
      id: number
      rule: string
      layer: string
      nets: string[]
      insts: string[]
      bboxUm: BoundingBoxUm | null
    }>
  }
  lvs: VerificationRun & {
    violationCount: number | null
    entities: Array<{ entity: string; netlist: number; def: number; difference: number }>
    connectivity: Array<{
      name: string
      total: number
      open: number
      openPct: number
      short: number
      shortPct: number
      connected: number
      connectedPct: number
    }>
    nonRoutingSupplyTotal: number | null
    nonRoutingSupplyByPin: Record<string, number>
    violationSummary: Record<string, number>
    violations: Array<{
      type: string
      net: string
      detail: string
      bboxUm: BoundingBoxUm | null
    }>
  }
  antenna: VerificationRun & {
    violationCount: number | null
    signalNetCount: number | null
    pinsWithGateArea: number | null
    pinsMissingAntennaInfo: number | null
    skippedSegments: number | null
    conductorsOutOfRange: number | null
    partialAreasDropped: number | null
    componentsWithoutGate: number | null
    distribution: Record<string, number>
    violations: Array<{
      rule: string
      layer: string
      net: string
      ratio: number | null
      limit: number | null
      bboxUm: BoundingBoxUm | null
    }>
  }
  lec: {
    available: boolean
    stepId: string | null
    status: 'proven' | 'failed' | 'incomplete' | 'not-run'
    proven: boolean
    verdict: string | null
    satResult: string | null
    goldenKind: string | null
    goldenVerilog: string | null
    gateVerilog: string | null
    piCountGolden: number | null
    piCountGate: number | null
    poCountGolden: number | null
    poCountGate: number | null
    commonInputs: number | null
    diff0Inputs: number | null
    diff1Inputs: number | null
    commonOutputs: number | null
    diff0Outputs: number | null
    diff1Outputs: number | null
    statusMessage: string | null
    reportExcerpt: string[]
    sourceKind: AnalysisSource
  }
}

export interface EngineeringPowerIntegrity {
  power: {
    available: boolean
    stepId: string | null
    operatingVoltageV: number | null
    internalUw: number | null
    switchingUw: number | null
    dynamicUw: number | null
    leakageUw: number | null
    totalUw: number | null
    dynamicPct: number | null
    leakagePct: number | null
    groups: Array<{
      group: string
      internalUw: number
      switchingUw: number
      leakageUw: number
      totalUw: number
      percent: number
      attrs: string
    }>
    sourceKind: AnalysisSource
  }
  rcx: {
    available: boolean
    stepId: string | null
    spefFileCount: number | null
    expectedCornerCount: number | null
    missingCornerCount: number | null
    worstTotalCapFf: number | null
    worstCouplingCapFf: number | null
    worstTotalResOhm: number | null
    corners: Array<{
      corner: string
      netCount: number
      groundCapFf: number
      couplingCapFf: number
      couplingRatioPct: number | null
      totalCapFf: number
      totalResOhm: number
      usedBySta: boolean
    }>
  }
  emir: {
    available: boolean
    stepId: string | null
    irDropRatio: number | null
    vddWorstDropRatio?: number | null
    vssWorstBounceRatio?: number | null
    emViolationCount: number | null
    technologyIsSynthetic: boolean
    exploratory: boolean
    supplyCoverage: {
      allowUnmappedPgPins: boolean
      totalExplicitSupplyPowerW: number | null
      powerSideAnalyzedW: number | null
      incompleteSupplyPowerW: number | null
      coveragePercent: number | null
      unmappedPowerCurrentA: number | null
      unmappedGroundCurrentA: number | null
      suppliesWithoutBothContacts: number | null
    } | null
    emSummary: {
      applicable: number
      evaluated: number
      noRule: number
      invalidInput: number
      excluded: number
      violations: number
      coveragePercent: number
      thresholdPercent: number
    } | null
    topIrHotspots: Array<{
      voltageV: number
      idealVoltageV: number
      dropMv: number
      dropPercent: number | null
      net: string
      xUm: number
      yUm: number
      layer: string
    }>
    topEmHotspots: Array<{
      kind: 'wire' | 'via'
      layer: string
      emRatioPercent: number
      currentA: number
      net: string
      widthUm: number | null
      x1Um: number
      y1Um: number
      x2Um: number | null
      y2Um: number | null
    }>
    sourceKind: AnalysisSource
  }
}
