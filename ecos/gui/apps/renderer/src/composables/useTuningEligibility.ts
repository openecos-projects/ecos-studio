import { createTuningParameterFilter } from '@ecos/ai-core'
import { isForbiddenTuningParam } from '@ecos/ai-core/tuning'
import { workspaceParameterCatalogEntries } from '@ecos-studio/shared'
import { shallowRef, watch } from 'vue'
import { getDesktopApi } from '@/platform/desktop'

export const legacyTuningEligibility = (key: string) => !isForbiddenTuningParam(key)

/** Only request a catalog when displaying a parameter suggestion. The desktop
 * service still checks the project-specific catalog before either repair call. */
export function useTuningEligibility(needed: () => boolean) {
  const allowed = shallowRef(legacyTuningEligibility)
  watch(
    needed,
    async (active, _, onCleanup) => {
      allowed.value = legacyTuningEligibility
      if (!active) return
      let stale = false
      onCleanup(() => {
        stale = true
      })
      try {
        const { discovery } = await getDesktopApi().workspaceCreationModel.get({})
        const rows = workspaceParameterCatalogEntries(discovery)
        if (!stale && rows.length) allowed.value = createTuningParameterFilter(rows)
      } catch {
        // Older desktop bridges cannot supply a runtime catalog.
      }
    },
    { immediate: true },
  )
  return allowed
}
