import type { WorkspaceSourceDiffFile } from '@ecos-studio/shared'

interface LineEdit {
  kind: ' ' | '+' | '-'
  text: string
}

const CONTEXT = 3
const MAX_EDIT_DISTANCE = 128
const MAX_LINE_COMPARISONS = 3_000_000
const MAX_PREVIEW_LINES = 600

function textLines(text = ''): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? []
}

// Keep the shortest edit script for typical source changes. The distance limit
// bounds the cost of comparing unrelated or regenerated inputs.
function shortestEdits(before: string[], after: string[]): LineEdit[] | undefined {
  const history: Map<number, number>[] = [new Map([[1, 0]])]
  let comparisons = 0
  for (let distance = 0; distance <= MAX_EDIT_DISTANCE; distance++) {
    const previous = history[distance]!
    const current = new Map<number, number>()
    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      const start = previous.get(diagonal - 1) ?? -1
      const end = previous.get(diagonal + 1) ?? -1
      let x = start < end ? end : start + 1
      let y = x - diagonal
      while (x < before.length && y < after.length && before[x] === after[y]) {
        if (++comparisons > MAX_LINE_COMPARISONS) return undefined
        x++
        y++
      }
      current.set(diagonal, x)
      if (x >= before.length && y >= after.length) {
        const edits: LineEdit[] = []
        for (let depth = distance; depth >= 0; depth--) {
          const row = history[depth]!
          const k = x - y
          const remove = (row.get(k - 1) ?? -1) >= (row.get(k + 1) ?? -1)
          const priorX = row.get(remove ? k - 1 : k + 1)!
          const priorY = priorX - (remove ? k - 1 : k + 1)
          while (x > priorX && y > priorY) {
            edits.push({ kind: ' ', text: before[--x]! })
            y--
          }
          if (depth > 0) {
            edits.push(
              remove
                ? { kind: '-', text: before[--x]! }
                : { kind: '+', text: after[--y]! },
            )
          }
        }
        return edits.reverse()
      }
    }
    history.push(current)
  }
}

function previewLines(edits: LineEdit[]): string[] {
  return edits.flatMap(({ kind, text }) =>
    text.endsWith('\n')
      ? [kind + text.slice(0, -1)]
      : [kind + text, '\\ No newline at end of file'],
  )
}

function range(start: number, count: number): string {
  return count === 1 ? String(start + 1) : `${start + Number(count > 0)},${count}`
}

export function workspaceSourceDiff(
  relativePath: string,
  snapshot?: string,
  project?: string,
  counts?: { addedLines: number; removedLines: number },
): WorkspaceSourceDiffFile {
  const before = textLines(snapshot)
  const after = textLines(project)
  const status =
    snapshot === undefined
      ? 'added'
      : project === undefined
        ? 'removed'
        : snapshot === project
          ? 'unchanged'
          : 'modified'
  const result: WorkspaceSourceDiffFile = {
    relativePath,
    status,
    projectLines: after.length,
    workspaceLines: before.length,
    unifiedDiff: '',
  }
  if (status === 'unchanged') return result
  const label = (prefix: string) =>
    /[\s"\\]/.test(relativePath)
      ? JSON.stringify(`${prefix}/${relativePath}`)
      : `${prefix}/${relativePath}`
  const lines = [
    `--- ${snapshot === undefined ? '/dev/null' : label('workspace')}`,
    `+++ ${project === undefined ? '/dev/null' : label('project')}`,
  ]
  let prefix = 0
  while (
    prefix < Math.min(before.length, after.length) &&
    before[prefix] === after[prefix]
  )
    prefix++
  let suffix = 0
  while (
    suffix < Math.min(before.length, after.length) - prefix &&
    before[before.length - suffix - 1] === after[after.length - suffix - 1]
  )
    suffix++
  const oldMiddle = before.slice(prefix, before.length - suffix)
  const newMiddle = after.slice(prefix, after.length - suffix)
  const middle = shortestEdits(oldMiddle, newMiddle)
  // Count edits before applying the display budget.
  if (counts) {
    counts.addedLines = middle
      ? middle.filter((edit) => edit.kind === '+').length
      : newMiddle.length
    counts.removedLines = middle
      ? middle.filter((edit) => edit.kind === '-').length
      : oldMiddle.length
  }
  const truncated =
    !middle && oldMiddle.length + newMiddle.length > MAX_PREVIEW_LINES - 2 * CONTEXT
  // A large replacement gets a bounded preview with accurate hunk ranges.
  const remaining = MAX_PREVIEW_LINES - 2 * CONTEXT
  const fallbackOld = truncated
    ? oldMiddle.slice(
        0,
        Math.min(oldMiddle.length, newMiddle.length ? remaining / 2 : remaining),
      )
    : oldMiddle
  const fallbackNew = truncated
    ? newMiddle.slice(0, remaining - fallbackOld.length)
    : newMiddle
  const edits: LineEdit[] = [
    ...before
      .slice(Math.max(0, prefix - CONTEXT), prefix)
      .map((text): LineEdit => ({ kind: ' ', text })),
    ...(middle ?? [
      ...fallbackOld.map((text): LineEdit => ({ kind: '-', text })),
      ...fallbackNew.map((text): LineEdit => ({ kind: '+', text })),
    ]),
    ...(!truncated
      ? after.slice(after.length - suffix, after.length - suffix + CONTEXT)
      : []
    ).map((text): LineEdit => ({ kind: ' ', text })),
  ]
  const hunks: { start: number; end: number }[] = []
  for (const [index, edit] of edits.entries()) {
    if (edit.kind === ' ') continue
    const start = Math.max(0, index - CONTEXT)
    const end = Math.min(edits.length, index + CONTEXT + 1)
    const previous = hunks.at(-1)
    if (previous && previous.end >= start) previous.end = end
    else hunks.push({ start, end })
  }
  let oldLine = Math.max(0, prefix - CONTEXT)
  let newLine = oldLine
  let cursor = 0
  let previewBytes = 0
  for (const { start, end } of hunks) {
    oldLine += start - cursor
    newLine += start - cursor
    const hunk = edits.slice(start, end)
    const oldCount = hunk.filter(({ kind }) => kind !== '+').length
    const newCount = hunk.filter(({ kind }) => kind !== '-').length
    const body = previewLines(hunk)
    previewBytes += body.reduce((total, line) => total + Buffer.byteLength(line) + 1, 0)
    if (previewBytes > 64 * 1024 || lines.length + body.length > MAX_PREVIEW_LINES + 10) {
      lines.push('\\ Diff preview truncated')
      break
    }
    lines.push(`@@ -${range(oldLine, oldCount)} +${range(newLine, newCount)} @@`, ...body)
    oldLine += oldCount
    newLine += newCount
    cursor = end
  }
  if (truncated && lines.at(-1) !== '\\ Diff preview truncated')
    lines.push('\\ Diff preview truncated')
  return { ...result, unifiedDiff: lines.join('\n') + '\n' }
}
