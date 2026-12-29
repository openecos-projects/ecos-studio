import { ui } from '@/i18n/messages'
import { computed, ref, watch, inject, provide, type InjectionKey } from 'vue'
import { resolveWorkspaceStepInfoApi } from '@/api/workspaceResources'
import type { SelectedReview } from './selectedReview'
import { record, text } from './reviewMeasurements'

export interface ReviewRun {
  report: object | null
  state: string
  running: boolean
  staleReason?: string
  snapshot?: SelectedReview
}

// Share one CLI snapshot across navigation, checks and diagnostics.
const reviewKey: InjectionKey<ReturnType<typeof readScope>> = Symbol('review scope')

export function provideReviewScope(props: ReviewRun) {
  const scope = readScope(props)
  provide(reviewKey, scope)
  return scope
}

export function useReviewScope(props: ReviewRun) {
  const full = inject(reviewKey, null) ?? readScope(props)
  return {
    scope: computed(() => props.snapshot?.selection ?? full.scope.value),
    warning: computed(() => props.snapshot?.warning ?? full.warning.value),
    loading: computed(() => !props.snapshot && full.loading.value),
    finished: computed(() => !!props.snapshot || full.finished.value),
  }
}

function readScope(props: ReviewRun) {
  const loading = ref(false)
  const error = ref('')
  const result = ref<Record<string, unknown>>({})
  const finished = computed(() =>
    ['success', 'incomplete', 'invalid'].includes(props.state.toLowerCase()),
  )
  watch(
    [() => props.report, () => props.state, () => props.running],
    async (_, __, onCleanup) => {
      let current = true
      onCleanup(() => {
        current = false
      })
      result.value = {}
      error.value = ''
      loading.value = finished.value && !props.running
      if (!loading.value) return
      try {
        const response = await resolveWorkspaceStepInfoApi({
          step: 'review',
          id: 'frontend_review_scope',
        })
        if (!current) return
        if (response.response !== 'available' || !record(response.info.scope))
          throw new Error(response.message.join(' ') || 'No ECC-FE Review scope.')
        result.value = response.info
      } catch (err) {
        if (current) error.value = err instanceof Error ? err.message : String(err)
      } finally {
        if (current) loading.value = false
      }
    },
    { immediate: true },
  )
  const scope = computed(() => record(result.value.scope))
  const warning = computed(() => {
    if (error.value) return ui('Check outcomes unavailable. {0}', ui(error.value))
    if (props.staleReason || result.value.stale)
      return ui(
        'Previous run only. {0}',
        props.staleReason || text(result.value.reason) || ui('Review inputs changed.'),
      )
    if (text(scope.value?.reason)) return text(scope.value?.reason)
    if (result.value.freshness === 'unknown')
      return ui('Run freshness unknown. {0}', text(result.value.reason))
    return ''
  })

  return {
    scope,
    warning,
    loading,
    finished,
    stale: computed(() => Boolean(props.staleReason || result.value.stale)),
  }
}
