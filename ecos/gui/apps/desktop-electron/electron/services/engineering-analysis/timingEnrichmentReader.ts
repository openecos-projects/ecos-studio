import type {
  EngineeringTimingCorner,
  EngineeringTimingEnrichment,
  EngineeringTimingPathSummary,
} from '@ecos-studio/shared'
import type { StepFiles, StepLookup } from './stepDirectoryLookup'
import {
  fields,
  finite,
  isRecord,
  label,
  percent,
  ratio,
  rows,
  strings,
  type Fields,
} from './values'

export type StaExecution = Awaited<ReturnType<typeof readSta>>

/** Shared by timing and RCX. Power-only reads never open timing path files. */
export async function readSta(step: StepFiles) {
  if (
    !step.id ||
    (step.state !== null && !/^(success|succeeded|completed)$/i.test(step.state))
  ) {
    return {
      step,
      data: {} as Fields,
      sta: {} as Fields,
      metrics: {} as Fields,
      loadedCorners: [] as string[],
      missingCorners: [] as string[],
      executed: [] as Array<{
        corner: string
        configuredRole: string | null
        processCorner: string | null
        temperatureC: number | null
        rcCorner: string | null
      }>,
    }
  }
  const [data, publication] = await Promise.all([
    step.feature(),
    step.json('feature/sta_published_corners.json'),
  ])
  // A valid empty manifest explicitly disowns earlier runs' corner files.
  const published =
    publication.schema_version === 1 && Array.isArray(publication.corners)
      ? new Set(
          strings(publication.corners).filter((name) => name.split('/').length === 2),
        )
      : null
  const sta = fields(data.sta)
  const metrics = fields(sta.signoff_metrics)
  const coverage = fields(metrics.coverage)
  const metadata = new Map(
    rows(metrics.corners).map((row) => [label(row.sta_corner), row]),
  )
  const missing = new Set([
    ...strings(sta.missing_corners),
    ...strings(coverage.missing_corners),
    ...strings(coverage.unparseable_corners),
  ])
  for (const [name, row] of metadata) {
    if (name && row.availability && row.availability !== 'available') missing.add(name)
  }
  let candidates = Array.isArray(sta.loaded_corners)
    ? strings(sta.loaded_corners)
    : [...metadata.keys()].filter((name): name is string => name !== null)
  if (!Array.isArray(sta.loaded_corners) && !metadata.size) {
    // Older ECC ledgers enumerate executed timing artifacts in STA's own index.
    // Extract just the corner and reconstruct both fixed filenames below.
    const issues = await step.json('analysis/sta_timing_issues.json')
    candidates = strings(issues.source_files).flatMap((file) => {
      const match = /^feature\/(.+)\/timing_paths\.json$/.exec(file)
      return match ? [match[1]] : []
    })
    for (const name of strings(issues.missing_corners)) missing.add(name)
  }
  const loadedCorners = [...new Set(candidates)].filter(
    (name) =>
      (!published || published.has(name)) &&
      !missing.has(name) &&
      name.length <= 256 &&
      name
        .split('/')
        .every((part) => part !== '.' && part !== '..' && /^[\w.+-]+$/.test(part)),
  )
  const executed = loadedCorners.map((corner) => {
    const row = metadata.get(corner)
    return {
      corner,
      configuredRole: label(row?.configured_role),
      processCorner: label(row?.process_corner),
      temperatureC: finite(row?.temperature_c),
      rcCorner: label(row?.rc_corner),
    }
  })
  return {
    step,
    data,
    sta,
    metrics,
    loadedCorners,
    missingCorners: [...missing],
    executed,
  }
}

function slack(value: unknown) {
  const row = fields(value)
  return { wnsNs: finite(row.wns), tnsNs: finite(row.tns), nvp: finite(row.nvp) }
}

function setup(value: unknown) {
  return { ...slack(value), frequencyMhz: finite(fields(value).frequency_mhz) }
}

function pathSummary(
  path: Fields,
  corner: string,
  analysisType: 'setup' | 'hold',
): EngineeringTimingPathSummary {
  const launchClockDelayNs = finite(path.launch_clock_network_delay_ns)
  const captureClockDelayNs = finite(path.capture_clock_network_delay_ns)
  let logicDepth = 0
  let cellDelayNs = 0
  let netDelayNs = 0
  const topSlowStages: EngineeringTimingPathSummary['topSlowStages'] = []
  if (Array.isArray(path.stages))
    path.stages.forEach((stage: unknown, index: number) => {
      if (!isRecord(stage)) return
      const delayNs = finite(stage.incremental_delay_ns)
      if (stage.kind === 'cell_arc') {
        logicDepth++
        if (delayNs !== null && delayNs > 0) cellDelayNs += delayNs
      } else if (stage.kind === 'net_arc' && delayNs !== null) netDelayNs += delayNs
      if (
        delayNs === null ||
        delayNs <= 0 ||
        (topSlowStages.length === 5 && delayNs <= topSlowStages[4].delayNs)
      )
        return
      topSlowStages.push({
        index,
        kind: label(stage.kind) ?? '',
        pin: label(stage.pin) ?? '',
        instance: label(stage.instance) ?? '',
        cell: label(stage.cell) ?? '',
        transition: label(stage.transition) ?? '',
        delayNs,
        arrivalNs: finite(stage.arrival_ns),
      })
      topSlowStages.sort((a, b) => b.delayNs - a.delayNs)
      if (topSlowStages.length > 5) topSlowStages.pop()
    })
  const total = cellDelayNs + netDelayNs
  return {
    pathId: label(path.path_id) ?? '',
    corner,
    analysisType,
    pathGroup: label(path.path_group) ?? '',
    startPoint: label(path.start_point) ?? '',
    endPoint: label(path.end_point) ?? '',
    launchClock: label(path.launch_clock) ?? '',
    captureClock: label(path.capture_clock) ?? '',
    slackNs: finite(path.slack_ns),
    arrivalNs: finite(path.arrival_ns),
    requiredNs: finite(path.required_ns),
    cpprNs: finite(path.cppr_ns),
    launchClockDelayNs,
    captureClockDelayNs,
    clockSkewNs:
      launchClockDelayNs !== null && captureClockDelayNs !== null
        ? captureClockDelayNs - launchClockDelayNs
        : null,
    logicDepth,
    cellDelayNs,
    netDelayNs,
    cellDelayPct: percent(cellDelayNs, total),
    netDelayPct: percent(netDelayNs, total),
    topSlowStages,
  }
}

async function readCorner(step: StepFiles, meta: StaExecution['executed'][number]) {
  const { corner } = meta
  const prefix = 'feature/' + corner + '/'
  const [qor, timing] = await Promise.all([
    step.json(prefix + 'qor_summary.json'),
    step.json(prefix + 'timing_paths.json'),
  ])
  const summary = fields(qor.summary)
  const detail: EngineeringTimingCorner = {
    ...meta,
    setup: setup(summary.setup),
    hold: slack(summary.hold),
    pathGroups: rows(qor.path_groups).map((group) => ({
      name: label(group.name) ?? '',
      setup: isRecord(group.setup) ? setup(group.setup) : null,
      hold: isRecord(group.hold) ? slack(group.hold) : null,
    })),
  }
  const paths =
    timing.corner && timing.corner !== corner
      ? []
      : rows(timing.paths)
          .filter(
            (path) => path.analysis_type === 'setup' || path.analysis_type === 'hold',
          )
          .sort(
            (a, b) => (finite(a.slack_ns) ?? Infinity) - (finite(b.slack_ns) ?? Infinity),
          )
          .slice(0, 100)
          .map((path) =>
            pathSummary(path, corner, path.analysis_type === 'setup' ? 'setup' : 'hold'),
          )
  return { detail, paths }
}

async function clockDbu(lookup: StepLookup) {
  for (const name of ['cts', 'routing']) {
    const db = await lookup.step(name).feature('db')
    for (const source of [db['Design Layout'], db.dbSummary, db]) {
      const dbu = finite(fields(source).design_dbu)
      if (dbu !== null && dbu > 0) return dbu
    }
  }
  return 1000
}

async function readCts(lookup: StepLookup): Promise<EngineeringTimingEnrichment['cts']> {
  const ctsStep = lookup.step('cts')
  if (
    !ctsStep.id ||
    (ctsStep.state !== null && !/^(success|succeeded|completed)$/i.test(ctsStep.state))
  ) {
    return {
      available: false,
      layoutAvailable: false,
      bufferNum: null,
      bufferArea: null,
      maxLevel: null,
      minBufferDepth: null,
      maxBufferDepth: null,
      totalClockWirelength: null,
      maxClockWirelength: null,
      worstSkewNs: null,
      worstLatencyNs: null,
      targetUnmetCount: null,
      clocks: [],
    }
  }
  const [stepFeature, dbFeature, qorMetricsDoc, layoutAvailable] = await Promise.all([
    ctsStep.feature(),
    ctsStep.feature('db'),
    ctsStep.json('analysis/qor_metrics.json'),
    ctsStep.hasLayout(),
  ])
  const runState = label(fields(stepFeature.run).state)
  if (!ctsStep.state && runState && !/^(success|succeeded|completed)$/i.test(runState)) {
    return {
      available: false,
      layoutAvailable: false,
      bufferNum: null,
      bufferArea: null,
      maxLevel: null,
      minBufferDepth: null,
      maxBufferDepth: null,
      totalClockWirelength: null,
      maxClockWirelength: null,
      worstSkewNs: null,
      worstLatencyNs: null,
      targetUnmetCount: null,
      clocks: [],
    }
  }
  const cts = fields(stepFeature.cts)
  const placeopt = fields(stepFeature.placeopt)
  const qorMetrics = rows(qorMetricsDoc.metrics)
  const qorMetric = (id: string) =>
    finite(qorMetrics.find((metric) => metric.id === id)?.value)
  const dbClock = fields(fields(dbFeature.Instances).clock)
  const dbNets = fields(dbFeature.Nets)
  const total = finite(cts.total_clock_wirelength)
  const max = finite(cts.max_clock_wirelength)
  const dbu = total !== null || max !== null ? await clockDbu(lookup) : null
  const quality = fields(cts.timing_quality)

  const bufferNum = finite(cts.buffer_num) ?? qorMetric('cts_buffer_count')
  const bufferArea = finite(cts.buffer_area) ?? qorMetric('cts_buffer_area')
  const maxLevel =
    finite(cts.max_level_of_clock_tree) ?? qorMetric('cts_clock_tree_max_level')
  const minBufferDepth =
    finite(cts.clock_path_min_buffer) ?? qorMetric('clock_path_min_buffer')
  const maxBufferDepth =
    finite(cts.clock_path_max_buffer) ?? qorMetric('clock_path_max_buffer')
  // Legacy cts.step.json wirelengths are in DBU; qor_metrics.json and cts.db.json are in µm.
  const totalClockWirelength =
    ratio(total, dbu) ?? qorMetric('clock_wirelength') ?? finite(dbNets.wire_len_clock)
  const maxClockWirelength = ratio(max, dbu) ?? qorMetric('cts_clock_wirelength_max')
  const worstSkewNs =
    finite(quality.worst_optimized_skew_ns) ?? qorMetric('cts_worst_optimized_skew_ns')
  const worstLatencyNs =
    finite(quality.worst_max_insertion_latency_ns) ??
    qorMetric('cts_worst_max_insertion_latency_ns')
  const targetUnmetCount =
    finite(quality.target_unmet_count) ?? qorMetric('cts_skew_target_unmet_count')
  const clockCellCount = finite(dbClock.num) ?? qorMetric('clock_count')
  const clockCellArea = finite(dbClock.area) ?? qorMetric('clock_area')
  const setupWnsNs =
    finite(placeopt.placeopt_setup_wns_ns) ?? qorMetric('placeopt_setup_wns_ns')
  const setupTnsNs =
    finite(placeopt.placeopt_setup_tns_ns) ?? qorMetric('placeopt_setup_tns_ns')
  const holdWnsNs =
    finite(placeopt.placeopt_hold_wns_ns) ?? qorMetric('placeopt_hold_wns_ns')
  const holdTnsNs =
    finite(placeopt.placeopt_hold_tns_ns) ?? qorMetric('placeopt_hold_tns_ns')

  const hasPlaceoptOrDbData =
    Object.keys(placeopt).length > 0 ||
    clockCellCount !== null ||
    clockCellArea !== null ||
    bufferNum !== null ||
    totalClockWirelength !== null ||
    worstSkewNs !== null ||
    worstLatencyNs !== null ||
    setupWnsNs !== null ||
    setupTnsNs !== null ||
    holdWnsNs !== null ||
    holdTnsNs !== null ||
    layoutAvailable

  return {
    available: Object.keys(cts).length > 0 || hasPlaceoptOrDbData,
    layoutAvailable,
    bufferNum,
    bufferArea,
    maxLevel,
    minBufferDepth,
    maxBufferDepth,
    totalClockWirelength,
    maxClockWirelength,
    worstSkewNs,
    worstLatencyNs,
    targetUnmetCount,
    ...(clockCellCount !== null ? { clockCellCount } : {}),
    ...(clockCellArea !== null ? { clockCellArea } : {}),
    ...(setupWnsNs !== null ? { setupWnsNs } : {}),
    ...(setupTnsNs !== null ? { setupTnsNs } : {}),
    ...(holdWnsNs !== null ? { holdWnsNs } : {}),
    ...(holdTnsNs !== null ? { holdTnsNs } : {}),
    clocks: rows(quality.clocks).map((row) => ({
      clock: label(row.clock) ?? '',
      sinkCount: finite(row.sink_count) ?? 0,
      targetSkewNs: finite(row.target_skew_ns),
      initialSkewNs: finite(row.initial_skew_ns),
      optimizedSkewNs: finite(row.optimized_skew_ns),
      minLatencyNs: finite(row.min_insertion_latency_ns),
      meanLatencyNs: finite(row.mean_insertion_latency_ns),
      maxLatencyNs: finite(row.max_insertion_latency_ns),
      targetMet: typeof row.target_met === 'boolean' ? row.target_met : null,
    })),
  }
}

export async function readTimingEnrichment(
  lookup: StepLookup,
  execution: StaExecution,
): Promise<EngineeringTimingEnrichment> {
  const { step, data, sta, metrics, loadedCorners, missingCorners, executed } = execution
  const frequency = fields(metrics.frequency)
  const drv = fields(metrics.drv)
  const cts = readCts(lookup)
  const corners: EngineeringTimingCorner[] = []
  const pathsByCorner: EngineeringTimingEnrichment['pathsByCorner'] = Object.create(null)
  // Limit simultaneous multi-MiB path documents.
  for (let i = 0; i < executed.length; i += 3) {
    const batch = await Promise.all(
      executed.slice(i, i + 3).map((meta) => readCorner(step, meta)),
    )
    for (const { detail, paths } of batch) {
      corners.push(detail)
      pathsByCorner[detail.corner] = paths
    }
  }
  return {
    available: Object.keys(sta).length > 0 || loadedCorners.length > 0,
    stepId: step.id,
    loadedCorners,
    missingCorners,
    targetFrequencyMhz: finite(fields(fields(data.constraints).sdc).target_frequency_mhz),
    minimumFrequencyMhz: finite(frequency.minimum_mhz),
    minimumFrequencyCorner: label(frequency.corner),
    drv: {
      status:
        drv.status === 'pass' || drv.status === 'blocked' || drv.status === 'warning'
          ? drv.status
          : 'unknown',
      maxTransitionViolations:
        finite(drv.max_transition_violation_count) ??
        finite(sta.sta_max_transition_violation_count),
      maxCapacitanceViolations:
        finite(drv.max_capacitance_violation_count) ??
        finite(sta.sta_max_capacitance_violation_count),
      maxFanoutViolations:
        finite(drv.max_fanout_violation_count) ??
        finite(sta.sta_max_fanout_violation_count),
    },
    corners,
    pathsByCorner,
    cts: await cts,
  }
}
