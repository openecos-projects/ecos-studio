export const frontendInputRoles = [
  'source',
  'header',
  'include',
  'filelist',
  'constraint',
  'library',
  'library_dir',
  'testbench',
  'missing',
] as const

export interface FrontendInput {
  role: (typeof frontendInputRoles)[number]
  path: string
  origin: string
}

export interface FrontendInputs {
  kind: 'project_inputs'
  layout: 'project' | 'workspace'
  root: string
  design_kind: 'generic_rtl'
  design: string
  top: string
  clock: string
  ports?: { name: string; direction: 'input' | 'output' | 'inout'; width: number }[]
  port_error?: string
  files: FrontendInput[]
  defines: string[]
  extensions: string[]
  unsupported: string[]
  sourceRoot?: string
  project?: FrontendRtlProject
  runs: string[]
  selection?:
    | {
        revision: string
        paths: string[]
        links?: Record<string, string>
        missingLinks?: string[]
        reason?: never
      }
    | { reason: string; revision?: never; paths?: never }
}

export interface FrontendRtlRevision {
  id: string
  message: string
  author: string
  date: string
}

export interface FrontendRtlProject {
  root: string
  name: string
  workspaces: {
    name: string
    root: string
    revision: string
    status: 'current' | 'outdated' | 'unrun' | 'missing' | 'unknown'
  }[]
  history: FrontendRtlRevision[]
  changes: { path: string; status: 'A' | 'M' | 'D' }[]
  error?: string
}

export interface FrontendSourceChange {
  root: string
  revision: string
  paths: string[]
  create: Record<string, string>
}

export interface FrontendDiskEntry {
  name: string
  path: string
  directory: boolean
  target?: string
}

export function frontendSourceFolder(name: string) {
  return /\.s?vh$/i.test(name.trim()) ? 'include' : 'rtl'
}
