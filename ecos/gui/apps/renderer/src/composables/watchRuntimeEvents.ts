import { watch, type Ref } from 'vue'

// The producer increments the version after appending and trimming the buffer.
// A version delta still identifies new entries when the length stays at 200.
export function watchRuntimeEvents<T>(
  events: Readonly<Ref<readonly T[]>>,
  version: Readonly<Ref<number>>,
  consume: (added: readonly T[]) => void,
  options: { replay?: boolean } = {},
) {
  return watch(
    version,
    (current, previous) => {
      const buffer = events.value
      consume(previous === undefined ? buffer : buffer.slice(previous - current))
    },
    { flush: 'sync', immediate: options.replay },
  )
}
