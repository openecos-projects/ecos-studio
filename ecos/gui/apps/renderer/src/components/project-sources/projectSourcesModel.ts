import type { ProjectSourceFileEntry } from '@ecos-studio/shared'

export function groupProjectSourceFiles(
  files: readonly ProjectSourceFileEntry[],
  filter: string,
) {
  const query = filter.trim().toLowerCase()
  const result: Record<
    'rtl' | 'constraints' | 'config' | 'docs',
    ProjectSourceFileEntry[]
  > = {
    rtl: [],
    constraints: [],
    config: [],
    docs: [],
  }
  for (const file of files) {
    if (!file.relativePath.toLowerCase().includes(query)) continue
    const key =
      file.category === 'doc' || file.category === 'other' ? 'docs' : file.category
    result[key].push(file)
  }
  return result
}

export function projectSourceLanguage(path: string) {
  const extension = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? ''
  if (['v', 'sv', 'vh', 'svh'].includes(extension)) return 'systemverilog'
  if (['sdc', 'tcl', 'xdc'].includes(extension)) return 'tcl'
  if (['toml', 'ini'].includes(extension)) return 'ini'
  if (extension === 'json') return 'json'
  if (extension === 'md') return 'markdown'
  return 'plaintext'
}

export interface SourceDiffLine {
  kind: 'header' | 'hunk' | 'added' | 'removed' | 'context'
  text: string
}

export function parseUnifiedSourceDiff(diff: string): SourceDiffLine[] {
  let inHunk = false
  return diff
    .split('\n')
    .filter((line) => line.length > 0)
    .map((text) => {
      if (text.startsWith('@@')) {
        inHunk = true
        return { kind: 'hunk', text }
      }
      if (!inHunk) return { kind: 'header', text }
      if (text.startsWith('+')) return { kind: 'added', text }
      if (text.startsWith('-')) return { kind: 'removed', text }
      return { kind: 'context', text }
    })
}
