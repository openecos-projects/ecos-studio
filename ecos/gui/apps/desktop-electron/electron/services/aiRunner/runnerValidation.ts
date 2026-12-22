import {
  AUTOPILOT_GOAL_MODES,
  AUTOPILOT_RTL_POLICIES,
  AUTOPILOT_START_MODES,
} from '@ecos/ai-core/autopilot'
import { PPA_SEARCH_MODES, PPA_PREFERENCES } from '@ecos/ai-core/ppa'
import {
  isForbiddenTuningParam,
  isProtectedWorkspaceParameter,
} from '@ecos/ai-core/tuning'
import { isAbsolute } from 'node:path'
import { redactCopilotText } from '@ecos/ai-core'
import {
  ECC_FLOW_STEPS,
  persistedStepName,
  type AutopilotStartRequest,
  type TuningStartRequest,
  type TuningCandidateProposal,
} from '@ecos-studio/shared'
import { isPathWithinRoot } from '../pathScope'
import { workspaceRelativePath } from '../studioSourcesJail'
import { checkRtlPath } from '../rtlPatch'

const RTL_SOURCE_FILE_RE = /\.(?:sv|v|vh|svh|f|flist)$/i

export function validateRtlSourcePath(projectRoot: string, path: string) {
  safeText(path, 4096)
  if (path.includes('\0') || path.split(/[/\\]/).includes('..')) {
    throw Error('Invalid runner input')
  }
  const isFilelist = /\.(?:f|flist)$/i.test(path)
  if (isAbsolute(path) && !isPathWithinRoot(path, projectRoot)) {
    check(RTL_SOURCE_FILE_RE.test(path))
    return
  }
  const rel = workspaceRelativePath(projectRoot, path)
  if (!isFilelist) checkRtlPath(rel)
}

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Invalid runner input')
}
export function fields(
  input: unknown,
  names: string,
): asserts input is Record<string, unknown> {
  check(
    input &&
      typeof input === 'object' &&
      !Array.isArray(input) &&
      [Object.prototype, null].includes(Object.getPrototypeOf(input)) &&
      Object.keys(input).every((k) => names.split(' ').includes(k)),
  )
}
export function safeText(s: unknown, limit = 256): asserts s is string {
  check(
    typeof s === 'string' &&
      s.trim() &&
      s.length <= limit &&
      !/\p{Cc}/u.test(s) &&
      redactCopilotText(s) === s,
  )
}
export function identifier(id: unknown): asserts id is string {
  safeText(id, 96)
  check(/^[a-zA-Z0-9_][\w.@+-]*$/.test(id))
}
const steps = ECC_FLOW_STEPS.map(persistedStepName)
export function stepRange(from: string, to: string) {
  const i = steps.indexOf(persistedStepName(from))
  check(i >= 0 && steps.indexOf(persistedStepName(to)) >= i)
}
function targets(t: unknown, tuning = false) {
  fields(
    t,
    'targetFrequencyMhz minSetupWnsNs minHoldWnsNs maxDieAreaUm2 maxDrcCount maxPowerMw maxTdrcCount maxIrDropMv notes' +
      (tuning ? ' objective fromStep toStep ppaPreference' : ''),
  )
  for (const [k, v] of Object.entries(t)) {
    if (v == null) continue
    if (k === 'notes') {
      if (v !== '') safeText(v, 1024)
    } else if (k === 'objective')
      check(
        ['balanced', 'area', 'timing', 'power'].includes(String(v)) &&
          typeof v === 'string',
      )
    else if (k === 'ppaPreference') check(PPA_PREFERENCES.some((p) => p === v))
    else if (k === 'fromStep' || k === 'toStep') identifier(v)
    else
      check(
        typeof v === 'number' && Number.isFinite(v) && (v >= 0 || k.startsWith('min')),
      )
  }
}
function budget(b: unknown, tuning: boolean) {
  if (b === undefined) return
  fields(
    b,
    'maxWallSec ' +
      (tuning
        ? 'mode enableSynthesisScreen enablePreRouteCongestionGate maxRounds candidatesPerRound stagnationLimit enableStagePruning'
        : 'maxRepairRounds'),
  )
  for (const [k, v] of Object.entries(b)) {
    if (k.startsWith('enable')) check(typeof v === 'boolean')
    else if (k === 'mode') check(PPA_SEARCH_MODES.some((m) => m === v))
    else if (k === 'maxWallSec' && v === null && tuning) continue
    else
      check(
        typeof v === 'number' &&
          Number.isSafeInteger(v) &&
          v >= (k === 'maxRepairRounds' ? 0 : 1) &&
          v <= (k === 'maxWallSec' ? 2147483 : k === 'candidatesPerRound' ? 4 : 5),
      )
  }
}
export function validateStart(
  input: AutopilotStartRequest | TuningStartRequest,
  kind: 'tuning' | 'autopilot',
) {
  const tuning = kind === 'tuning'
  fields(
    input as unknown,
    'projectRoot budget idempotencyKey ' +
      (tuning
        ? 'sourceWorkspaceId label plannerMode targets'
        : 'workspaceId goalMode searchMode startMode attachRunId rtlPolicy targetFrequencyMhz hardTargets useMpc66 config ppaPreflight'),
  )
  safeText(input.projectRoot, 4096)
  check(isAbsolute(input.projectRoot))
  if (input.idempotencyKey !== undefined) safeText(input.idempotencyKey)
  budget(input.budget, tuning)
  if ('sourceWorkspaceId' in input && tuning) {
    identifier(input.sourceWorkspaceId)
    if (input.label !== undefined) safeText(input.label)
    check(
      input.plannerMode === undefined ||
        ['auto', 'deterministic', 'step_approval', 'managed_llm'].some(
          (v) => v === input.plannerMode,
        ),
    )
    targets(input.targets, true)
    identifier(input.targets.fromStep)
    identifier(input.targets.toStep)
    stepRange(input.targets.fromStep, input.targets.toStep)
    check(typeof input.targets.objective === 'string')
  } else {
    check(!tuning && 'workspaceId' in input)
    identifier(input.workspaceId)
    check(
      AUTOPILOT_RTL_POLICIES.includes(input.rtlPolicy) &&
        AUTOPILOT_GOAL_MODES.includes(input.goalMode),
    )
    if (input.searchMode !== undefined) check(PPA_SEARCH_MODES.includes(input.searchMode))
    if (input.startMode !== undefined)
      check(AUTOPILOT_START_MODES.includes(input.startMode))
    if (input.attachRunId !== undefined) identifier(input.attachRunId)
    if (input.hardTargets !== undefined) targets(input.hardTargets)
    const c = input.config === undefined ? {} : input.config
    fields(c, 'topModule rtlFiles clockPort noClock frequencyMhz')
    for (const name of [c.topModule, c.clockPort])
      if (name != null)
        check(typeof name === 'string' && /^[a-zA-Z_][\w$]{0,255}$/.test(name))
    for (const freq of [input.targetFrequencyMhz, c.frequencyMhz])
      if (freq != null)
        check(
          typeof freq === 'number' && freq > 0 && freq <= 10000 && Number.isFinite(freq),
        )
    for (const flag of [input.useMpc66, c.noClock, input.ppaPreflight])
      if (flag !== undefined) check(typeof flag === 'boolean')
    if (c.rtlFiles !== undefined) {
      check(Array.isArray(c.rtlFiles) && c.rtlFiles.length <= 512)
      for (const path of c.rtlFiles) {
        validateRtlSourcePath(input.projectRoot, path)
      }
    }
  }
}
export function validateProposals(
  input: unknown,
  max: number,
): asserts input is TuningCandidateProposal[] {
  check(Array.isArray(input) && input.length > 0 && input.length <= max)
  for (const p of input) {
    fields(p, 'label rationale sets fromStep parentWorkspaceId')
    safeText(p.label)
    safeText(p.rationale, 1024)
    if (p.fromStep != null) identifier(p.fromStep)
    if (p.parentWorkspaceId != null) identifier(p.parentWorkspaceId)
    check(Array.isArray(p.sets) && p.sets.length > 0 && p.sets.length <= 16)
    const seen = new Set<string>()
    for (const set of p.sets) {
      safeText(set)
      const [name, value, extra] = set.split('=')
      const parts = name.split(':')
      const knob = parts.pop()!
      check(
        parts.length === 0 ||
          (parts.length === 1 &&
            [
              'placement',
              'cts',
              'pre_floorplan',
              'synthesis',
              'timing_optimization',
            ].includes(parts[0])),
      )
      check(!seen.has(knob) && extra === undefined && value)
      check(!isForbiddenTuningParam(name) && !isProtectedWorkspaceParameter(knob, value))
      seen.add(knob)
      if (knob === 'qor.profile')
        check(
          ['balanced', 'timing_critical', 'low_power', 'area_optimized'].includes(value),
        )
      else if (knob === 'synthesis.strategy')
        check(/^(?:DELAY (?:\d|1[0-3])|AREA (?:\d|1[0-2])|BALANCE [0-7])$/.test(value))
      else if (knob === 'place.timing_objective_lane')
        check(
          ['timing_only', 'timing', 'timing_slew_cap', 'balanced', 'wirelength'].includes(
            value,
          ),
        )
      else if (knob === 'timing_opt.vt_suffixes' || knob === 'sizer.vt_suffixes') {
        let parsed: unknown
        try {
          parsed = JSON.parse(value)
        } catch {
          check(false)
        }
        check(
          Array.isArray(parsed) &&
            parsed.length > 0 &&
            parsed.length <= 4 &&
            parsed.every(
              (item) => typeof item === 'string' && /^_9T(?:LVT|SVT|HVT)$/.test(item),
            ),
        )
      } else if (
        [
          'route.RT.-enable_timing',
          'route.enable_timing',
          'place.routability_opt_flag',
        ].includes(knob)
      )
        check(['true', 'false', '0', '1'].includes(value))
      else {
        check(/^\d{1,6}(?:\.\d{1,9})?$/.test(value))
        const number = Number(value)
        const range = knobBounds.get(knob)
        check(
          range &&
            number >= range[0] &&
            number <= range[1] &&
            (!range[2] || Number.isInteger(number)),
        )
      }
    }
  }
}
const knobBounds = new Map<string, [number, number, boolean?]>([
  ['floorplan.core_util', [0.01, 1]],
  ['floorplan.aspect_ratio', [0.1, 10]],
  ['place.target_density', [0.1, 1]],
  ['place.stop_overflow', [0, 1]],
  ['place.cell_padding_sites', [0, 64, true]],
  ['cts.max_fanout', [1, 200, true]],
  ['cts.skew_bound', [0, 10]],
  ['timing_opt.hold_margin', [0, 2]],
  ['qor.power_budget_w', [0, 10000]],
])
