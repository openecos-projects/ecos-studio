import { isRetiredEccFlowStep } from './eccRetiredSteps.ts'

/**
 * Canonical ECC step-directory vocabulary shared by the Electron main process
 * and the renderer.
 *
 * The contract test checks these rows against `fixtures/step_directories.json`.
 * Directory resolution follows
 * ECC `chipcompiler/data/step/directories.py` semantics: a step is addressed
 * by the `directory` its `home/flow.json` record carries — spellings here are
 * fallbacks for trees without recorded directories, never hard overrides.
 */

/** One ECC step's directory vocabulary across naming eras. */
interface EccStepDirectoryRow {
  /** The step name ECC persists in `home/flow.json` after the rename (`cts`). */
  readonly persisted: string
  /** The EDA tool the step runs on (`placeopt` in `cts_placeopt`). */
  readonly tool: string
  /** Unindexed step-directory stem after the rename (`cts_placeopt`). */
  readonly base: string
  /** Alternative or historical directory stems, including optional macro tools. */
  readonly legacy: readonly string[]
}

/** Rows keyed by the ECC flow step id (`home/flow.json` names before the rename). */
export const ECC_STEP_DIRECTORIES: Readonly<Record<string, EccStepDirectoryRow>> = {
  Synthesis: {
    persisted: 'synthesis',
    tool: 'yosys',
    base: 'synthesis_yosys',
    legacy: ['Synthesis_yosys'],
  },
  lec: { persisted: 'lec', tool: 'kepler_formal', base: 'lec_kepler_formal', legacy: [] },
  preFloorplan: {
    persisted: 'pre_floorplan',
    tool: 'ecc',
    base: 'pre_floorplan_ecc',
    legacy: ['preFloorplan_ecc'],
  },
  macroPlacement: {
    persisted: 'macro_placement',
    tool: 'ecc',
    base: 'macro_placement_ecc',
    legacy: [
      'macro_placement_placeopt',
      'macroPlacement_dreamplace',
      'macro_placement_dreamplace',
    ],
  },
  postFloorplan: {
    persisted: 'post_floorplan',
    tool: 'ecc',
    base: 'post_floorplan_ecc',
    legacy: ['postFloorplan_ecc'],
  },
  preplace: {
    persisted: 'preplace',
    tool: 'sizer',
    base: 'preplace_sizer',
    legacy: ['preplace_sizer'],
  },
  place: {
    persisted: 'placement',
    tool: 'placeopt',
    base: 'placement_placeopt',
    legacy: ['placement_dreamplace', 'place_dreamplace'],
  },
  diff_sizing: {
    persisted: 'diff_sizing',
    tool: 'dreamplace',
    base: 'diff_sizing_dreamplace',
    legacy: ['diff_sizing_dreamplace'],
  },
  CTS: {
    persisted: 'cts',
    tool: 'placeopt',
    base: 'cts_placeopt',
    legacy: ['cts_ecc', 'CTS_ecc'],
  },
  legalization: {
    persisted: 'legalization',
    tool: 'dreamplace',
    base: 'legalization_dreamplace',
    legacy: ['legalization_dreamplace'],
  },
  'Timing optimization': {
    persisted: 'timing_optimization',
    tool: 'sizer',
    base: 'timing_optimization_sizer',
    legacy: ['timing_optimization_sizer'],
  },
  route: {
    persisted: 'routing',
    tool: 'placeopt',
    base: 'routing_placeopt',
    legacy: ['routing_ecc', 'route_ecc'],
  },
  filler: {
    persisted: 'filler',
    tool: 'ecc',
    base: 'filler_ecc',
    legacy: ['filler_ecc'],
  },
  lvs: { persisted: 'lvs', tool: 'ecc', base: 'lvs_ecc', legacy: ['lvs_ecc'] },
  drc: { persisted: 'drc', tool: 'ecc', base: 'drc_ecc', legacy: ['drc_ecc'] },
  antennaCheck: {
    persisted: 'antenna_check',
    tool: 'ecc',
    base: 'antenna_check_ecc',
    legacy: ['antennaCheck_ecc'],
  },
  postRouteLec: {
    persisted: 'post_route_lec',
    tool: 'kepler_formal',
    base: 'post_route_lec_kepler_formal',
    legacy: ['postRouteLec_kepler_formal', 'postRouteLec_yosys_lec'],
  },
  RCX: { persisted: 'rcx', tool: 'ecc', base: 'rcx_ecc', legacy: ['RCX_ecc'] },
  sta: { persisted: 'sta', tool: 'ecc', base: 'sta_ecc', legacy: ['sta_ecc'] },
  powerAnalysis: {
    persisted: 'power_analysis',
    tool: 'ecc',
    base: 'power_analysis_ecc',
    legacy: ['powerAnalysis_ecc'],
  },
  emir: { persisted: 'emir', tool: 'ecc', base: 'emir_ecc', legacy: ['emir_ecc'] },
  Harden: {
    persisted: 'harden',
    tool: 'ecc',
    base: 'harden_ecc',
    legacy: ['Harden_ecc'],
  },
  diff_opt: {
    persisted: 'diff_opt',
    tool: 'dreamplace',
    base: 'diff_opt_dreamplace',
    legacy: [],
  },
  defview: { persisted: 'defview', tool: 'ecc', base: 'defview_ecc', legacy: [] },
}

/**
 * The canonical rtl2gds chain position of each step (1-based).
 *
 * Owned by ECC `chipcompiler/rtl2gds/builder.py::_RTL2GDS_CHAIN`. ECC prefixes
 * recorded step directories with the step's position in the flow it built
 * (`05_placement_placeopt`), and that position is ledger-local: inserted or
 * skipped steps renumber it. This table is therefore only the canonical
 * full-flow fallback spelling; a recorded `directory` always wins.
 */
export const ECC_STEP_FLOW_INDEX: Readonly<Record<string, number>> = {
  Synthesis: 1,
  preFloorplan: 2,
  macroPlacement: 3,
  postFloorplan: 4,
  place: 5,
  CTS: 6,
  route: 7,
  filler: 8,
  lvs: 9,
  drc: 10,
  antennaCheck: 11,
  postRouteLec: 12,
  RCX: 13,
  sta: 14,
  powerAnalysis: 15,
  emir: 16,
  Harden: 17,
}

// Only used when a historical ledger omits the directory for a requested step.
const legacyChain: readonly string[] = [
  'Synthesis',
  'preFloorplan',
  'macroPlacement',
  'postFloorplan',
  'preplace',
  'place',
  'diff_opt',
  'diff_sizing',
  'CTS',
  'legalization',
  'Timing optimization',
  'route',
  'filler',
  'lvs',
  'drc',
  'antennaCheck',
  'postRouteLec',
  'RCX',
  'sta',
  'powerAnalysis',
  'emir',
  'Harden',
]

/** Optional KLayout artifacts. Their presence does not authorize running a step. */
export const ECC_POST_HARDEN_STEPS = [
  'chip_finish',
  'dummy_fill',
  'gds_drc',
  'density_check',
  'gds_antenna',
  'gds_lvs',
] as const

export const ECC_POST_HARDEN_STEP_DIRECTORIES: Readonly<
  Record<string, EccStepDirectoryRow>
> = Object.fromEntries(
  ECC_POST_HARDEN_STEPS.map((persisted) => [
    persisted,
    { persisted, tool: 'klayout', base: persisted + '_klayout', legacy: [] },
  ]),
)

const postHardenIndices = new Map<string, number>(
  ECC_POST_HARDEN_STEPS.map((step, index) => [
    step,
    ECC_STEP_FLOW_INDEX.Harden + 1 + index,
  ]),
)

/** The subset of a `home/flow.json` step record resolution needs. */
export interface EccFlowStepDirectoryRecord {
  readonly name?: unknown
  readonly directory?: unknown
  /** Other persisted record fields (state, runtime, ...) pass through untouched. */
  readonly [key: string]: unknown
}

function normalizeName(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]/g, '')
}

const ROW_BY_NAME: ReadonlyMap<string, { stage: string; row: EccStepDirectoryRow }> =
  (() => {
    const map = new Map<string, { stage: string; row: EccStepDirectoryRow }>()
    for (const [stage, row] of Object.entries({
      ...ECC_STEP_DIRECTORIES,
      ...ECC_POST_HARDEN_STEP_DIRECTORIES,
    })) {
      for (const name of [stage, row.persisted]) {
        const key = normalizeName(name)
        if (key) map.set(key, { stage, row })
      }
    }
    return map
  })()

function directoryRow(step: string): { stage: string; row: EccStepDirectoryRow } {
  const found = ROW_BY_NAME.get(normalizeName(step))
  if (!found) throw new Error(`Unknown ECC step: ${step}`)
  return found
}

/** The pre-rename stem (`place_dreamplace`); equals the base when it never moved. */
function eccStepLegacyDirectory(step: string): string {
  const { stage, row } = directoryRow(step)
  return row.legacy.find((stem) => stem.startsWith(stage + '_')) ?? row.base
}

/**
 * The canonical full-flow directory (`05_placement_placeopt`): the base
 * prefixed with the step's rtl2gds chain position when it has one.
 */
export function eccStepDirectoryCanonical(step: string): string {
  const { stage, row } = directoryRow(step)
  return indexedDirectory(stage, row.base, isRetiredEccFlowStep(stage))
}

function indexedDirectory(
  stage: string,
  stem: string,
  historical: boolean,
  flowSteps?: readonly EccFlowStepDirectoryRecord[],
): string {
  let index = historical
    ? [...legacyChain, ...ECC_POST_HARDEN_STEPS].indexOf(stage) + 1
    : (ECC_STEP_FLOW_INDEX[stage] ?? postHardenIndices.get(stage))
  // The 21-step ledger has only one differential stage. The 22-step
  // variant has both diff_opt and diff_sizing before CTS.
  if (historical && flowSteps && index > legacyChain.indexOf('diff_opt') + 1) {
    const names = new Set(flowSteps.map((item) => normalizeName(item.name)))
    if (names.has('diffsizing') && !names.has('diffopt')) index--
  }
  return index ? String(index).padStart(2, '0') + '_' + stem : stem
}

function historicalStem(row: EccStepDirectoryRow): string {
  return row.tool === 'placeopt' ? row.legacy[0] : row.base
}

/** Full 22-step paths for read-only historical report fallbacks. */
export const legacyDirectoryRecords = legacyChain.map((stage) => {
  const row = ECC_STEP_DIRECTORIES[stage]
  return {
    name: row.persisted,
    directory: indexedDirectory(stage, historicalStem(row), true),
  }
})

function recordedDirectory(
  record: EccFlowStepDirectoryRecord | undefined,
): string | null {
  const directory = record?.directory
  if (typeof directory !== 'string') return null
  const name = directory.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop()
  return name && name !== '.' && name !== '..' && !name.includes('\0') ? name : null
}

function recordMatchesRow(
  record: EccFlowStepDirectoryRecord,
  stage: string,
  row: { readonly persisted: string },
): boolean {
  const name = normalizeName(record.name)
  return (
    name !== '' &&
    (name === normalizeName(stage) || name === normalizeName(row.persisted))
  )
}

/**
 * Resolve the step directory a workspace uses, mirroring ECC
 * `data/step/directories.py`.
 *
 * The latest matching record wins. For missing paths, distinguish pre-rename
 * spellings, the old physical chain, and current PlaceOpt ledgers. Only use
 * known tool stems, never an unchecked tool string as a path.
 */
export function resolveEccStepDirectory(
  step: string,
  flowSteps?: readonly EccFlowStepDirectoryRecord[] | null,
): string {
  const { stage, row } = directoryRow(step)
  const record = flowSteps?.findLast((item) => recordMatchesRow(item, stage, row))
  const recorded = recordedDirectory(record)
  if (recorded) return recorded
  if (flowSteps?.length) {
    const indexed = flowSteps.some((item) => recordedDirectory(item))
    const historical =
      isRetiredEccFlowStep(stage) ||
      flowSteps.some(
        (item) =>
          (typeof item.name === 'string' && isRetiredEccFlowStep(item.name)) ||
          item.tool === 'dreamplace' ||
          item.tool === 'sizer' ||
          /_(?:dreamplace|sizer)$|^(?:\d+_)?(?:cts|routing|route)_ecc$/i.test(
            recordedDirectory(item) ?? '',
          ),
      )
    const preRename = record?.name === stage && stage !== row.persisted
    const tool = typeof record?.tool === 'string' ? record.tool.toLowerCase() : ''
    const candidates = [row.base, ...row.legacy]
    const named = preRename ? stage : row.persisted
    const stem =
      candidates.find((candidate) => candidate === named + '_' + tool) ??
      candidates.find((candidate) => candidate === row.persisted + '_' + tool) ??
      (preRename
        ? eccStepLegacyDirectory(stage)
        : historical
          ? historicalStem(row)
          : row.base)
    return indexed ? indexedDirectory(stage, stem, historical, flowSteps) : stem
  }
  return eccStepDirectoryCanonical(step)
}

/** The `analysis` artifact trio of one step under its resolved directory. */
export function eccStepAnalysisPaths(
  step: string,
  flowSteps?: readonly EccFlowStepDirectoryRecord[] | null,
): { metricsPath: string; summaryPath: string; hotspotsPath: string } {
  const directory = resolveEccStepDirectory(step, flowSteps)
  return {
    metricsPath: `${directory}/analysis/qor_metrics.json`,
    summaryPath: `${directory}/analysis/qor_summary.json`,
    hotspotsPath: `${directory}/analysis/qor_hotspots.json`,
  }
}

/** STA's timing-issues report under STA's resolved directory. */
export function eccStaTimingIssuesPath(
  flowSteps?: readonly EccFlowStepDirectoryRecord[] | null,
): string {
  return `${resolveEccStepDirectory('sta', flowSteps)}/analysis/sta_timing_issues.json`
}
