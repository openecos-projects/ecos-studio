/**
 * ECC caps MCP tool output. For an accepted dry run whose diff exceeded that
 * cap, describe the replacement from the same local snapshot used for the
 * SHA guard. A single hunk preserves the complete reviewed text and EOF state.
 */
export function replacementDiff(path: string, before: string, after: string) {
  const lines = (content: string) => content.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const old = lines(before),
    next = lines(after)
  let start = 0
  while (start < old.length && start < next.length && old[start] === next[start]) start++
  let oldEnd = old.length,
    nextEnd = next.length
  while (oldEnd > start && nextEnd > start && old[oldEnd - 1] === next[nextEnd - 1]) {
    oldEnd--
    nextEnd--
  }
  const removedLines = oldEnd - start,
    addedLines = nextEnd - start
  if (!addedLines && !removedLines) return { unifiedDiff: '', addedLines, removedLines }
  const begin = Math.max(0, start - 3)
  const tail = Math.min(3, old.length - oldEnd)
  const range = (count: number) => `${count ? begin + 1 : begin},${count}`
  const sections = [
    `--- a/${path}\n+++ b/${path}\n@@ -${range(oldEnd - begin + tail)} +${range(nextEnd - begin + tail)} @@\n`,
  ]
  const append = (prefix: string, rows: string[]) => {
    for (const row of rows)
      sections.push(
        prefix,
        row,
        row.endsWith('\n') ? '' : '\n\\ No newline at end of file\n',
      )
  }
  append(' ', old.slice(begin, start))
  append('-', old.slice(start, oldEnd))
  append('+', next.slice(start, nextEnd))
  append(' ', old.slice(oldEnd, oldEnd + tail))
  return { unifiedDiff: sections.join(''), addedLines, removedLines }
}
