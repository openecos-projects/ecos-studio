import { shallowReactive } from 'vue'
import type { ChecklistFinding } from '@ecos-studio/shared'

type StepKey = {
  workspacePath: string
  workspaceRevision?: number
  stepId: string
}

export type AdvisoryAcknowledgementKey = StepKey & { itemId: string }

type Acknowledgement = { reason: string }
type StepAcknowledgements = Map<string, Acknowledgement>

const acknowledgements = shallowReactive(new Map<string, StepAcknowledgements>())

function storageKey({ workspacePath, workspaceRevision, stepId }: StepKey): string {
  return (
    'ecos:advisory-acknowledgements:' +
    JSON.stringify([workspacePath, workspaceRevision ?? null, stepId])
  )
}

function readStep(key: string): StepAcknowledgements {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]')
    if (Array.isArray(stored)) {
      return new Map(
        stored.flatMap((entry) =>
          Array.isArray(entry) &&
          typeof entry[0] === 'string' &&
          typeof entry[1] === 'string'
            ? [[entry[0], { reason: entry[1] }] as const]
            : [],
        ),
      )
    }
  } catch {
    // Storage can be unavailable in this renderer.
  }
  return new Map()
}

function getStep(key: string): StepAcknowledgements {
  return acknowledgements.get(key) ?? readStep(key)
}

function saveStep(key: string, entries: StepAcknowledgements): void {
  acknowledgements.set(key, entries)
  try {
    if (entries.size === 0) {
      window.localStorage.removeItem(key)
    } else {
      window.localStorage.setItem(
        key,
        JSON.stringify(Array.from(entries, ([id, value]) => [id, value.reason])),
      )
    }
  } catch {
    // Keep acknowledgements usable for the current session.
  }
}

export function getAcknowledgement(
  key: AdvisoryAcknowledgementKey,
): Acknowledgement | undefined {
  return getStep(storageKey(key)).get(key.itemId)
}

export function acknowledgeItem(key: AdvisoryAcknowledgementKey, reason = ''): void {
  const stepKey = storageKey(key)
  const entries = new Map(getStep(stepKey))
  entries.set(key.itemId, { reason: reason.trim() })
  saveStep(stepKey, entries)
}

export function clearAcknowledgement(key: AdvisoryAcknowledgementKey): void {
  const stepKey = storageKey(key)
  const entries = new Map(getStep(stepKey))
  entries.delete(key.itemId)
  saveStep(stepKey, entries)
}

export function acknowledgedCountForStep(
  key: StepKey,
  itemIds?: readonly string[],
): number {
  const entries = getStep(storageKey(key))
  return itemIds ? itemIds.filter((id) => entries.has(id)).length : entries.size
}

export function isAdvisoryFinding(finding: ChecklistFinding): boolean {
  return (
    !finding.blocked &&
    ['attention', 'warning'].includes(finding.state.trim().toLowerCase())
  )
}
