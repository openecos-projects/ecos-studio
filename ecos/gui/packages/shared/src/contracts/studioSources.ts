import type { DesignTemplateId } from '../utils/designTemplates.ts'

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

export interface StudioSourceWriteRequest {
  projectRoot: string
  relativePath: string
  content: string
  expectedMtimeMs?: number
}

export interface StudioTemplateScaffoldRequest {
  targetDir: string
  templateId: DesignTemplateId
}

export interface StudioTemplateScaffoldResult {
  targetDir: string
  templateId: DesignTemplateId
  projectName: string
  topModule: string
  frequencyMhz: number
  rtlFiles: string[]
  sdcFile: string
  writtenFiles: string[]
}

export interface StudioSourcesApi {
  scaffoldTemplate(
    targetDir: StudioTemplateScaffoldRequest['targetDir'],
    templateId: StudioTemplateScaffoldRequest['templateId'],
  ): Promise<StudioTemplateScaffoldResult>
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
    expectedMtimeMs?: StudioSourceWriteRequest['expectedMtimeMs'],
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
