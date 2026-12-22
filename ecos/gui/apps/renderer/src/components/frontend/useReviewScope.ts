import { computed, ref, watch } from 'vue'
import { resolveWorkspaceStepInfoApi } from '@/api/workspaceResources'
import { record, text } from './reviewMeasurements'

export interface ReviewRun {
  report: object | null
  state: string
  running: boolean
  staleReason?: string
}

export function useReviewScope(props: ReviewRun) {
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
    if (error.value) return 'Check outcomes unavailable. ' + error.value
    if (props.staleReason || result.value.stale)
      return (
        'Previous run only. ' +
        (props.staleReason || text(result.value.reason) || 'Review inputs changed.')
      )
    if (text(scope.value?.reason)) return text(scope.value?.reason)
    if (result.value.freshness === 'unknown')
      return 'Run freshness unknown. ' + text(result.value.reason)
    return ''
  })

  return { scope, warning, loading, finished }
}
