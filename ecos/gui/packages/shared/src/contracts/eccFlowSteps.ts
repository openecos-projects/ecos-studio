/**
 * Canonical ECC flow step catalog shared by the Electron main process and the
 * renderer. The Python counterpart is `ECCStepName`
 * (ecos/agent/src/ecos_agent/ecc_contracts.py) — keep the entries and their
 * order identical. The joint contract lives in `ecos/agent/docs/ecc-agent-rpc.md`.
 */
export const ECC_FLOW_STEPS = [
  'Synthesis',
  'lec',
  'preFloorplan',
  'macroPlacement',
  'postFloorplan',
  'preplace',
  'place',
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
] as const

export type EccFlowStep = (typeof ECC_FLOW_STEPS)[number]

export const ECC_FLOW_STEP_SET: ReadonlySet<string> = new Set(ECC_FLOW_STEPS)

export const ECC_CATALOG_END_STEP: EccFlowStep = ECC_FLOW_STEPS[ECC_FLOW_STEPS.length - 1]

/** Default tool names when extending a short source flow to the catalog end. */
export const ECC_DEFAULT_STEP_TOOLS: Record<EccFlowStep, string> = {
  Synthesis: 'yosys',
  lec: 'kepler_formal',
  preFloorplan: 'ecc',
  macroPlacement: 'dreamplace',
  postFloorplan: 'ecc',
  preplace: 'sizer',
  place: 'dreamplace',
  diff_sizing: 'dreamplace',
  CTS: 'ecc',
  legalization: 'dreamplace',
  'Timing optimization': 'sizer',
  route: 'ecc',
  drc: 'ecc',
  antennaCheck: 'ecc',
  lvs: 'ecc',
  filler: 'ecc',
  postRouteLec: 'kepler_formal',
  RCX: 'ecc',
  sta: 'ecc',
  powerAnalysis: 'ecc',
  emir: 'ecc',
  Harden: 'ecc',
}

/**
 * The names ECC persists for these stage ids (`ecc/chipcompiler/data/types.py`),
 * pinned by `ecos/agent/docs/ecc-agent-rpc.md`. ECC renamed its persisted step
 * names in `feat(runtime)!: add step workers` (#380); the stage ids above are
 * the spellings ECOS speaks internally, so every call that names a step to ECC
 * goes through {@link persistedStepName} instead of comparing one spelling.
 *
 * Python counterpart: `ECC_PERSISTED_STEP_NAMES`
 * (ecos/agent/src/ecos_agent/ecc_contracts.py) — keep entries and values
 * identical. The golden contract both suites pin to is
 * `ecos/agent/tests/optimization/fixtures/persisted_step_names.json`.
 */
export const ECC_PERSISTED_STEP_NAMES: Readonly<
  Record<EccFlowStep | 'Floorplan', string>
> = {
  Synthesis: 'synthesis',
  lec: 'lec',
  preFloorplan: 'pre_floorplan',
  macroPlacement: 'macro_placement',
  postFloorplan: 'post_floorplan',
  preplace: 'preplace',
  place: 'placement',
  diff_sizing: 'diff_sizing',
  CTS: 'cts',
  legalization: 'legalization',
  'Timing optimization': 'timing_optimization',
  route: 'routing',
  filler: 'filler',
  lvs: 'lvs',
  drc: 'drc',
  antennaCheck: 'antenna_check',
  postRouteLec: 'post_route_lec',
  RCX: 'rcx',
  sta: 'sta',
  powerAnalysis: 'power_analysis',
  emir: 'emir',
  Harden: 'harden',
  // The shared floorplan configuration key: an RPC candidate target that is
  // not a flow step.
  Floorplan: 'floorplan',
}

/**
 * Candidate targets ECC's runtime refuses to execute, with the reason it
 * reports. Mirrors the `enabled: False` entries of `CANDIDATE_TARGET_BACKENDS`
 * (`ecc/agent/data/candidate_registry.py`) — keep keys and reason strings
 * identical. Rerun/run target pickers grey these out instead of letting a
 * selection fail at execution time.
 */
export const ECC_DISABLED_RERUN_TARGETS: Readonly<Partial<Record<EccFlowStep, string>>> =
  {
    filler: 'ECC filler backend is not implemented in the current runtime',
  }

/**
 * The step name ECC persists for an RPC-level stage id.
 *
 * Unpinned names (`lec@synthesis`) pass through unchanged: they are already
 * ECC names. Idempotent, so payloads that already carry persisted names (the
 * Python agent adapter) are sent byte-identically. Mirrors Python's
 * `persisted_step_name` in `ecos/agent/src/ecos_agent/ecc_contracts.py`.
 */
export function persistedStepName(stage: string): string {
  return ECC_PERSISTED_STEP_NAMES[stage as EccFlowStep | 'Floorplan'] ?? stage
}

/**
 * Whether a `home/flow.json` step name is *stage* under either spelling
 * (`place` / `placement`). Mirrors Python's `matches_flow_step_name` in
 * `ecos/agent/src/ecos_agent/ecc_contracts.py`: the agent API speaks the
 * RPC-era stage ids while ledgers record whichever spelling their era used.
 */
export function flowStepNameMatches(name: unknown, stage: string): boolean {
  return typeof name === 'string' && (name === stage || name === persistedStepName(stage))
}
