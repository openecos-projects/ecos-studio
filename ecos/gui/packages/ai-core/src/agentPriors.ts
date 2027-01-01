export type PriorsMatchLevel = 'exact' | 'compatible' | 'mismatched' | 'default'
export type PriorsConfidenceLevel = 'high' | 'medium' | 'low' | 'default'
export interface AgentPriorsRuntimeFingerprint {
  eccVersion?: string | null
  buildCommit?: string | null
  pdkId?: string | null
  pdkVersion?: string | null
}
type RuntimeOptions = AgentPriorsRuntimeFingerprint & {
  allowMismatched?: boolean
  minSamples?: number
}
type Fields = Record<string, unknown>
type Scalar = string | number | boolean | null
type Param = Scalar | Scalar[]

interface ScaleBucket {
  id: string
  min_cells: number
  max_cells: number | null
  sample_count: number
  growth_factor_p50?: number
  growth_factor_p80?: number
  growth_bonus: number
  safe_core_util?: number
  watch_std_ut?: number
  cliff_std_ut?: number
}
interface InflationModel {
  base_growth_factor: number
  min_growth_factor: number
  max_growth_factor: number
  scale_buckets: ScaleBucket[]
  modifier_deltas: {
    hold_margin_threshold_ns: number
    hold_margin_growth_bonus: number
    cell_padding_threshold_sites: number
    cell_padding_growth_bonus: number
    timing_tight_growth_bonus: number
  }
  mpc66_tiny: {
    max_cells: number
    min_effective_cells: number
    io_buffer_cell_equivalent: number
    max_growth_factor: number
    target_final_std_ut: number
    min_recommended_core_util: number
    max_recommended_core_util: number
    sample_count: number
  }
  target_final_std_ut: number
  min_recommended_core_util: number
  max_recommended_core_util: number
  watch_std_ut: number
  cliff_std_ut: number
  adjust_min_delta: number
  stage_inflation_breakdown: Record<
    string,
    { ratio_p50: number; ratio_p80: number; sample_count: number }
  >
}
interface KnobVariant {
  value: Param
  sample_count: number
  fmax_delta_pct: number
  area_delta_pct: number
  power_delta_pct: number
  std_ut_delta: number
  drc_pass_rate: number
}
interface KnobSensitivity {
  knob: string
  category: string
  sample_count: number
  baseline_value: Param
  variants: KnobVariant[]
  recommended_by_goal: Record<string, Param>
  guidance: string
}
interface StepFailurePrior {
  step: string
  total_runs: number
  failure_count: number
  failure_rate: number
  median_runtime_sec: number
  p90_runtime_sec: number
  p90_peak_mem_mb: number
  top_blockers: string[]
}

export interface AgentPriorsDocument {
  [key: string]: unknown
  schema_version: 1
  generated_at: string
  release_id: string
  fingerprint: {
    ecc_version: string | null
    build_commit: string | null
    build_date: string | null
    pdk_id: string | null
    pdk_version: string | null
    tools: Record<string, string>
  }
  provenance: {
    source_modes: string[]
    source_rounds: string[]
    total_runs: number
    passed_runs: number
    failed_runs: number
    calibration_runs: number
    baseline_release_id: string | null
  }
  confidence: Record<
    | 'overall'
    | 'inflation_model'
    | 'pre_route_prune_gates'
    | 'knob_sensitivities'
    | 'step_failure_priors',
    PriorsConfidenceLevel
  >
  inflation_model: InflationModel
  pre_route_prune_gates: {
    std_ut_guard: number
    congestion_limit: number
    setup_wns_period_ratio_guard: number
    trigger_stages: string[]
    sample_count: number
    estimated_false_prune_rate: number
  }
  knob_sensitivities: Record<string, KnobSensitivity>
  step_failure_priors: Record<string, StepFailurePrior>
  param_capabilities: {
    captured_at: string | null
    total_params: number
    available_keys: string[]
    flags: Record<string, boolean>
    defaults: Record<string, Param>
  }
  playbook_hints: {
    density_cliff_advice: string | null
    hold_bloat_advice: string | null
    setup_strategy_advice: string | null
    macro_channel_advice: string | null
    summary_bullets: string[]
  }
  delta_vs_baseline: {
    baseline_release_id: string
    base_growth_factor_delta: number
    std_ut_guard_delta: number
    cliff_std_ut_delta: number
    newly_available_knobs: string[]
    removed_knobs: string[]
  } | null
  extensions: Fields & { area_estimator_v1?: Partial<AreaEstimatorV1Prior> }
}

// Convert contract fields only. Names inside maps (steps, knobs, goals, tools) are opaque.
type Camel<S extends string> = S extends `${infer A}_${infer B}`
  ? `${A}${Capitalize<Camel<B>>}`
  : S
type RuntimeFields<T> = { [K in keyof T as Camel<K & string>]: T[K] }
type StageBreakdown = Record<
  string,
  { ratioP50: number; ratioP80: number; sampleCount: number }
>
export interface AreaEstimatorV1Prior {
  pdkId: string
  pdkMajor: string
  nand2RefUm2: number
  siteWidthUm: number
  siteHeightUm: number
  tapDistanceUm: number
  tapCellWidthUm: number
  sideEndcapWidthUm: number
  boundaryCapHeightUm: number
  routingLayers: string[]
  cellPaddingSitesDefault: number
  paddingPerCellUm2: number
  paddingTwoSidedMax: number
  paddingOneSidedMax: number
  mappingBiasKMap: number
  supportedMaxCells: number
  calibratedSampleCount: number
  evidenceMode: 'limited_evidence' | 'calibrated'
  fingerprintMatch: 'matched' | 'mismatched'
}
export const DEFAULT_AREA_ESTIMATOR_V1_PRIOR: AreaEstimatorV1Prior = {
  pdkId: 'ics55',
  pdkMajor: '2',
  nand2RefUm2: 1.44,
  siteWidthUm: 0.2,
  siteHeightUm: 1.8,
  tapDistanceUm: 58,
  tapCellWidthUm: 1,
  sideEndcapWidthUm: 1,
  boundaryCapHeightUm: 1.8,
  routingLayers: ['MET2', 'MET3', 'MET4', 'MET5'],
  cellPaddingSitesDefault: 1,
  paddingPerCellUm2: 0.72,
  paddingTwoSidedMax: 0.88,
  paddingOneSidedMax: 0.9,
  mappingBiasKMap: 1.04,
  supportedMaxCells: 54623,
  calibratedSampleCount: 6,
  evidenceMode: 'limited_evidence',
  fingerprintMatch: 'matched',
}

export function areaFingerprintMatches(
  p: AreaEstimatorV1Prior,
  runtime: AgentPriorsRuntimeFingerprint,
) {
  return (
    (!runtime.pdkId || runtime.pdkId === p.pdkId) &&
    (!runtime.pdkVersion ||
      runtime.pdkVersion.replace(/^v/, '').split('.')[0] === p.pdkMajor)
  )
}
export function resolveAreaEstimatorV1Prior(
  raw: unknown,
  runtime: AgentPriorsRuntimeFingerprint = {},
): AreaEstimatorV1Prior {
  const fields = record(raw)
  const p = { ...DEFAULT_AREA_ESTIMATOR_V1_PRIOR }
  for (const [key, defaultValue] of Object.entries(p)) {
    const value =
      fields[key] ?? fields[key.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase())]
    if (
      typeof defaultValue === 'number' &&
      typeof value === 'number' &&
      Number.isFinite(value) &&
      value > 0 &&
      value <= 1e7
    ) {
      if (
        [
          'cellPaddingSitesDefault',
          'supportedMaxCells',
          'calibratedSampleCount',
        ].includes(key) &&
        !Number.isInteger(value)
      )
        continue
      Object.assign(p, { [key]: value })
    }
    if (
      key === 'routingLayers' &&
      Array.isArray(value) &&
      value.length &&
      value.every((s) => typeof s === 'string')
    )
      p.routingLayers = [...value]
    if ((key === 'pdkId' || key === 'pdkMajor') && typeof value === 'string' && value)
      p[key] = value
    if (key === 'evidenceMode' && value === 'calibrated') p.evidenceMode = value
  }
  if (
    p.tapCellWidthUm >= p.tapDistanceUm ||
    p.paddingTwoSidedMax > p.paddingOneSidedMax ||
    p.paddingOneSidedMax > 1
  )
    return resolveAreaEstimatorV1Prior({}, runtime)
  p.fingerprintMatch = areaFingerprintMatches(p, runtime) ? 'matched' : 'mismatched'
  return p
}

export interface ResolvedAgentPriors {
  areaEstimatorV1: AreaEstimatorV1Prior
  sourceReleaseId: string | null
  generatedAt: string | null
  fingerprint: RuntimeFields<AgentPriorsDocument['fingerprint']>
  provenance: RuntimeFields<AgentPriorsDocument['provenance']>
  matchLevel: PriorsMatchLevel
  active: boolean
  minSamples: number
  warnings: string[]
  clampedFields: string[]
  confidence: RuntimeFields<AgentPriorsDocument['confidence']>
  inflationModel: RuntimeFields<
    Omit<
      InflationModel,
      'scale_buckets' | 'modifier_deltas' | 'mpc66_tiny' | 'stage_inflation_breakdown'
    >
  > & {
    scaleBuckets: RuntimeFields<ScaleBucket>[]
    modifierDeltas: RuntimeFields<InflationModel['modifier_deltas']>
    mpc66Tiny: RuntimeFields<InflationModel['mpc66_tiny']>
    stageInflationBreakdown: StageBreakdown
  }
  stageInflationBreakdown: StageBreakdown
  preRoutePruneGates: RuntimeFields<AgentPriorsDocument['pre_route_prune_gates']>
  knobSensitivities: Record<
    string,
    RuntimeFields<Omit<KnobSensitivity, 'variants'>> & {
      variants: RuntimeFields<KnobVariant>[]
    }
  >
  stepFailurePriors: Record<string, RuntimeFields<StepFailurePrior>>
  paramCapabilities: RuntimeFields<AgentPriorsDocument['param_capabilities']>
  playbookHints: RuntimeFields<AgentPriorsDocument['playbook_hints']>
  deltaVsBaseline: RuntimeFields<
    NonNullable<AgentPriorsDocument['delta_vs_baseline']>
  > | null
  extensions: Fields
  extraFields: Fields
}

export const DEFAULT_AGENT_PRIORS_DOCUMENT: AgentPriorsDocument = {
  schema_version: 1,
  release_id: 'r09-ics55-9t',
  generated_at: '',
  fingerprint: {
    ecc_version: null,
    build_commit: null,
    build_date: null,
    pdk_id: 'ics55',
    pdk_version: null,
    tools: {},
  },
  provenance: {
    source_modes: ['benchmark'],
    source_rounds: ['r09'],
    total_runs: 0,
    passed_runs: 0,
    failed_runs: 0,
    calibration_runs: 0,
    baseline_release_id: null,
  },
  confidence: {
    overall: 'default',
    inflation_model: 'default',
    pre_route_prune_gates: 'default',
    knob_sensitivities: 'default',
    step_failure_priors: 'default',
  },
  inflation_model: {
    base_growth_factor: 1.16,
    min_growth_factor: 1.15,
    max_growth_factor: 1.32,
    scale_buckets: [
      {
        id: 'S',
        min_cells: 0,
        max_cells: 14999,
        growth_bonus: 0,
        sample_count: 0,
        growth_factor_p50: 1.16,
        growth_factor_p80: 1.21,
        safe_core_util: 0.68,
      },
      {
        id: 'M',
        min_cells: 15000,
        max_cells: 39999,
        growth_bonus: 0.04,
        sample_count: 0,
        growth_factor_p50: 1.2,
        growth_factor_p80: 1.26,
        safe_core_util: 0.62,
      },
      {
        id: 'L',
        min_cells: 40000,
        max_cells: null,
        growth_bonus: 0.07,
        sample_count: 0,
        growth_factor_p50: 1.23,
        growth_factor_p80: 1.3,
        safe_core_util: 0.56,
      },
    ],
    modifier_deltas: {
      hold_margin_threshold_ns: 0.08,
      hold_margin_growth_bonus: 0.05,
      cell_padding_threshold_sites: 1,
      cell_padding_growth_bonus: 0.03,
      timing_tight_growth_bonus: 0.03,
    },
    mpc66_tiny: {
      max_cells: 2000,
      min_effective_cells: 300,
      io_buffer_cell_equivalent: 1600,
      max_growth_factor: 4.5,
      target_final_std_ut: 0.62,
      min_recommended_core_util: 0.1,
      max_recommended_core_util: 0.42,
      sample_count: 0,
    },
    target_final_std_ut: 0.8,
    min_recommended_core_util: 0.42,
    max_recommended_core_util: 0.68,
    watch_std_ut: 0.84,
    cliff_std_ut: 0.88,
    adjust_min_delta: 0.04,
    stage_inflation_breakdown: {},
  },
  pre_route_prune_gates: {
    std_ut_guard: 0.86,
    congestion_limit: 0.35,
    setup_wns_period_ratio_guard: -0.25,
    trigger_stages: ['timing_optimization', 'cts', 'diff_sizing', 'placement'],
    sample_count: 0,
    estimated_false_prune_rate: 0,
  },
  knob_sensitivities: {},
  step_failure_priors: {},
  param_capabilities: {
    captured_at: null,
    total_params: 0,
    available_keys: [],
    flags: {},
    defaults: {},
  },
  playbook_hints: {
    density_cliff_advice: null,
    hold_bloat_advice: null,
    setup_strategy_advice: null,
    macro_channel_advice: null,
    summary_bullets: [],
  },
  delta_vs_baseline: null,
  extensions: {},
}

const defaults = DEFAULT_AGENT_PRIORS_DOCUMENT
const record = (v: unknown): Fields =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Fields) : {}
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const strings = (v: unknown) =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const count = (v: unknown) => (finite(v) && Number.isSafeInteger(v) && v >= 0 ? v : 0)
const measurement = (v: unknown) => (finite(v) ? v : 0)
const rate = (v: unknown) => Math.max(0, Math.min(1, measurement(v)))
const scalar = (v: unknown): v is Scalar =>
  v === null || typeof v === 'string' || typeof v === 'boolean' || finite(v)
const param = (v: unknown): Param =>
  scalar(v) || (Array.isArray(v) && v.every(scalar)) ? v : null
const level = (v: unknown): PriorsConfidenceLevel =>
  v === 'high' || v === 'medium' || v === 'low' ? v : 'default'

function mapValues<T>(
  v: unknown,
  fn: (value: unknown, key: string) => T,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record(v)).map(([key, value]) => [key, fn(value, key)]),
  )
}

function identity(raw: unknown) {
  const f = record(raw)
  return {
    eccVersion: str(f.ecc_version),
    buildCommit: str(f.build_commit),
    pdkId: str(f.pdk_id),
    pdkVersion: str(f.pdk_version),
  }
}

function fingerprint(raw: unknown) {
  const f = record(raw)
  return {
    ...identity(f),
    buildDate: str(f.build_date),
    tools: mapValues(f.tools, (v) => str(v) ?? ''),
  }
}

function pdk(f: AgentPriorsRuntimeFingerprint) {
  const parse = (value?: string | null) => {
    const token = value?.trim().toLowerCase() ?? ''
    // A bare technology number belongs to the ID (e.g. ICS-55). A version can
    // stand alone or follow an ID, as in ics55-v2 or ics55-2.0.0.
    const version = /^(?:([\w.-]+?)[-_@ ](?=v|\d+\.))?v?(\d+)(?:\.\d+)*$/.exec(token)
    return {
      id: (version ? version[1] : token)?.replace(/[-_ ]/g, ''),
      major: version?.[2],
    }
  }
  const id = parse(f.pdkId)
  const version = parse(f.pdkVersion)
  return { id: id.id || version.id, major: version.major ?? id.major }
}

function match(
  f: AgentPriorsRuntimeFingerprint,
  runtime: RuntimeOptions,
): PriorsMatchLevel {
  const a = pdk(f),
    b = pdk(runtime)
  if ((a.id && b.id && a.id !== b.id) || (a.major && b.major && a.major !== b.major))
    return 'mismatched'
  if (f.buildCommit && f.buildCommit === runtime.buildCommit) return 'exact'
  const version = (value?: string | null) =>
    value
      ?.trim()
      .replace(/^unknown$/i, '')
      .replace(/^v/i, '')
  const x = version(f.eccVersion),
    y = version(runtime.eccVersion)
  if (!x || !y) return 'compatible'
  if (x === y) return f.buildCommit && runtime.buildCommit ? 'compatible' : 'exact'
  const series = (s: string) => s.match(/^\d+\.\d+/)?.[0]
  return series(x) && series(x) === series(y) ? 'compatible' : 'mismatched'
}

function thresholds(
  doc: Fields,
  minSamples: number,
  warnings: string[],
  clamped: string[],
) {
  const raw = record(doc.inflation_model)
  const confidence = level(record(doc.confidence).inflation_model)
  const calibrated =
    (confidence === 'medium' || confidence === 'high') &&
    (raw.sample_count === undefined || count(raw.sample_count) >= minSamples)
  if (!calibrated && doc !== defaults)
    warnings.push('Inflation model lacks confidence or samples. Using R09.')
  const model = calibrated ? raw : {}
  const base = defaults.inflation_model
  function reader(values: Fields, path: string) {
    return (key: string, fallback: number, min: number, max: number, integer = false) => {
      const raw = values[key]
      const n = finite(raw) ? raw : fallback
      const result = Math.max(min, Math.min(max, integer ? Math.round(n) : n))
      if (raw !== undefined && result !== raw) clamped.push(path + '.' + key)
      return result
    }
  }
  // Keep decimal guardrail gaps stable at boundaries such as 0.65 + 0.05.
  const offset = (value: number, by: number) => Number((value + by).toFixed(12))
  const read = reader(model, 'inflation_model')
  const baseGrowthFactor = read('base_growth_factor', base.base_growth_factor, 1.02, 1.6)
  const cliffStdUt = read('cliff_std_ut', base.cliff_std_ut, 0.78, 0.98)
  const watchStdUt = read(
    'watch_std_ut',
    base.watch_std_ut,
    0.7,
    offset(cliffStdUt, -0.02),
  )
  const minRecommendedCoreUtil = read(
    'min_recommended_core_util',
    base.min_recommended_core_util,
    0.25,
    0.65,
  )
  const scaleBuckets: RuntimeFields<ScaleBucket>[] = []
  const buckets =
    Array.isArray(model.scale_buckets) && model.scale_buckets.length
      ? model.scale_buckets
      : base.scale_buckets
  for (const [i, item] of buckets.entries()) {
    const row = record(item)
    const useDefault =
      buckets === base.scale_buckets || count(row.sample_count) < minSamples
    const fallback =
      base.scale_buckets.find((b) => b.id === row.id) ??
      base.scale_buckets.find((b) => b.min_cells === row.min_cells) ??
      base.scale_buckets[i]
    if (useDefault && buckets !== base.scale_buckets)
      warnings.push(`Insufficient samples for scale_buckets[${i}]. Using R09.`)
    if (useDefault && !fallback) continue
    const b = useDefault ? record(fallback) : row
    const get = reader(b, `inflation_model.scale_buckets[${i}]`)
    const minCells = get('min_cells', fallback?.min_cells ?? 0, 0, 1e9, true)
    const max = b.max_cells === undefined ? fallback?.max_cells : b.max_cells
    const cliff = get('cliff_std_ut', cliffStdUt, 0.78, 0.98)
    scaleBuckets.push({
      id: str(b.id) ?? String(i),
      sampleCount: count(b.sample_count),
      minCells,
      maxCells:
        max == null
          ? null
          : get('max_cells', fallback?.max_cells ?? minCells, minCells, 1e9, true),
      growthBonus: get('growth_bonus', fallback?.growth_bonus ?? 0, -0.2, 0.4),
      growthFactorP50:
        b.growth_factor_p50 == null
          ? undefined
          : get('growth_factor_p50', baseGrowthFactor, 1, 2),
      growthFactorP80:
        b.growth_factor_p80 == null
          ? undefined
          : get('growth_factor_p80', baseGrowthFactor, 1, 2),
      safeCoreUtil:
        b.safe_core_util == null ? undefined : get('safe_core_util', 0.55, 0.25, 0.85),
      cliffStdUt: b.cliff_std_ut == null ? undefined : cliff,
      watchStdUt:
        b.watch_std_ut == null && watchStdUt <= offset(cliff, -0.02)
          ? undefined
          : get('watch_std_ut', watchStdUt, 0.7, offset(cliff, -0.02)),
    })
  }
  const d = base.modifier_deltas
  const modifiers = record(model.modifier_deltas)
  const delta = reader(
    modifiers.sample_count !== undefined && count(modifiers.sample_count) < minSamples
      ? {}
      : modifiers,
    'inflation_model.modifier_deltas',
  )
  const t = base.mpc66_tiny
  const tiny = record(model.mpc66_tiny)
  const useTiny = count(tiny.sample_count) >= minSamples
  const mpc = reader(useTiny ? tiny : {}, 'inflation_model.mpc66_tiny')
  const maxCells = mpc('max_cells', t.max_cells, 100, 10000, true)
  const tinyMin = mpc(
    'min_recommended_core_util',
    t.min_recommended_core_util,
    0.05,
    0.35,
  )
  const gates = record(doc.pre_route_prune_gates)
  const useGates = count(gates.sample_count) >= minSamples
  if (!useGates && doc !== defaults)
    warnings.push('Insufficient pre-route samples. Using R09.')
  const gate = reader(useGates ? gates : {}, 'pre_route_prune_gates')
  const g = defaults.pre_route_prune_gates
  const stages = useGates
    ? strings(gates.trigger_stages)
        .map((s) => s.trim())
        .filter((s) => /^[\w.@-]{1,128}$/.test(s))
    : []
  const stageInflationBreakdown = mapValues(raw.stage_inflation_breakdown, (value) => {
    const stage = record(value)
    return {
      ratioP50: Math.max(0, Math.min(10, measurement(stage.ratio_p50))),
      ratioP80: Math.max(0, Math.min(10, measurement(stage.ratio_p80))),
      sampleCount: count(stage.sample_count),
    }
  })
  return {
    stageInflationBreakdown,
    inflationModel: {
      baseGrowthFactor,
      minGrowthFactor: read(
        'min_growth_factor',
        base.min_growth_factor,
        1,
        baseGrowthFactor,
      ),
      maxGrowthFactor: read(
        'max_growth_factor',
        base.max_growth_factor,
        baseGrowthFactor,
        2,
      ),
      scaleBuckets,
      modifierDeltas: {
        holdMarginThresholdNs: delta(
          'hold_margin_threshold_ns',
          d.hold_margin_threshold_ns,
          0,
          1,
        ),
        holdMarginGrowthBonus: delta(
          'hold_margin_growth_bonus',
          d.hold_margin_growth_bonus,
          0,
          0.25,
        ),
        cellPaddingThresholdSites: delta(
          'cell_padding_threshold_sites',
          d.cell_padding_threshold_sites,
          0,
          20,
          true,
        ),
        cellPaddingGrowthBonus: delta(
          'cell_padding_growth_bonus',
          d.cell_padding_growth_bonus,
          0,
          0.25,
        ),
        timingTightGrowthBonus: delta(
          'timing_tight_growth_bonus',
          d.timing_tight_growth_bonus,
          0,
          0.25,
        ),
      },
      mpc66Tiny: {
        sampleCount: useTiny ? count(tiny.sample_count) : 0,
        maxCells,
        minEffectiveCells: mpc(
          'min_effective_cells',
          t.min_effective_cells,
          1,
          maxCells,
          true,
        ),
        ioBufferCellEquivalent: mpc(
          'io_buffer_cell_equivalent',
          t.io_buffer_cell_equivalent,
          0,
          10000,
          true,
        ),
        maxGrowthFactor: mpc('max_growth_factor', t.max_growth_factor, 2, 6),
        targetFinalStdUt: mpc(
          'target_final_std_ut',
          t.target_final_std_ut,
          0.4,
          Math.min(0.8, watchStdUt),
        ),
        minRecommendedCoreUtil: tinyMin,
        maxRecommendedCoreUtil: mpc(
          'max_recommended_core_util',
          t.max_recommended_core_util,
          offset(tinyMin, 0.05),
          0.6,
        ),
      },
      targetFinalStdUt: read(
        'target_final_std_ut',
        base.target_final_std_ut,
        0.6,
        watchStdUt,
      ),
      minRecommendedCoreUtil,
      maxRecommendedCoreUtil: read(
        'max_recommended_core_util',
        base.max_recommended_core_util,
        offset(minRecommendedCoreUtil, 0.05),
        0.85,
      ),
      watchStdUt,
      cliffStdUt,
      adjustMinDelta: read('adjust_min_delta', base.adjust_min_delta, 0.01, 0.2),
      stageInflationBreakdown,
    },
    preRoutePruneGates: {
      stdUtGuard: gate('std_ut_guard', g.std_ut_guard, 0.72, 0.96),
      congestionLimit: gate('congestion_limit', g.congestion_limit, 0.15, 0.8),
      setupWnsPeriodRatioGuard: gate(
        'setup_wns_period_ratio_guard',
        g.setup_wns_period_ratio_guard,
        -0.6,
        -0.05,
      ),
      triggerStages: stages.length ? stages : [...g.trigger_stages],
      sampleCount: useGates ? count(gates.sample_count) : 0,
      estimatedFalsePruneRate: gate('estimated_false_prune_rate', 0, 0, 1),
    },
  }
}

function resolveDocument(
  doc: Fields,
  matchLevel: PriorsMatchLevel,
  minSamples: number,
  runtime: RuntimeOptions = {},
): ResolvedAgentPriors {
  const warnings: string[] = []
  const clampedFields: string[] = []
  const c = record(doc.confidence),
    p = record(doc.provenance),
    h = record(doc.playbook_hints)
  const caps = record(doc.param_capabilities),
    delta = record(doc.delta_vs_baseline)
  return {
    sourceReleaseId: str(doc.release_id),
    generatedAt: str(doc.generated_at),
    fingerprint: fingerprint(doc.fingerprint),
    matchLevel,
    active: matchLevel !== 'default',
    minSamples,
    warnings,
    clampedFields,
    provenance: {
      sourceModes: strings(p.source_modes),
      sourceRounds: strings(p.source_rounds),
      totalRuns: count(p.total_runs),
      passedRuns: count(p.passed_runs),
      failedRuns: count(p.failed_runs),
      calibrationRuns: count(p.calibration_runs),
      baselineReleaseId: str(p.baseline_release_id),
    },
    confidence: {
      overall: level(c.overall),
      inflationModel: level(c.inflation_model),
      preRoutePruneGates: level(c.pre_route_prune_gates),
      knobSensitivities: level(c.knob_sensitivities),
      stepFailurePriors: level(c.step_failure_priors),
    },
    ...thresholds(doc, minSamples, warnings, clampedFields),
    knobSensitivities: mapValues(doc.knob_sensitivities, (value, key) => {
      const k = record(value)
      return {
        knob: str(k.knob) ?? key,
        category: str(k.category) ?? '',
        sampleCount: count(k.sample_count),
        baselineValue: param(k.baseline_value),
        recommendedByGoal: mapValues(k.recommended_by_goal, param),
        guidance: str(k.guidance) ?? '',
        variants: Array.isArray(k.variants)
          ? k.variants.map((item) => {
              const v = record(item)
              return {
                value: param(v.value),
                sampleCount: count(v.sample_count),
                drcPassRate: rate(v.drc_pass_rate),
                fmaxDeltaPct: measurement(v.fmax_delta_pct),
                areaDeltaPct: measurement(v.area_delta_pct),
                powerDeltaPct: measurement(v.power_delta_pct),
                stdUtDelta: measurement(v.std_ut_delta),
              }
            })
          : [],
      }
    }),
    stepFailurePriors: mapValues(doc.step_failure_priors, (value, key) => {
      const s = record(value)
      return {
        step: str(s.step) ?? key,
        totalRuns: count(s.total_runs),
        failureCount: count(s.failure_count),
        failureRate: rate(s.failure_rate),
        medianRuntimeSec: Math.max(0, measurement(s.median_runtime_sec)),
        p90RuntimeSec: Math.max(0, measurement(s.p90_runtime_sec)),
        p90PeakMemMb: Math.max(0, measurement(s.p90_peak_mem_mb)),
        topBlockers: strings(s.top_blockers),
      }
    }),
    paramCapabilities: {
      capturedAt: str(caps.captured_at),
      totalParams: count(caps.total_params),
      availableKeys: strings(caps.available_keys),
      flags: mapValues(caps.flags, (v) => v === true),
      defaults: mapValues(caps.defaults, param),
    },
    playbookHints: {
      densityCliffAdvice: str(h.density_cliff_advice),
      holdBloatAdvice: str(h.hold_bloat_advice),
      setupStrategyAdvice: str(h.setup_strategy_advice),
      macroChannelAdvice: str(h.macro_channel_advice),
      summaryBullets: strings(h.summary_bullets),
    },
    deltaVsBaseline: !Object.keys(delta).length
      ? null
      : {
          baselineReleaseId: str(delta.baseline_release_id) ?? '',
          baseGrowthFactorDelta: measurement(delta.base_growth_factor_delta),
          stdUtGuardDelta: measurement(delta.std_ut_guard_delta),
          cliffStdUtDelta: measurement(delta.cliff_std_ut_delta),
          newlyAvailableKnobs: strings(delta.newly_available_knobs),
          removedKnobs: strings(delta.removed_knobs),
        },
    areaEstimatorV1: resolveAreaEstimatorV1Prior(
      record(doc.extensions).area_estimator_v1,
      runtime,
    ),
    extensions: record(doc.extensions),
    extraFields: Object.fromEntries(
      Object.entries(doc).filter(([key]) => !Object.hasOwn(defaults, key)),
    ),
  }
}

export const DEFAULT_RESOLVED_AGENT_PRIORS = resolveDocument(defaults, 'default', 3)

// A release index also has schema_version 1. Do not let a manifest or an
// unrelated JSON file outrank actual releases in a shared export directory.
export function isAgentPriorsCandidate(raw: unknown): boolean {
  const doc = record(raw)
  if (doc.schema_version !== 1) return false
  if (str(doc.release_id)) return true
  return (
    !Array.isArray(doc.releases) &&
    Object.keys(doc).some((key) => key !== 'schema_version' && key !== 'generated_at')
  )
}

export function resolveAgentPriors(
  raw: unknown,
  runtime: RuntimeOptions = {},
): ResolvedAgentPriors {
  const doc = record(raw)
  if (!isAgentPriorsCandidate(doc))
    return {
      ...DEFAULT_RESOLVED_AGENT_PRIORS,
      areaEstimatorV1: resolveAreaEstimatorV1Prior({}, runtime),
      warnings: ['Invalid agent priors document or unsupported schema_version.'],
    }
  if (doc === defaults)
    return areaFingerprintMatches(DEFAULT_AREA_ESTIMATOR_V1_PRIOR, runtime)
      ? DEFAULT_RESOLVED_AGENT_PRIORS
      : {
          ...DEFAULT_RESOLVED_AGENT_PRIORS,
          areaEstimatorV1: resolveAreaEstimatorV1Prior({}, runtime),
        }
  const fp = fingerprint(doc.fingerprint)
  const matchLevel = match(fp, runtime)
  if (matchLevel === 'mismatched' && !runtime.allowMismatched) {
    return {
      ...DEFAULT_RESOLVED_AGENT_PRIORS,
      areaEstimatorV1: resolveAreaEstimatorV1Prior({}, runtime),
      matchLevel,
      sourceReleaseId: str(doc.release_id),
      generatedAt: str(doc.generated_at),
      fingerprint: fp,
      warnings: ['Incompatible ECC or PDK. Using R09 defaults.'],
    }
  }
  const result = resolveDocument(doc, matchLevel, count(runtime.minSamples) || 3, runtime)
  if (matchLevel === 'mismatched')
    result.warnings.unshift('Using incompatible ECC or PDK priors by explicit override.')
  return result
}

export function selectBestAgentPriors(
  documents: readonly unknown[],
  runtime: RuntimeOptions = {},
): ResolvedAgentPriors {
  // Rank metadata first so only the winner's potentially large maps need normalizing.
  let best: unknown
  let bestScore = -1,
    bestTime = -Infinity
  for (const item of documents) {
    const doc = record(item)
    if (!isAgentPriorsCandidate(doc) || doc === defaults) continue
    const fp = identity(doc.fingerprint)
    const level = match(fp, runtime)
    const score =
      level === 'exact'
        ? fp.buildCommit && fp.buildCommit === runtime.buildCommit
          ? 3
          : 2
        : level === 'compatible'
          ? 1
          : 0
    const date = Date.parse(str(doc.generated_at) ?? '')
    const time = Number.isFinite(date) ? date : -Infinity
    if (score > bestScore || (score === bestScore && time > bestTime)) {
      best = item
      bestScore = score
      bestTime = time
    }
  }
  return resolveAgentPriors(best, runtime)
}
