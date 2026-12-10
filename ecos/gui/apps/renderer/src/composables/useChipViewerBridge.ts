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
  ChipViewerCompareLayoutRequest,
  ChipViewerFocusTargetRequest,
  ChipViewerNotifyUpdatingRequest,
  ChipViewerReloadSnapshotRequest,
  ChipViewerResumeFlowEvent,
  ChipViewerSelectionEvent,
  ChipViewerStateEvent,
  ChipViewerTheme,
} from '@ecos-studio/shared'
import { eccFlowStepKey } from '@ecos-studio/shared'
import { getOptionalDesktopApi } from '@/platform/desktop'

function viewerApi() {
  return getOptionalDesktopApi()?.chipViewer
}

export const chipViewerActions = {
  focusTarget: (request: ChipViewerFocusTargetRequest) =>
    viewerApi()?.focusTarget(request),
  syncTheme: (theme: ChipViewerTheme) => viewerApi()?.setTheme?.({ theme }),
  notifySnapshotUpdating: (request: ChipViewerNotifyUpdatingRequest) =>
    viewerApi()?.notifySnapshotUpdating(request),
  reloadSnapshot: (request: ChipViewerReloadSnapshotRequest) =>
    viewerApi()?.reloadSnapshot(request),
  compareLayout: (request: ChipViewerCompareLayoutRequest) =>
    viewerApi()?.compareLayout(request),
}

function sessionKey(event: ChipViewerStateEvent | ChipViewerSelectionEvent): string {
  return `${event.mode}:${eccFlowStepKey(event.step)}`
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
  let hydration: Promise<void> | undefined

  const state = computed(() => {
    const step = toValue(displayedStep)
    const matching = [...states.values()].filter(
      (event) =>
        step === undefined || eccFlowStepKey(event.step) === eccFlowStepKey(step),
    )
    return (
      matching.find((event) => event.open && event.mode === 'edit') ??
      matching.find((event) => event.open) ??
      matching[matching.length - 1]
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
          const key = sessionKey(event)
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
