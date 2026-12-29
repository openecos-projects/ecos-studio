import { ECC_POST_HARDEN_STEPS } from './eccStepDirectories.ts'

/**
 * Canonical ECC flow step catalog shared by the Electron main process and the
 * renderer. Keep this list in ECC flow order.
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

/** Range-only requests can include EMIR without enumerating intermediate steps. */
export function rtl2gdsRangeIncludesEmir(from?: string, to?: string): boolean {
  const afterEmir = (step: string) =>
    step.toLowerCase() === 'harden' ||
    ECC_POST_HARDEN_STEPS.some((name) => name === step.toLowerCase())
  return (
    (!from || !afterEmir(from)) && (!to || to.toLowerCase() === 'emir' || afterEmir(to))
  )
}

/** Default tool names when extending a short source flow to the catalog end. */
export const ECC_DEFAULT_STEP_TOOLS: Record<EccFlowStep, string> = {
  Synthesis: 'yosys',
  lec: 'kepler_formal',
  preFloorplan: 'ecc',
  macroPlacement: 'ecc',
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
 * The names ECC persists for these stage ids (`ecc/chipcompiler/data/types.py`).
 * ECC renamed its persisted step
 * names in `feat(runtime)!: add step workers` (#380); the stage ids above are
 * the spellings ECOS speaks internally, so every call that names a step to ECC
 * goes through {@link persistedStepName} instead of comparing one spelling.
 *
 * The contract test checks the mapping against `fixtures/persisted_step_names.json`.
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
 * The step name ECC persists for an RPC-level stage id.
 *
 * Unpinned names (`lec@synthesis`) pass through unchanged: they are already
 * ECC names, so converting an already persisted name leaves it unchanged.
 */
export function persistedStepName(stage: string): string {
  return ECC_PERSISTED_STEP_NAMES[stage as EccFlowStep | 'Floorplan'] ?? stage
}

/**
 * Whether a `home/flow.json` step name is *stage* under either spelling
 * (`place` or `placement`).
 */
export function flowStepNameMatches(name: unknown, stage: string): boolean {
  return typeof name === 'string' && (name === stage || name === persistedStepName(stage))
}
