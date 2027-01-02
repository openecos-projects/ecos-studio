import {
  computed,
  onMounted,
  onScopeDispose,
  shallowReactive,
  shallowRef,
  toValue,
  watch,
  type MaybeRefOrGetter,
} from 'vue'
import type {
  ChipViewerFocusTargetRequest,
  ChipViewerResumeFlowEvent,
  ChipViewerSelectionEvent,
  ChipViewerStateEvent,
  ChipViewerTheme,
} from '@ecos-studio/shared'
import { eccFlowStepKey, eccStepDirectoryKey } from '@ecos-studio/shared'
import { getOptionalDesktopApi } from '@/platform/desktop'

function viewerApi() {
  return getOptionalDesktopApi()?.chipViewer
}

export const chipViewerActions = {
  focusTarget: (request: ChipViewerFocusTargetRequest) =>
    viewerApi()?.focusTarget(request),
  syncTheme: (theme: ChipViewerTheme) => viewerApi()?.setTheme?.({ theme }),
}

function viewerStepKey(step: string): string {
  return eccStepDirectoryKey(step) ?? eccFlowStepKey(step)
}

function sessionKey(event: ChipViewerStateEvent | ChipViewerSelectionEvent): string {
  if (event.stepDirectory) {
    return `${event.mode}:dir:${event.stepDirectory.trim().toLowerCase()}`
  }
  const dirKey = eccStepDirectoryKey(event.step)
  return `${event.mode}:${dirKey ? `dir:${event.step.trim().toLowerCase()}` : eccFlowStepKey(event.step)}`
}

function matchesDisplayedStep(
  event: ChipViewerStateEvent,
  displayedStep: string,
): boolean {
  const displayedDirKey = eccStepDirectoryKey(displayedStep)
  if (displayedDirKey !== null && event.stepDirectory) {
    return event.stepDirectory.trim().toLowerCase() === displayedStep.trim().toLowerCase()
  }
  if (eccStepDirectoryKey(event.step) !== null && displayedDirKey !== null) {
    return event.step.trim().toLowerCase() === displayedStep.trim().toLowerCase()
  }
  return viewerStepKey(event.step) === viewerStepKey(displayedStep)
}

export function useChipViewerBridge(
  workspacePath: MaybeRefOrGetter<string | undefined | null>,
  displayedStep?: MaybeRefOrGetter<string>,
  options?: { onResumeFlow?: (event: ChipViewerResumeFlowEvent) => void },
) {
  const states = shallowReactive(new Map<string, ChipViewerStateEvent>())
  const selections = shallowReactive(new Map<string, ChipViewerSelectionEvent>())
  const saving = shallowRef(false)
  const editOpen = shallowRef(false)
  const preferredDirectory = shallowRef<string | undefined>(undefined)
  let hydration: Promise<void> | undefined

  const state = computed(() => {
    const step = toValue(displayedStep)
    const matching = [...states.values()].filter(
      (event) => step === undefined || matchesDisplayedStep(event, step),
    )
    const resolvedDir = preferredDirectory.value?.trim().toLowerCase()
    const byDir =
      resolvedDir !== undefined
        ? matching.filter(
            (event) => event.stepDirectory?.trim().toLowerCase() === resolvedDir,
          )
        : []
    const exact =
      step === undefined
        ? []
        : matching.filter(
            (event) => event.step.trim().toLowerCase() === step.trim().toLowerCase(),
          )
    const preferred = byDir.length > 0 ? byDir : exact.length > 0 ? exact : matching
    return (
      preferred.find((event) => event.open && event.mode === 'edit') ??
      preferred.find((event) => event.open) ??
      matching.find((event) => event.open && event.mode === 'edit') ??
      matching.find((event) => event.open) ??
      preferred[preferred.length - 1]
    )
  })
  const selection = computed(() => {
    if (toValue(displayedStep) === undefined) {
      const recent = [...selections.values()]
      return recent[recent.length - 1]
    }
    return state.value?.open ? selections.get(sessionKey(state.value)) : undefined
  })

  onMounted(() => {
    watch(
      [() => toValue(workspacePath), () => toValue(displayedStep)],
      ([path, step], _old, onCleanup) => {
        states.clear()
        selections.clear()
        saving.value = false
        editOpen.value = false
        preferredDirectory.value = undefined
        hydration = undefined
        const api = viewerApi()
        if (!path || !api) return

        let active = true
        const receivedStates = new Set<string>()
        const receivedSelections = new Set<string>()
        let canonicalPath = path
        const applyState = (event: ChipViewerStateEvent) => {
          const key = sessionKey(event)
          if (!event.open) selections.delete(key)
          states.set(key, event)
        }
        const unsubscribeState = api.onStateChanged?.((event) => {
          if (!active || event.workspacePath !== canonicalPath) return
          receivedStates.add(sessionKey(event))
          saving.value = event.saving
          editOpen.value = event.editOpen
          applyState(event)
        })
        const unsubscribeSelection = api.onSelectionChanged?.((event) => {
          if (!active || event.workspacePath !== canonicalPath) return
          let key = sessionKey(event)
          if (
            !states.get(key)?.open &&
            !event.stepDirectory &&
            eccStepDirectoryKey(event.step) === null
          ) {
            const matchingOpen = [...states.values()].filter(
              (candidate) =>
                candidate.open &&
                candidate.mode === event.mode &&
                viewerStepKey(candidate.step) === viewerStepKey(event.step),
            )
            if (matchingOpen.length === 1) {
              key = sessionKey(matchingOpen[0]!)
            }
          }
          receivedSelections.add(key)
          if (states.get(key)?.open) {
            selections.delete(key)
            selections.set(key, event)
          }
        })
        const unsubscribeResumeFlow = api.onResumeFlow?.((event) => {
          if (!active || event.workspacePath !== canonicalPath) return
          options?.onResumeFlow?.(event)
        })
        hydration = api
          .isOpen?.({
            projectPath: path,
            step: step ?? 'Home',
            includeWorkspaceState: true,
          })
          .then((status) => {
            if (!active) return
            canonicalPath = status.workspacePath ?? path
            if (!receivedStates.size) {
              saving.value = status.saving === true
              editOpen.value = status.state?.editOpen === true
            }
            if (!status.state || status.state.workspacePath !== canonicalPath) return
            if (step !== undefined && status.state.stepDirectory) {
              preferredDirectory.value = status.state.stepDirectory
            }
            const key = sessionKey(status.state)
            if (!receivedStates.has(key)) applyState(status.state)
            if (
              status.selection?.workspacePath === canonicalPath &&
              sessionKey(status.selection) === key &&
              !receivedSelections.has(key) &&
              !receivedStates.has(key) &&
              states.get(key)?.open
            ) {
              selections.set(key, status.selection)
            }
          })
          .catch(() => undefined)
        onCleanup(() => {
          active = false
          unsubscribeState?.()
          unsubscribeSelection?.()
          unsubscribeResumeFlow?.()
        })
      },
      { immediate: true },
    )
  })
  onScopeDispose(() => {
    hydration = undefined
  })

  return {
    state,
    selection,
    saving,
    editOpen,
    open: computed(() => state.value?.open === true),
    mode: computed(() => state.value?.mode),
    busy: computed(() => state.value?.busy === true),
    dirty: computed(() =>
      [...states.values()].some((event) => event.open && event.dirty),
    ),
    updating: computed(() => state.value?.snapshotUpdating === true),
    whenHydrated: () => hydration,
    ...chipViewerActions,
  }
}
