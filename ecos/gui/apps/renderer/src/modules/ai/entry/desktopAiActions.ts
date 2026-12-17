import { shallowRef } from 'vue'

export type DesktopEntry = 'rtl_studio' | 'local_intake' | 'local_example'

export const activeEntry = shallowRef<{
  id: DesktopEntry
  projectRoot?: string
  initialPrompt?: string
}>()

export function openDesktopEntry(
  id: DesktopEntry,
  projectRoot?: string,
  initialPrompt?: string,
) {
  if (!activeEntry.value) activeEntry.value = { id, projectRoot, initialPrompt }
}
