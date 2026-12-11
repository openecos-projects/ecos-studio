import type { DesignSpecTargets } from '@ecos-studio/shared'
import { specCriteria } from './specContract'

export function normalizeDesignSpecDraft(
  draft: DesignSpecTargets | null | undefined,
): DesignSpecTargets | null {
  if (!draft) return null
  const normalized: DesignSpecTargets = {}
  let hasAny = false

  for (const criterion of specCriteria) {
    const value = draft[criterion.target]
    if (typeof value === 'number' && Number.isFinite(value)) {
      normalized[criterion.target] = value
      hasAny = true
    }
  }

  const notes = draft.notes?.trim()
  if (notes) {
    normalized.notes = notes
    hasAny = true
  }

  return hasAny ? normalized : null
}

export function countConfiguredSpecTargets(
  draft: DesignSpecTargets | null | undefined,
): number {
  if (!draft) return 0
  return specCriteria.filter(({ target }) => {
    const value = draft[target]
    return typeof value === 'number' && Number.isFinite(value)
  }).length
}

export function recommendedSpecDraft(
  current: DesignSpecTargets | null | undefined,
  defaultFrequencyMhz?: number | null,
): DesignSpecTargets {
  const frequency =
    typeof current?.targetFrequencyMhz === 'number' &&
    Number.isFinite(current.targetFrequencyMhz)
      ? current.targetFrequencyMhz
      : typeof defaultFrequencyMhz === 'number' &&
          Number.isFinite(defaultFrequencyMhz) &&
          defaultFrequencyMhz > 0
        ? defaultFrequencyMhz
        : 100
  return {
    ...current,
    targetFrequencyMhz: frequency,
    minSetupWnsNs: 0,
    minHoldWnsNs: 0,
    maxDrcCount: 0,
  }
}
