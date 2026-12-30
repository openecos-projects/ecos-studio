import type { Directive } from 'vue'

// Only expand entries supplied by the existing directory listing. Paths here
// are display paths, never the authority for a new filesystem request.
export function expandParents(expanded: Set<string>, root: string, path: string) {
  expanded.add(root)
  if (!path.startsWith(root + '/')) return
  let end = path.indexOf('/', root.length + 1)
  while (end >= 0) {
    expanded.add(path.slice(0, end))
    end = path.indexOf('/', end + 1)
  }
}

// A nested directory can finish loading after the editor has already opened.
// Reveal the row when it actually mounts, without taking focus from Monaco.
export const vRevealActiveFile: Directive<HTMLElement, boolean> = (
  element,
  { value, oldValue },
) => {
  if (!value || oldValue) return
  const group = element.closest('details')
  if (group) group.open = true
  element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
}
