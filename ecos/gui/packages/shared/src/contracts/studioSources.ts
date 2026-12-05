export interface ProjectSourceFileEntry {
  relativePath: string
  name: string
  category: 'rtl' | 'constraints' | 'config' | 'doc' | 'other'
  sizeBytes: number
  mtimeMs: number
}

export interface ProjectSourceFileContent {
  relativePath: string
  content: string
  sizeBytes: number
  mtimeMs: number
  readonly: boolean
}

export interface ProjectSourceSearchHit {
  relativePath: string
  line: number
  column: number
  preview: string
}

export interface WorkspaceSourceDiffFile {
  relativePath: string
  status: 'added' | 'modified' | 'removed' | 'unchanged'
  projectLines: number
  workspaceLines: number
  unifiedDiff: string
}

export interface WorkspaceSourceDiffResult {
  projectRoot: string
  workspacePath: string
  comparedAt: string
  hasChanges: boolean
  files: WorkspaceSourceDiffFile[]
}

export interface WorkspaceStepLogTailRequest {
  readonly projectRoot: string
  readonly workspacePath: string
  readonly stepName: string
  readonly tool?: string
}

export interface WorkspaceStepLogTailResult {
  found: boolean
  fileName?: string
  content: string
  truncated: boolean
}

export interface StudioSourcesApi {
  readWorkspaceStepLog(
    request: WorkspaceStepLogTailRequest,
  ): Promise<WorkspaceStepLogTailResult>
  listFiles(
    projectRoot: string,
  ): Promise<{ files: ProjectSourceFileEntry[]; truncated: boolean }>
  readFile(projectRoot: string, relativePath: string): Promise<ProjectSourceFileContent>
  writeFile(
    projectRoot: string,
    relativePath: string,
    content: string,
  ): Promise<{
    relativePath: string
    sizeBytes: number
    mtimeMs: number
  }>
  searchFiles(
    projectRoot: string,
    query: string,
  ): Promise<{
    hits: ProjectSourceSearchHit[]
    truncated: boolean
  }>
  diffWorkspace(
    projectRoot: string,
    workspacePath: string,
  ): Promise<WorkspaceSourceDiffResult>
}
