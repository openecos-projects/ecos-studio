import { computed, onScopeDispose, ref, watch } from 'vue'
import { getDesktopApi } from '@/platform/desktop'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'

export type ChecklistEvidenceState =
  | { status: 'loading' }
  | { status: 'ready'; text: string; item: unknown }
  | { status: 'unavailable'; code: string }

export function checklistEvidenceLabel(code: string): string {
  if (code === 'ARTIFACT_REFERENCE_MISSING') {
    return 'Evidence is not available for this snapshot: the checklist artifact is not indexed or the file is missing.'
  }
  if (code === 'ARTIFACT_REFERENCE_OUTSIDE_WORKSPACE') {
    return 'Evidence unavailable: the checklist artifact reference is unsafe.'
  }
  if (code === 'ARTIFACT_TOO_LARGE')
    return 'Evidence unavailable: checklist.json is too large.'
  if (code === 'ARTIFACT_INVALID_JSON')
    return 'Evidence unavailable: checklist.json is not valid.'
  if (code === 'CHECKLIST_FINDING_NOT_FOUND') {
    return 'This finding is not present in the committed checklist.json.'
  }
  return 'Evidence could not be read.'
}

/**
 * Lazy checklist evidence for the Home findings dialog. The bounded checklist
 * projection renders the list; expanding a finding loads its original
 * checklist.json record through the backend artifact channel.
 */
export function useChecklistEvidence(revisionOverride?: () => number | undefined) {
  const session = useBackendWorkspaceSession()
  const expandedFindingId = ref<string | null>(null)
  const states = ref<Record<string, ChecklistEvidenceState>>({})
  let requestVersion = 0

  const revision = computed(() => {
    const section = session.projection.data?.revision
    return (
      revisionOverride?.() ??
      (section?.status === 'ready' || section?.status === 'partial'
        ? section.data.workspaceRevision
        : null)
    )
  })
  watch([() => session.workspaceContextId, () => session.generation, revision], () => {
    requestVersion += 1
    expandedFindingId.value = null
    states.value = {}
  })
  onScopeDispose(() => {
    requestVersion += 1
  })

  function evidenceState(findingId: string): ChecklistEvidenceState | null {
    return Object.prototype.hasOwnProperty.call(states.value, findingId)
      ? states.value[findingId]!
      : null
  }

  async function toggleFinding(findingId: string): Promise<void> {
    if (expandedFindingId.value === findingId) {
      expandedFindingId.value = null
      return
    }
    expandedFindingId.value = findingId
    if (evidenceState(findingId)) return
    const version = requestVersion
    const contextId = session.workspaceContextId
    const workspaceRevision = revision.value
    if (!contextId || workspaceRevision === null) {
      states.value = {
        ...states.value,
        [findingId]: { status: 'unavailable', code: 'WORKSPACE_REVISION_UNAVAILABLE' },
      }
      return
    }
    const generation = session.generation
    const isCurrent = () =>
      version === requestVersion &&
      session.workspaceContextId === contextId &&
      session.generation === generation &&
      revision.value === workspaceRevision
    states.value = { ...states.value, [findingId]: { status: 'loading' } }
    try {
      const result = await getDesktopApi().backendWorkspace.getChecklistEvidence({
        findingId,
        workspaceContextId: contextId,
        workspaceRevision,
      })
      if (!isCurrent()) return
      if (
        result.evidence.status !== 'ready' ||
        result.evidence.data.findingId !== findingId
      ) {
        states.value = {
          ...states.value,
          [findingId]: {
            status: 'unavailable',
            code:
              result.evidence.status === 'ready'
                ? 'ARTIFACT_READ_FAILED'
                : (result.evidence.issues[0]?.code ?? 'ARTIFACT_READ_FAILED'),
          },
        }
        return
      }
      states.value = {
        ...states.value,
        [findingId]: {
          status: 'ready',
          text: JSON.stringify(result.evidence.data.item, null, 2),
          item: result.evidence.data.item,
        },
      }
    } catch {
      if (!isCurrent()) return
      states.value = {
        ...states.value,
        [findingId]: { status: 'unavailable', code: 'ARTIFACT_READ_FAILED' },
      }
    }
  }

  return { expandedFindingId, evidenceState, toggleFinding }
}
