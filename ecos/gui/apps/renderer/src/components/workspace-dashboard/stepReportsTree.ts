import type { StepReportFile } from '@/composables/useStepReportsBrowser'

type ReportTreeNodeBase = { id: string; name: string; relativePath: string }
export type ReportTreeNode =
  | (ReportTreeNodeBase & { type: 'folder'; children: ReportTreeNode[] })
  | (ReportTreeNodeBase & { type: 'file'; file: StepReportFile })

export function reportRelativePath(label: string): string {
  return label.replace(/\\/g, '/').replace(/^reports?\//i, '')
}

export function buildStepReportsTree(
  files: readonly StepReportFile[],
  query = '',
): ReportTreeNode[] {
  const search = query.trim().toLowerCase()
  const nodes: ReportTreeNode[] = []
  const folders = new Map<string, Extract<ReportTreeNode, { type: 'folder' }>>()
  for (const file of files) {
    const relativePath = reportRelativePath(file.label)
    if (
      !relativePath.toLowerCase().includes(search) &&
      !file.label.toLowerCase().includes(search)
    )
      continue
    const segments = relativePath.split('/').filter(Boolean)
    const name = segments.pop()
    if (!name) continue
    let children = nodes
    let path = ''
    for (const segment of segments) {
      path = path ? `${path}/${segment}` : segment
      let folder = folders.get(path)
      if (!folder) {
        folder = {
          id: `folder:${path}`,
          name: segment,
          relativePath: path,
          type: 'folder',
          children: [],
        }
        folders.set(path, folder)
        children.push(folder)
      }
      children = folder.children
    }
    children.push({ id: `file:${file.path}`, name, relativePath, type: 'file', file })
  }
  const sortNodes = (entries: ReportTreeNode[]) => {
    entries.sort((a, b) =>
      a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'folder' ? -1 : 1,
    )
    for (const node of entries) if (node.type === 'folder') sortNodes(node.children)
  }
  sortNodes(nodes)
  return nodes
}
