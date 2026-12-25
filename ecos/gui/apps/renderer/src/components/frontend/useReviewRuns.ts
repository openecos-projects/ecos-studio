import { formatLocale, ui } from '@/i18n/messages'
import { computed, ref, watch, type Ref } from 'vue'
import { resolveWorkspaceStepInfoApi } from '@/api/workspaceResources'
import { record, text } from './reviewMeasurements'
import {
  readReviewReport,
  type ReviewAction,
  type SelectedReview,
} from './selectedReview'

export function useReviewRuns(
  root: () => string,
  session: () => string,
  action: Readonly<Ref<ReviewAction | undefined>>,
  busy: Ref<boolean>,
  snapshots: Ref<Record<string, SelectedReview>>,
) {
  const result = ref<Record<string, unknown>>({})
  const problem = ref('')
  const historyError = ref('')
  const generation = ref(0)
  const reload = () => generation.value++
  let selection = 0

  watch(
    [root, session, busy, generation],
    async ([directory, , running], _, onCleanup) => {
      let current = true
      onCleanup(() => {
        current = false
      })
      selection++
      historyError.value = ''
      result.value = {}
      problem.value = ''
      if (!directory || running) return
      try {
        const response = await resolveWorkspaceStepInfoApi({
          step: 'review',
          id: 'frontend_review_runs',
        })
        if (!current) return
        if (response.response !== 'available' || response.info.root !== directory)
          throw new Error(response.message.join(' ') || 'No runtime information.')
        result.value = response.info
      } catch {
        if (current) problem.value = 'Cannot verify ECC-FE support. Refresh to try again.'
      }
    },
    { immediate: true },
  )

  const supported = computed(() => {
    if (!action.value) return true
    const { targets, supported } = result.value
    return Array.isArray(targets)
      ? targets.includes(action.value.step)
      : supported === true
  })
  const notice = computed(() => {
    if (busy.value || supported.value) return ''
    if (problem.value) return ui(problem.value)
    if (!result.value.root) return ui('Checking ECC-FE support…')
    return ui(
      'This ECC-FE build cannot run this check separately. Update ECC-FE in Resource Manager or run the full RTL Review.',
    )
  })
  const history = computed(() => {
    const rows = result.value.history
    if (!Array.isArray(rows) || !action.value) return []
    return rows.flatMap((row: unknown) => {
      const item = record(row)
      if (
        !item ||
        item.step !== action.value?.step ||
        typeof item.modified !== 'number' ||
        !text(item.path)
      )
        return []
      return [
        {
          path: text(item.path),
          time: new Date(item.modified).toLocaleString(formatLocale()),
        },
      ]
    })
  })

  watch(action, () => {
    selection++
    historyError.value = ''
  })

  async function showHistory(event: Event) {
    const select = event.target as HTMLSelectElement
    const path = select.value
    select.value = ''
    const selected = action.value
    if (!selected || busy.value || !history.value.some((row) => row.path === path)) return
    const request = ++selection
    historyError.value = ''
    try {
      const saved = await readReviewReport(root(), selected, path)
      if (selection === request) snapshots.value[selected.target] = saved
    } catch {
      if (selection === request)
        historyError.value = 'Cannot open this report. It may have moved or changed.'
    }
  }
  return {
    notice,
    history,
    showHistory,
    historyError,
    reload,
    command: computed(() => text(result.value.command)),
  }
}
