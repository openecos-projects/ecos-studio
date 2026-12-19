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
export interface EccStepDirectoryRow {
  /** The step name ECC persists in `home/flow.json` after the rename (`cts`). */
  readonly persisted: string
  /** The EDA tool the step runs on (`ecc` in `cts_ecc`). */
  readonly tool: string
  /** Unindexed step-directory stem after the rename (`cts_ecc`). */
  readonly base: string
  /**
   * Pre-rename directory stems (`CTS_ecc`), longest-lived first. Empty when
   * the stem never moved.
   */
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
    legacy: ['macroPlacement_dreamplace', 'macro_placement_dreamplace'],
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
    tool: 'dreamplace',
    base: 'placement_dreamplace',
    legacy: ['place_dreamplace'],
  },
  diff_sizing: {
    persisted: 'diff_sizing',
    tool: 'dreamplace',
    base: 'diff_sizing_dreamplace',
    legacy: ['diff_sizing_dreamplace'],
  },
  CTS: { persisted: 'cts', tool: 'ecc', base: 'cts_ecc', legacy: ['CTS_ecc'] },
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
    tool: 'ecc',
    base: 'routing_ecc',
    legacy: ['route_ecc'],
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
 * (`06_placement_dreamplace`), and that position is ledger-local: inserted or
 * skipped steps renumber it. This table is therefore only the canonical
 * full-flow fallback spelling; a recorded `directory` always wins.
 */
export const ECC_STEP_FLOW_INDEX: Readonly<Record<string, number>> = {
  Synthesis: 1,
  preFloorplan: 2,
  macroPlacement: 3,
  postFloorplan: 4,
  preplace: 5,
  place: 6,
  diff_opt: 7,
  diff_sizing: 8,
  CTS: 9,
  legalization: 10,
  'Timing optimization': 11,
  route: 12,
  filler: 13,
  lvs: 14,
  drc: 15,
  antennaCheck: 16,
  postRouteLec: 17,
  RCX: 18,
  sta: 19,
  powerAnalysis: 20,
  emir: 21,
  Harden: 22,
}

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

/**
 * Whether *step* names a step of the shared ECC catalog, under either
 * spelling. Steps outside it (`Floorplan`, `lec@synthesis`, dynamic ids) have
 * no pinned directory vocabulary; callers keep their own fallback for them.
 */
export function isEccFlowStepName(step: string): boolean {
  return ROW_BY_NAME.has(normalizeName(step))
}

/** The unindexed step-directory stem (`placement_dreamplace`). */
export function eccStepDirectoryBase(step: string): string {
  return directoryRow(step).row.base
}

/** The pre-rename stem (`place_dreamplace`); equals the base when it never moved. */
export function eccStepLegacyDirectory(step: string): string {
  const { row } = directoryRow(step)
  return row.legacy[0] ?? row.base
}

/**
 * The canonical full-flow directory (`06_placement_dreamplace`): the base
 * prefixed with the step's rtl2gds chain position when it has one.
 */
export function eccStepDirectoryCanonical(step: string): string {
  const { stage, row } = directoryRow(step)
  const index = ECC_STEP_FLOW_INDEX[stage] ?? postHardenIndices.get(stage)
  return index === undefined ? row.base : `${String(index).padStart(2, '0')}_${row.base}`
}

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
 * 1. the latest matching `home/flow.json` record supplies the directory;
 * 2. a record that predates the rename (`place`) keeps the pre-rename stems
 *    (`place_dreamplace`) and one that names the step in the persisted
 *    spelling (`placement`) keeps the unindexed post-rename stem
 *    (`placement_dreamplace`) — the static stand-in for the Python owner's
 *    presence-aware fallback over these same stems;
 * 3. otherwise the canonical post-rename spelling.
 */
export function resolveEccStepDirectory(
  step: string,
  flowSteps?: readonly EccFlowStepDirectoryRecord[] | null,
): string {
  const { stage, row } = directoryRow(step)
  const record = flowSteps?.findLast((item) => recordMatchesRow(item, stage, row))
  const recorded = recordedDirectory(record)
  if (recorded) return recorded
  if (flowSteps?.length && !flowSteps.some((item) => recordedDirectory(item))) {
    const persistedSpelling =
      typeof record?.name === 'string' && record.name === row.persisted
    return persistedSpelling ? row.base : (row.legacy[0] ?? row.base)
  }
  return eccStepDirectoryCanonical(step)
}

/**
 * The step name the ledger persists for a step (`cts`), mirroring the Python
 * owner's `StepDirectoryLayout.step_name`: ECC names per-step files after it
 * (`feature/cts.step.json`, `output/<design>_harden.gds`), and a pre-rename
 * tree kept the RPC-era spelling in those names (`CTS.step.json`,
 * `<design>_Harden.gds`).
 */
export function resolveEccStepName(
  step: string,
  flowSteps?: readonly EccFlowStepDirectoryRecord[] | null,
): string {
  const found = ROW_BY_NAME.get(normalizeName(step))
  const stage = found?.stage ?? step
  const persisted = found?.row.persisted ?? step
  const records = flowSteps ?? []
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index]
    if (record && recordMatchesRow(record, stage, found?.row ?? { persisted })) {
      return typeof record.name === 'string' && record.name !== ''
        ? record.name
        : persisted
    }
  }
  if (records.length && records.some((record) => recordedDirectory(record)))
    return persisted
  return step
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
