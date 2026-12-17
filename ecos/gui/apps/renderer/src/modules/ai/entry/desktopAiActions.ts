import { shallowRef } from 'vue'

export type DesktopEntry = 'rtl_studio' | 'local_intake' | 'local_example'

export const activeEntry = shallowRef<{ id: DesktopEntry; projectRoot?: string }>()

export function openDesktopEntry(id: DesktopEntry, projectRoot?: string) {
  if (!activeEntry.value) activeEntry.value = { id, projectRoot }
}
