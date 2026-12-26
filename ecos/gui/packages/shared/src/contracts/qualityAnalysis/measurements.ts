import {
  byMetric,
  choice,
  count,
  digest,
  finite,
  flag,
  invalid,
  list,
  maybeCount,
  maybeNumber,
  maybeNonnegative,
  maybeText,
  nullable,
  project,
  strings,
  text,
  unit,
  type Decoder,
} from './fields.ts'

const side = project({
  wnsNs: maybeNumber,
  wnsCorner: maybeText,
  tnsNs: maybeNumber,
  tnsCorner: maybeText,
  nvp: maybeCount,
})

const drv = {
  transition: maybeCount,
  capacitance: maybeCount,
  fanout: maybeCount,
}

const pathGroup = {
  analysisType: choice('setup', 'hold'),
  pathGroup: text,
  launchClock: text,
  captureClock: text,
}

const path = project({
  ...pathGroup,
  id: text,
  corner: text,
  checkType: text,
  startPoint: text,
  endPoint: text,
  kind: choice('input', 'output', 'io', 'internal', 'unknown'),
  slackNs: finite,
  arrivalNs: maybeNumber,
  requiredNs: maybeNumber,
  cpprNs: maybeNumber,
  clockDeltaNs: maybeNumber,
  cellDelayNs: maybeNumber,
  netDelayNs: maybeNumber,
  dominantStage: nullable(
    project({
      kind: text,
      instance: maybeText,
      pin: maybeText,
      cell: maybeText,
      delayNs: finite,
    }),
  ),
})

const readTiming = project(
  {
    status: choice('available', 'partial', 'conflict', 'stale', 'missing', 'not_run'),
    coverage: project({
      expected: maybeCount,
      loaded: count,
      missing: strings,
      invalid: strings,
      truncated: flag,
    }),
    setup: side,
    hold: side,
    drv: project({ ...drv, worstTdrc: maybeNumber, worstCorner: maybeText }),
    constraints: project({
      status: choice('available', 'missing', 'invalid', 'conflict'),
      targetFrequencyMHz: maybeNumber,
      sdcSha256: nullable(digest),
    }),
    corners: list(
      project({
        ...drv,
        corner: text,
        setupWnsNs: maybeNumber,
        setupTnsNs: maybeNumber,
        setupNvp: maybeCount,
        holdWnsNs: maybeNumber,
        holdTnsNs: maybeNumber,
        holdNvp: maybeCount,
        tdrc: maybeNumber,
      }),
      64,
    ),
    paths: list(path, 16),
    pathPreview: project({
      total: count,
      returned: count,
      uniqueEndpoints: count,
      uniqueViolatingEndpoints: count,
      truncated: flag,
      sourceLimited: flag,
      missingCorners: strings,
      groups: list(
        project({
          ...pathGroup,
          count,
          uniqueEndpoints: count,
          worstSlackNs: finite,
          worstCorner: text,
        }),
        32,
      ),
      groupsTruncated: flag,
    }),
    reviewActions: strings,
  },
  {
    comparison: project({
      status: choice('available', 'partial', 'unavailable'),
      currentSamples: count,
      baselineSamples: count,
      matched: count,
      ambiguous: count,
      unmatched: count,
      truncated: flag,
      paths: list(
        project({
          currentId: text,
          baselineId: text,
          corner: text,
          analysisType: choice('setup', 'hold'),
          relation: choice('same_arcs', 'same_endpoints'),
          baselineSlackNs: finite,
          currentSlackNs: finite,
          deltaNs: finite,
          arrivalDeltaNs: maybeNumber,
          requiredDeltaNs: maybeNumber,
          cellDeltaNs: maybeNumber,
          netDeltaNs: maybeNumber,
          clockDeltaNs: maybeNumber,
          cpprDeltaNs: maybeNumber,
        }),
        16,
      ),
    }),
  },
)

export const timing: typeof readTiming = (value, field) => {
  const data = readTiming(value, field)
  const preview = data.pathPreview
  if (
    preview.returned !== data.paths.length ||
    preview.total < preview.returned ||
    preview.uniqueViolatingEndpoints > preview.uniqueEndpoints ||
    preview.uniqueEndpoints > preview.total
  ) {
    return invalid('pathPreview')
  }
  return data
}

const bbox: Decoder<[number, number, number, number]> = (value, field) => {
  if (!Array.isArray(value) || value.length !== 4) return invalid(field)
  return [
    finite(value[0], field),
    finite(value[1], field),
    finite(value[2], field),
    finite(value[3], field),
  ]
}

const marker = { rule: text, layer: maybeText }
const violations = project(
  {
    // Explicit totals are independent of the sampled detail count.
    total: maybeCount,
    detail: choice('unknown', 'summary', 'preview', 'complete', 'conflict'),
    dbuPerMicron: maybeNumber,
    inspected: count,
    truncated: flag,
    groups: list(project({ ...marker, count, relatedCount: maybeCount })),
    regions: list(project({ ...marker, count, bbox })),
    samples: list(
      project(
        {
          ...marker,
          bbox: nullable(bbox),
          nets: strings,
          relatedCount: maybeCount,
        },
        { placementOverflow: maybeNonnegative },
      ),
    ),
  },
  {
    placement: project({
      mapped: count,
      overflow: count,
      cells: count,
      overflowCells: count,
    }),
  },
)

const power = { totalUw: maybeNumber, dynamicUw: maybeNumber, leakageUw: maybeNumber }

export const evidence = project({
  physical: project({
    drc: violations,
    lvs: violations,
    connectivity: list(
      project({ scope: text, open: maybeCount, short: maybeCount, total: maybeCount }),
    ),
    antenna: project({
      total: maybeCount,
      gatePins: maybeCount,
      signalNets: maybeCount,
      missingPins: maybeCount,
      skippedSegments: maybeCount,
    }),
    lec: project({ status: maybeText, proven: nullable(flag) }),
    routing: project({
      committedIteration: maybeCount,
      iterations: list(
        project({
          iteration: count,
          violations: maybeCount,
          wireUm: maybeNumber,
          vias: maybeCount,
        }),
      ),
      truncated: flag,
    }),
    clocks: list(
      project({
        name: text,
        sinks: maybeCount,
        initialSkewNs: maybeNumber,
        optimizedSkewNs: maybeNumber,
        targetSkewNs: maybeNumber,
        targetMet: nullable(flag),
      }),
    ),
  }),
  stages: list(project({ step: text, tool: text, metrics: byMetric(finite) })),
  units: byMetric(unit),
  power: project({
    ...power,
    corner: maybeText,
    activity: choice('vcd', 'default', 'unknown'),
    groups: list(project({ name: text, totalUw: maybeNumber, percent: maybeNumber })),
    corners: list(project({ ...power, name: text })),
    emir: project(
      {
        synthetic: nullable(flag),
        exploratory: nullable(flag),
        emViolations: maybeCount,
        irDropRatio: maybeNumber,
        emCoveragePercent: maybeNumber,
        supplyCoveragePercent: maybeNumber,
      },
      { vddWorstDropRatio: maybeNumber, vssWorstBounceRatio: maybeNumber },
    ),
  }),
})
