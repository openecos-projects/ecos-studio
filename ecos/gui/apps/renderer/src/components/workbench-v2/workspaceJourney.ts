import type { EccRuntimeOperation } from '@ecos-studio/shared'

export const journeyStages = [
  'configReady',
  'synthesis',
  'physical',
  'verification',
  'delivery',
] as const
type JourneyStage = (typeof journeyStages)[number]
export interface JourneyStep {
  id: string
  state: string
  label?: string
}
export type JourneyState =
  | 'ready_to_run'
  | 'awaiting_manual_macros'
  | 'running'
  | 'failed'
  | 'finished'
export const stepToken = (id: string) =>
  id
    .split('@')[0]
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
const synthesis = new Set(['synthesis', 'lec', 'prefloorplan'])
const verification = new Set([
  'lvs',
  'drc',
  'antennacheck',
  'postroutelec',
  'rcx',
  'sta',
  'poweranalysis',
  'emir',
])
const delivery = new Set(['harden', 'signoff'])
const done = (state: string) => ['succeeded', 'warning', 'skipped'].includes(state)
export function engineeringStage(id: string): JourneyStage {
  const token = stepToken(id)
  if (synthesis.has(token)) return 'synthesis'
  if (verification.has(token)) return 'verification'
  return delivery.has(token) ? 'delivery' : 'physical'
}

export function buildWorkspaceJourney(
  steps: readonly JourneyStep[],
  options: {
    configured?: boolean
    running?: boolean
    manualMacros?: boolean
    manualMacroBlocked?: boolean
    failed?: boolean
  } = {},
) {
  const macro = steps.find(({ id }) => stepToken(id) === 'macroplacement')
  const preFloorplanSucceeded = steps.some(
    ({ id, state }) => stepToken(id) === 'prefloorplan' && state === 'succeeded',
  )
  const awaitingMacros =
    preFloorplanSucceeded &&
    Boolean(macro) &&
    (options.manualMacroBlocked === true
      ? !done(macro!.state) && macro!.state !== 'running'
      : options.manualMacros !== false &&
        ['not-started', 'blocked'].includes(macro!.state))
  const current = steps.find(({ state }) => state === 'running')
  const failed = steps.find(({ state }) => state === 'failed')
  const stopped = steps.find(({ state }) => state === 'cancelled')
  const state: JourneyState =
    options.running || current
      ? 'running'
      : awaitingMacros
        ? 'awaiting_manual_macros'
        : failed || options.failed
          ? 'failed'
          : steps.length && steps.every(({ state }) => done(state))
            ? 'finished'
            : 'ready_to_run'
  const next = steps.find(({ state }) => !done(state))
  const activeStage =
    !options.configured && state === 'ready_to_run'
      ? 'configReady'
      : state === 'finished'
        ? 'delivery'
        : engineeringStage(
            (current ?? (awaitingMacros ? macro : failed) ?? next)?.id ?? 'synthesis',
          )
  return {
    state,
    current,
    failed,
    stopped,
    awaitingMacros,
    completed: steps.filter(({ state }) => done(state)).length,
    total: steps.length,
    stages: journeyStages.map((id) => {
      const group = steps.filter((step) => engineeringStage(step.id) === id)
      return {
        id,
        state:
          id === activeStage && state !== 'finished'
            ? 'active'
            : (
                  id === 'configReady'
                    ? Boolean(options.configured)
                    : group.length > 0 && group.every((step) => done(step.state))
                )
              ? 'complete'
              : 'pending',
      }
    }),
  }
}

export function isStoppedOperation(operation?: EccRuntimeOperation) {
  return (
    operation?.state === 'cancelled' ||
    operation?.state === 'interrupted' ||
    (operation?.state === 'failed' &&
      /interrupt|recover/.test(operation.error?.code ?? ''))
  )
}
