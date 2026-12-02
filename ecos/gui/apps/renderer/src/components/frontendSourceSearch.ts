import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { readOptionalProjectTextFileTail } from '@/utils/projectFiles'
import type { FrontendSourceTab } from './frontendSourceTabs'

const MAX_FILES = 100
const MAX_FILE_CHARS = 150_000
const MAX_MATCHES = 100

interface SourceMatch {
  item: FrontendSourceTab
  line: number
  column: number
  excerpt: string
}

export function useFrontendSourceSearch<T extends FrontendSourceTab>(
  sources: () => T[],
  projectPath: () => string | undefined,
) {
  const query = ref('')
  const searchContents = ref(false)
  const searching = ref(false)
  const partial = ref(false)
  const matches = ref<SourceMatch[]>([])
  const term = computed(() => query.value.trim().toLowerCase())
  const filtered = computed(() =>
    sources().filter(({ path, label }) =>
      [path, label].some((value) => value.toLowerCase().includes(term.value)),
    ),
  )
  let generation = 0

  async function search(current: number, needle: string): Promise<void> {
    const items = sources()
    const root = projectPath()
    const found: SourceMatch[] = []
    let bounded = items.length > MAX_FILES
    for (const item of items.slice(0, MAX_FILES)) {
      const result = await readOptionalProjectTextFileTail(item.path, MAX_FILE_CHARS, {
        projectPath: root,
      }).catch(() => null)
      if (current !== generation) return
      // A truncated tail cannot be mapped to original file line numbers.
      if (!result || result.truncated) {
        bounded = true
        continue
      }
      const lines = result.content.split(/\r?\n/)
      for (const [index, text] of lines.entries()) {
        const column = text.toLowerCase().indexOf(needle)
        if (column < 0) continue
        found.push({
          item,
          line: index + 1,
          column: column + 1,
          excerpt: text
            .slice(Math.max(0, column - 40), column + Math.max(120, needle.length))
            .trim(),
        })
        if (found.length === MAX_MATCHES) break
      }
      if (found.length === MAX_MATCHES) {
        bounded = true
        break
      }
    }
    matches.value = found
    partial.value = bounded
    searching.value = false
  }

  watch(
    [term, searchContents, sources, projectPath],
    ([needle, enabled], _, onCleanup) => {
      const current = ++generation
      matches.value = []
      partial.value = false
      searching.value = Boolean(enabled && needle)
      if (!enabled || !needle) return
      const timeout = setTimeout(() => void search(current, needle), 120)
      onCleanup(() => clearTimeout(timeout))
    },
  )
  onBeforeUnmount(() => {
    generation += 1
  })

  return { query, searchContents, searching, partial, matches, filtered, term }
}
