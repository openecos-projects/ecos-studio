import { stepTitleFor } from '@/i18n/steps'
import { computed, reactive, type InjectionKey } from 'vue'
import { StepEnum } from '@/api/type'
import { eccFlowStepKey, type EccWorkspaceParameterRecord } from '@ecos-studio/shared'
import {
  cloneParameterValue,
  parameterValueSignature,
  toStepParameterMeta,
  type StepParameterMeta,
} from './stepConfigMetadata'

type Values = Record<string, unknown>

export interface StagedParameterChange {
  step: StepEnum
  stepLabel: string
  persistedStepId: string
  param: string
  applies?: string
  firstAffected?: string | null
  baseRevision: number | null
  committedValue: unknown
  after: unknown
}

export interface ExternalParameterConflict {
  param: string
  after: unknown
  liveValue: unknown
}

interface StepDraft {
  persistedStepId: string
  baseline: Values
  metadata: Record<string, StepParameterMeta>
  revision: number | null
}

export function runtimeConfigurationStep(step: StepEnum): StepEnum {
  return step === StepEnum.FLOORPLAN ? StepEnum.PRE_FLOORPLAN : step
}

// In ECC 4aca99e5 all place.* schemas have a primary DreamPlace config target.
export function isStepScopedParameter(param: string): boolean {
  return param.startsWith('place.')
}

export function workspaceParameterKey(step: string, param: string): string {
  if (!isStepScopedParameter(param)) return param
  const stepId = eccFlowStepKey(step) === 'placement' ? 'placement' : step
  return `${stepId}:${param}`
}

function overrideKey(stepId: string, param: string) {
  return isStepScopedParameter(param) ? `${stepId}:${param}` : param
}

export function externalParameterConflicts(
  changes: readonly Pick<StagedParameterChange, 'param' | 'committedValue' | 'after'>[],
  live: Values,
): ExternalParameterConflict[] {
  return changes.flatMap(({ param, committedValue, after }) =>
    parameterValueSignature(live[param]) === parameterValueSignature(committedValue)
      ? []
      : [{ param, after, liveValue: live[param] }],
  )
}

export function splitStepParameterPatch(patch: Values) {
  const entries = Object.entries(patch)
  const parameters = Object.fromEntries(entries.filter(([, value]) => value !== null))
  const unsetParameters = entries.flatMap(([key, value]) => (value === null ? [key] : []))
  return { parameters, ...(unsetParameters.length ? { unsetParameters } : {}) }
}

export function restoredInheritedParameters(
  records: readonly EccWorkspaceParameterRecord[],
  unsetParameters: readonly string[],
): string[] {
  return records
    .filter(
      ({ param, value, source }) =>
        unsetParameters.includes(param) && value != null && source !== 'workspace',
    )
    .map(({ param }) => param)
}

export function createStepConfigSession() {
  const entries = reactive(new Map<StepEnum, StepDraft>())
  const overrides = reactive(new Map<string, StagedParameterChange>())

  function load(
    step: StepEnum,
    persistedStepId: string,
    revision: number | null,
    baseline: Values,
    metadata: Record<string, StepParameterMeta>,
  ) {
    entries.set(step, {
      persistedStepId,
      revision,
      baseline: cloneParameterValue(baseline),
      metadata: { ...metadata },
    })
    // An open draft can survive an ECC refresh. Keep the staged value but
    // use the latest flow boundary when the user confirms invalidation.
    for (const [key, meta] of Object.entries(metadata)) {
      const staged = overrides.get(overrideKey(persistedStepId, key))
      if (staged) staged.firstAffected = meta.firstAffected
    }
  }

  function draftFor(step: StepEnum) {
    const entry = entries.get(step)
    if (!entry) return
    const draft = cloneParameterValue(entry.baseline)
    for (const param of Object.keys(entry.metadata)) {
      const override = overrides.get(overrideKey(entry.persistedStepId, param))
      if (override) draft[param] = cloneParameterValue(override.after)
    }
    return draft
  }

  function updateDraft(step: StepEnum, draft: Values) {
    const entry = entries.get(step)
    if (!entry) return
    for (const [param, meta] of Object.entries(entry.metadata)) {
      if (!Object.prototype.hasOwnProperty.call(draft, param)) continue
      const key = overrideKey(entry.persistedStepId, param)
      const existing = overrides.get(key)
      const after = draft[param]
      const liveValue = entry.baseline[param]
      const signature = parameterValueSignature(after)
      if (existing && signature === parameterValueSignature(existing.after)) continue
      if (signature === parameterValueSignature(liveValue)) {
        overrides.delete(key)
        continue
      }
      if (existing) {
        existing.after = cloneParameterValue(after)
        continue
      }
      overrides.set(key, {
        step,
        stepLabel: stepTitleFor(step),
        persistedStepId: entry.persistedStepId,
        param,
        applies: meta.applies,
        firstAffected: meta.firstAffected,
        baseRevision: entry.revision,
        committedValue: cloneParameterValue(liveValue),
        after: cloneParameterValue(after),
      })
    }
  }

  const pending = computed(() => {
    const grouped = new Map<StepEnum, StagedParameterChange[]>()
    for (const change of overrides.values()) {
      const changes = grouped.get(change.step) ?? []
      changes.push(change)
      grouped.set(change.step, changes)
    }
    return grouped
  })

  function changesFor(step: StepEnum) {
    const entry = entries.get(step)
    if (!entry) return []
    return Object.keys(entry.metadata).flatMap((param) => {
      const change = overrides.get(overrideKey(entry.persistedStepId, param))
      return change ? [change] : []
    })
  }

  const conflicts = computed(() => {
    const latest = new Map<string, StepDraft>()
    for (const [step, entry] of entries) {
      for (const change of changesFor(step)) {
        const key = overrideKey(entry.persistedStepId, change.param)
        const entryRevision = entry.revision ?? -1
        if (entryRevision < (change.baseRevision ?? -1)) continue
        if (entryRevision >= (latest.get(key)?.revision ?? -1)) latest.set(key, entry)
      }
    }
    return [...latest].flatMap(([key, entry]) =>
      externalParameterConflicts([overrides.get(key)!], entry.baseline),
    )
  })

  function discard(step: StepEnum) {
    for (const change of changesFor(step)) {
      overrides.delete(overrideKey(change.persistedStepId, change.param))
    }
  }

  function discardAll() {
    overrides.clear()
  }

  function clear() {
    entries.clear()
    discardAll()
  }

  function rebase(changes: readonly StagedParameterChange[], revision: number) {
    for (const change of changes) change.baseRevision = revision
  }

  function markSaved(
    changes: readonly StagedParameterChange[],
    effectiveParameters: readonly EccWorkspaceParameterRecord[] = [],
  ) {
    for (const change of changes) {
      const key = overrideKey(change.persistedStepId, change.param)
      const effective = effectiveParameters.find(({ param }) => param === change.param)
      for (const entry of entries.values()) {
        const meta = entry.metadata[change.param]
        if (!meta || overrideKey(entry.persistedStepId, change.param) !== key) continue
        if (effective) {
          entry.baseline[change.param] = cloneParameterValue(effective.value)
          entry.metadata[change.param] = toStepParameterMeta(effective)
        } else if (change.after !== null) {
          entry.baseline[change.param] = cloneParameterValue(change.after)
          entry.metadata[change.param] = {
            ...meta,
            committedValue: cloneParameterValue(change.after),
            source: 'workspace',
          }
        }
      }
      if (overrides.get(key) === change) overrides.delete(key)
    }
  }

  function metadataFor(step: StepEnum) {
    return entries.get(step)?.metadata
  }

  return {
    pending,
    conflicts,
    load,
    draftFor,
    metadataFor,
    updateDraft,
    changesFor,
    discard,
    discardAll,
    clear,
    rebase,
    markSaved,
  }
}

export const stepConfigSessionKey: InjectionKey<
  ReturnType<typeof createStepConfigSession>
> = Symbol('step-config-session')
