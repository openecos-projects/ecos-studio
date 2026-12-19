export interface EccPdkInspectV1 {
  siteWidthUm: number
  siteHeightUm: number
  tapDistanceUm: number
  tapCellWidthUm: number
  sideEndcapWidthUm: number
  boundaryCapHeightUm: number
  macroPlacementHaloUm: number
  macroRoutingHaloUm: number
  macroDieMarginUm: number
  ioDieMarginUm: number
  cornerWidthUm: number
  signalPadWidthUm: number
  routingLayers: Array<string>
  nand2ReferenceMaster: string
  nand2ReferenceAreaUm2: number
  pdkDigest: string
  libraryDigest: string
}
export interface EccAreaMeasurementV1 {
  schemaVersion: 'ecc-area-measurement-v1'
  profileId: 'fast-estimate-v1' | 'fast-timing-v1' | 'timing-opt-v1'
  synthesisStrategy: 'BALANCE 0' | 'DELAY 1' | 'DELAY 4'
  inputDigest: string
  status:
    | 'complete'
    | 'partial'
    | 'unmapped_memory'
    | 'unresolved_blackbox'
    | 'failed'
    | 'resource_limit'
  mappedStdCellAreaUm2: number
  mappedStdCellCount: number
  gateEquivalentNand2: number
  nand2ReferenceMaster: string
  nand2ReferenceAreaUm2: number
  libertyLefReconciliationPct: number | null
  breakdown: {
    combCount: number
    combAreaUm2: number
    ffCount: number
    ffAreaUm2: number
    latchCount: number
    latchAreaUm2: number
    clockGateCount: number
    clockGateAreaUm2: number
    bufferInvCount: number
    bufferInvAreaUm2: number
    tieCount: number
    tieAreaUm2: number
  }
  vtAreaBreakdown: {
    svtUm2: number
    lvtUm2: number
    hvtUm2: number
    otherUm2: number
  }
  macroInventory: Array<{
    master: string
    count: number
    category: 'macro' | 'io_pad' | 'physical_only'
    widthUm: number
    heightUm: number
    areaUm2: number
    libertyAreaUm2: number | null
    source: 'lef_and_liberty' | 'lef_only'
  }>
  unresolvedInstances: Array<{
    master: string
    count: number
    category: 'unknown_cell' | 'generic_yosys'
  }>
  topModule: string
  inferredMemories: Array<{
    name: string
    module: string
    depth: number
    width: number
    totalBits: number
    kibit: number
    readPorts: number
    writePorts: number
    syncRead: boolean
    hasWriteMask: boolean | null
    estimatedDffLowerBoundUm2: number | null
  }>
  ports: {
    totalPortBits: number
    inputBits: number
    outputBits: number
    inoutBits: number
    portCount: number
  }
  clocks: {
    declaredClocks: Array<string>
    inferredClocks: Array<string>
    confirmedClockless: boolean
    clockSinkCount: number
    assumedFrequencyMhz: number
    frequencyAssumed: boolean
  }
  timing: {
    method: 'abc_mapping_proxy'
    staAvailable: false
    abcDelayPs: number | null
    setupWnsNs: null
    holdWnsNs: null
    verifiedFmaxMhz: null
  }
  structureFeatures: {
    netCount: number
    wireCount: number
    fanoutP50: number
    fanoutP95: number
    fanoutMax: number
    highFanoutNetCount: number
    logicPinDensityPerUm2: number | null
    muxCellCount: number
    xorCellCount: number
  }
  warnings: Array<string>
  provenance: {
    eccVersion: string
    eccCommit: string | null
    yosysVersion: string
    pdkId: string
    pdkVersion: string
    pdkDigest: string
    libraryDigest: string
    synthesisProfileDigest: string
  }
  resourceUsage: {
    wallMs: number
    peakRssMb: number
  }
}
