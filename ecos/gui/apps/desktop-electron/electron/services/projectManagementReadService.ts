import { open, readdir, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  ENGINEERING_SNAPSHOT_MAX_BYTES,
  enrichQorSnapshotExtensionWithReport,
  parseEngineeringSnapshotJson,
  parseQorReport,
} from '@ecos-studio/shared'
import type {
  DesktopFrontendWorkspaceTextsRequest,
  DesktopFrontendWorkspaceTextsResult,
  DesktopProjectManagementWorkspaceStepConfigurationRequest,
  DesktopProjectManagementWorkspaceStepConfigurationResult,
  EngineeringSnapshotValidationResult,
  ProjectManifest,
  QorReport,
} from '@ecos-studio/shared'
import { projectManagementFrontendWorkspaceSummaryPaths } from '@ecos-studio/shared'
import { hasLegacyRunsLayout } from './eccCli/legacyMigration'
import { isPathWithinRoot } from './pathScope'

const PROJECT_MANIFEST_MAX_BYTES = 512 * 1024
export const PROJECT_FINDINGS_ARTIFACT_MAX_BYTES = 1024 * 1024
export const PROJECT_BINARY_ARTIFACT_MAX_BYTES = 16 * 1024 * 1024
const FRONTEND_REPORT_MAX_BYTES = 1024 * 1024
const QOR_REPORT_MAX_BYTES = 4 * 1024 * 1024
const frontendReportPaths = new Set<string>(
  projectManagementFrontendWorkspaceSummaryPaths,
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export type ProjectEngineeringSnapshotReadResult = EngineeringSnapshotValidationResult & {
  readBytes: number
  staleSnapshot?: Extract<EngineeringSnapshotValidationResult, { ok: true }>
}

export type VerifiedProjectArtifactsReadResult =
  | {
      ok: true
      texts: Record<string, string>
      issues?: Array<{
        code:
          | 'FINDINGS_ARTIFACT_INVALID_JSON'
          | 'FINDINGS_ARTIFACT_TOO_LARGE'
          | 'ARTIFACT_REFERENCE_MISSING'
          | 'ARTIFACT_REFERENCE_OUTSIDE_WORKSPACE'
          | 'FINDINGS_READ_FAILED'
        reference: string
      }>
    }
  | {
      ok: false
      code:
        | 'FINDINGS_ARTIFACT_INVALID_JSON'
        | 'FINDINGS_ARTIFACT_TOO_LARGE'
        | 'ARTIFACT_REFERENCE_MISSING'
        | 'ARTIFACT_REFERENCE_OUTSIDE_WORKSPACE'
        | 'FINDINGS_READ_FAILED'
      reference: string
    }

export type VerifiedProjectArtifactReadResult =
  | {
      ok: true
      bytes: Uint8Array
    }
  | Exclude<VerifiedProjectArtifactsReadResult, { ok: true }>

export interface ProjectManifestReader {
  discover(directory: string): Promise<ProjectManifest | null>
  load(projectRoot: string): Promise<ProjectManifest>
}

export interface ProjectWorkspaceConfiguration {
  workspaceBindings: Record<string, unknown>
  workspaceSpec: Record<string, unknown>
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function inputPaths(
  configuration: ProjectWorkspaceConfiguration,
  role: string,
): string[] {
  const inputs = Array.isArray(configuration.workspaceSpec.inputs)
    ? configuration.workspaceSpec.inputs
    : []
  const bindings = isRecord(configuration.workspaceBindings.inputs)
    ? configuration.workspaceBindings.inputs
    : {}
  return inputs.flatMap((value) => {
    if (!isRecord(value) || value.role !== role) return []
    const path = stringValue(bindings[stringValue(value.inputId)])
    return path ? [path] : []
  })
}

function applyWorkspaceDesignDefaults(
  manifest: ProjectManifest,
  configuration: ProjectWorkspaceConfiguration,
): ProjectManifest {
  const design = isRecord(configuration.workspaceSpec.design)
    ? configuration.workspaceSpec.design
    : {}
  const rtlList = inputPaths(configuration, 'rtl')
  const filelist = inputPaths(configuration, 'filelist')[0]
  const originVerilog = inputPaths(configuration, 'netlist')[0]
  const originDef = inputPaths(configuration, 'def')[0]

  return {
    ...manifest,
    base_design: {
      ...manifest.base_design,
      ...(filelist ? { filelist } : {}),
      ...(originDef ? { origin_def: originDef } : {}),
      ...(originVerilog ? { origin_verilog: originVerilog } : {}),
      ...(rtlList.length ? { rtl_list: rtlList } : {}),
      // The workspace binding points to generated per-corner Tcl. The project
      // manifest's SDC is the source ECC consumes when creating a workspace.
      ...(stringValue(design.clockPort) ? { clock: stringValue(design.clockPort) } : {}),
      ...(stringValue(design.topModule)
        ? { top_module: stringValue(design.topModule) }
        : {}),
    },
  }
}

function pathsEqual(leftPath: string, rightPath: string): boolean {
  return relative(resolve(leftPath), resolve(rightPath)) === ''
}

function isNodeErrorWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' && error !== null && 'code' in error && error.code === code
  )
}

async function canonicalizeExistingDirectory(path: string): Promise<string> {
  const canonicalPath = await realpath(path)
  const pathStats = await stat(canonicalPath)
  if (!pathStats.isDirectory()) {
    throw Object.assign(
      new Error(`Project management path is not a directory: ${path}`),
      {
        code: 'ENOTDIR',
      },
    )
  }
  return canonicalPath
}

async function readOptionalBoundedTextFile(
  path: string,
  maxBytes: number,
): Promise<string | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(path, 'r')
    const buffer = Buffer.alloc(maxBytes + 1)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    if (bytesRead > maxBytes) {
      throw new Error(`Project management file exceeds ${maxBytes} bytes: ${path}`)
    }
    return buffer.subarray(0, bytesRead).toString('utf8')
  } catch (error) {
    if (isNodeErrorWithCode(error, 'ENOENT')) return null
    throw error
  } finally {
    await handle?.close()
  }
}

export class ProjectManagementReadService {
  constructor(
    private readonly projectManifestReader: ProjectManifestReader,
    private readonly readStepConfiguration?: (
      workspacePath: string,
      step: string,
    ) => Promise<DesktopProjectManagementWorkspaceStepConfigurationResult>,
    private readonly readWorkspaceConfiguration?: (
      workspacePath: string,
    ) => Promise<ProjectWorkspaceConfiguration>,
    private readonly resolveProjectRootAccess?: (path: string) => Promise<string>,
  ) {}

  async resolveProjectRoot(path: string): Promise<string> {
    if (!this.resolveProjectRootAccess) return await canonicalizeExistingDirectory(path)
    // Read scopes grant the manifest file and the declared workspace roots, not
    // the project root directory itself, so authorize the manifest and derive
    // the canonical project root from it.
    const manifestPath = await this.resolveProjectRootAccess(join(path, 'project.json'))
    return dirname(manifestPath)
  }

  async readManifest(projectRoot: string): Promise<ProjectManifest | null> {
    const root = await canonicalizeExistingDirectory(projectRoot)
    const content = await readOptionalBoundedTextFile(
      join(root, 'project.json'),
      PROJECT_MANIFEST_MAX_BYTES,
    )
    if (!content) {
      // Only legacy runs/ layouts need the ECC runtime's migration path. Calling
      // load() for a virgin directory creates .manifest.lock and makes the
      // directory ineligible for the subsequent project-init operation.
      if (!(await hasLegacyRunsLayout(root))) return null
      try {
        return await this.projectManifestReader.load(root)
      } catch {
        return null
      }
    }
    const manifest = await this.projectManifestReader.load(root)
    if (manifest.project_type === 'frontend' || !this.readWorkspaceConfiguration)
      return manifest

    const sourceWorkspace =
      manifest.workspaces.find(
        (workspace) =>
          workspace.workspace_id === manifest.qor_baseline?.workspace_id &&
          workspace.status !== 'archived',
      ) ?? manifest.workspaces.find((workspace) => workspace.status !== 'archived')
    if (!sourceWorkspace) return manifest
    const sourceWorkspacePath = resolve(root, sourceWorkspace.workspace_path)
    if (
      pathsEqual(sourceWorkspacePath, root) ||
      !isPathWithinRoot(sourceWorkspacePath, root)
    ) {
      return manifest
    }

    try {
      return applyWorkspaceDesignDefaults(
        manifest,
        await this.readWorkspaceConfiguration(sourceWorkspacePath),
      )
    } catch {
      return manifest
    }
  }

  async discoverProject(directory: string): Promise<ProjectManifest | null> {
    let root: string
    try {
      root = await canonicalizeExistingDirectory(directory)
    } catch (error) {
      if (isNodeErrorWithCode(error, 'ENOENT')) return null
      throw error
    }
    return await this.projectManifestReader.discover(root)
  }

  async listProjectEntries(projectRoot: string): Promise<string[]> {
    const project = await this.loadProject(projectRoot)
    if (!project.manifest) {
      throw new Error('Project manifest does not exist.')
    }
    const entries = await readdir(project.root, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory() || entry.isFile())
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right))
  }

  async readFrontendWorkspaceTexts(
    request: DesktopFrontendWorkspaceTextsRequest,
  ): Promise<DesktopFrontendWorkspaceTextsResult> {
    const project = await this.loadProject(request.projectRoot)
    if (project.manifest?.project_type !== 'frontend') {
      throw new Error('Frontend workspace reports require a frontend project.')
    }
    if (
      !Array.isArray(request.paths) ||
      request.paths.length < 1 ||
      request.paths.length > frontendReportPaths.size ||
      request.paths.some((path) => !frontendReportPaths.has(path))
    )
      throw new Error('Frontend report path is not allowed.')
    const workspaceRoot = await this.resolveDeclaredWorkspace(
      project.root,
      project.manifest.workspaces.map((workspace) => workspace.workspace_path),
      request.workspacePath,
    )
    const texts: Record<string, string | null> = {}
    const unavailablePaths: string[] = []
    for (const path of new Set(request.paths)) {
      const requestedPath = join(workspaceRoot, path)
      let canonicalPath: string
      try {
        canonicalPath = await realpath(requestedPath)
      } catch (error) {
        if (isNodeErrorWithCode(error, 'ENOENT')) {
          texts[path] = null
          continue
        }
        unavailablePaths.push(path)
        texts[path] = null
        continue
      }
      if (!isPathWithinRoot(canonicalPath, workspaceRoot)) {
        throw new Error('Frontend report resolves outside its workspace.')
      }
      try {
        texts[path] = await readOptionalBoundedTextFile(
          canonicalPath,
          FRONTEND_REPORT_MAX_BYTES,
        )
      } catch {
        unavailablePaths.push(path)
        texts[path] = null
      }
    }
    return { texts, unavailablePaths }
  }

  async readWorkspaceStepConfiguration(
    request: DesktopProjectManagementWorkspaceStepConfigurationRequest,
  ): Promise<DesktopProjectManagementWorkspaceStepConfigurationResult> {
    if (
      !this.readStepConfiguration ||
      !/^[A-Za-z0-9][A-Za-z0-9 _-]{0,127}$/.test(request.step)
    ) {
      throw new Error('Workspace Step Configuration request is invalid.')
    }
    const project = await this.loadProject(request.projectRoot)
    if (!project.manifest) throw new Error('Project manifest does not exist.')
    const workspacePath = await this.resolveDeclaredWorkspace(
      project.root,
      project.manifest.workspaces.map((workspace) => workspace.workspace_path),
      request.workspacePath,
    )
    const result = await this.readStepConfiguration(workspacePath, request.step)
    if (!isRecord(result) || typeof result.status !== 'string') {
      throw new Error('ECC Step Configuration is unavailable.')
    }
    return result
  }

  async readEngineeringSnapshot(request: {
    projectRoot: string
    workspacePath: string
  }): Promise<ProjectEngineeringSnapshotReadResult> {
    let readBytes = 0
    try {
      const projectRoot = await canonicalizeExistingDirectory(request.projectRoot)
      const workspaceCandidate = resolve(request.workspacePath)
      if (pathsEqual(workspaceCandidate, projectRoot)) {
        return snapshotFailure('WORKSPACE_PATH_OUTSIDE_PROJECT', readBytes)
      }
      let workspaceRoot: string
      if (isPathWithinRoot(workspaceCandidate, projectRoot)) {
        workspaceRoot = await canonicalizeExistingDirectory(workspaceCandidate)
        if (!isPathWithinRoot(workspaceRoot, projectRoot)) {
          return snapshotFailure('WORKSPACE_PATH_OUTSIDE_PROJECT', readBytes)
        }
      } else {
        try {
          const project = await this.loadProject(projectRoot)
          if (!project.manifest) {
            return snapshotFailure('WORKSPACE_PATH_OUTSIDE_PROJECT', readBytes)
          }
          workspaceRoot = await this.resolveDeclaredWorkspace(
            project.root,
            project.manifest.workspaces.map((workspace) => workspace.workspace_path),
            request.workspacePath,
          )
        } catch {
          return snapshotFailure('WORKSPACE_PATH_OUTSIDE_PROJECT', readBytes)
        }
      }

      let snapshotPath: string
      try {
        snapshotPath = await realpath(
          join(workspaceRoot, 'home', 'engineering-snapshot.json'),
        )
      } catch (error) {
        if (isNodeErrorWithCode(error, 'ENOENT')) {
          return snapshotFailure('ENGINEERING_SNAPSHOT_MISSING', readBytes)
        }
        throw error
      }
      if (!isPathWithinRoot(snapshotPath, workspaceRoot)) {
        return snapshotFailure('WORKSPACE_PATH_OUTSIDE_PROJECT', readBytes)
      }

      const file = await readBoundedSnapshot(snapshotPath)
      readBytes = file.sizeBytes
      if (!file.bytes) {
        return {
          ok: false,
          readBytes,
          issue: {
            code: 'ENGINEERING_SNAPSHOT_TOO_LARGE',
            actualSizeBytes: readBytes,
            allowedSizeBytes: ENGINEERING_SNAPSHOT_MAX_BYTES,
          },
        }
      }
      const parsedSnapshot = parseEngineeringSnapshotJson(file.bytes)
      const validated = await enrichSnapshotQorExtension(workspaceRoot, parsedSnapshot)
      if (!validated.ok || !validated.snapshot.stalePredecessor) {
        return { ...validated, readBytes }
      }
      try {
        const stalePath = await realpath(
          join(workspaceRoot, 'home', 'engineering-snapshot.stale.json'),
        )
        if (!isPathWithinRoot(stalePath, workspaceRoot)) {
          return { ...validated, readBytes }
        }
        const staleFile = await readBoundedSnapshot(stalePath)
        if (!staleFile.bytes) return { ...validated, readBytes }
        const staleSnapshot = parseEngineeringSnapshotJson(staleFile.bytes)
        if (
          staleSnapshot.ok &&
          staleSnapshot.snapshot.workspaceId === validated.snapshot.workspaceId &&
          staleSnapshot.snapshot.workspaceRevision ===
            validated.snapshot.stalePredecessor.workspaceRevision
        ) {
          return { ...validated, readBytes, staleSnapshot }
        }
      } catch {
        // A missing or invalid predecessor must not hide the current Revision.
      }
      return { ...validated, readBytes }
    } catch {
      return snapshotFailure('ENGINEERING_SNAPSHOT_READ_FAILED', readBytes)
    }
  }

  async readVerifiedArtifacts(request: {
    projectRoot: string
    workspacePath: string
    artifacts: Array<{ reference: string }>
  }): Promise<VerifiedProjectArtifactsReadResult> {
    if (
      request.artifacts.length < 1 ||
      request.artifacts.length > 4 ||
      new Set(request.artifacts.map((artifact) => artifact.reference)).size !==
        request.artifacts.length
    ) {
      return { ok: false, code: 'ARTIFACT_REFERENCE_OUTSIDE_WORKSPACE', reference: '' }
    }
    try {
      const project = await this.loadProject(request.projectRoot)
      if (!project.manifest) {
        return { ok: false, code: 'FINDINGS_READ_FAILED', reference: '' }
      }
      const workspaceRoot = await this.resolveDeclaredWorkspace(
        project.root,
        project.manifest.workspaces.map((workspace) => workspace.workspace_path),
        request.workspacePath,
      )
      const texts: Record<string, string> = {}
      const issues: Array<{
        code:
          | 'FINDINGS_ARTIFACT_INVALID_JSON'
          | 'FINDINGS_ARTIFACT_TOO_LARGE'
          | 'ARTIFACT_REFERENCE_MISSING'
          | 'ARTIFACT_REFERENCE_OUTSIDE_WORKSPACE'
          | 'FINDINGS_READ_FAILED'
        reference: string
      }> = []
      for (const artifact of request.artifacts) {
        const result = await readVerifiedArtifactBytes(
          workspaceRoot,
          artifact.reference,
          PROJECT_FINDINGS_ARTIFACT_MAX_BYTES,
        )
        if (!result.ok) {
          issues.push({ code: result.code, reference: result.reference })
          continue
        }
        let text: string
        try {
          text = new TextDecoder('utf-8', { fatal: true }).decode(result.bytes)
          JSON.parse(text)
        } catch {
          issues.push({
            code: 'FINDINGS_ARTIFACT_INVALID_JSON',
            reference: artifact.reference,
          })
          continue
        }
        texts[artifact.reference] = text
      }
      return {
        ok: true,
        texts,
        ...(issues.length > 0 ? { issues } : {}),
      }
    } catch {
      return { ok: false, code: 'FINDINGS_READ_FAILED', reference: '' }
    }
  }

  async readStepAnalysisSummaries(request: {
    projectRoot: string
    workspacePath: string
    artifacts: Array<{ reference: string }>
  }): Promise<VerifiedProjectArtifactsReadResult> {
    const references = new Set(request.artifacts.map((artifact) => artifact.reference))
    if (
      request.artifacts.length < 1 ||
      request.artifacts.length > 32 ||
      references.size !== request.artifacts.length
    ) {
      return { ok: false, code: 'ARTIFACT_REFERENCE_OUTSIDE_WORKSPACE', reference: '' }
    }
    const texts: Record<string, string> = {}
    const issues: NonNullable<
      Extract<VerifiedProjectArtifactsReadResult, { ok: true }>['issues']
    > = []
    for (let index = 0; index < request.artifacts.length; index += 4) {
      const read = await this.readVerifiedArtifacts({
        projectRoot: request.projectRoot,
        workspacePath: request.workspacePath,
        artifacts: request.artifacts.slice(index, index + 4),
      })
      if (!read.ok) return read
      Object.assign(texts, read.texts)
      if (read.issues) issues.push(...read.issues)
    }
    return {
      ok: true,
      texts,
      ...(issues.length > 0 ? { issues } : {}),
    }
  }

  async readVerifiedArtifact(request: {
    projectRoot: string
    workspacePath: string
    artifact: { reference: string }
  }): Promise<VerifiedProjectArtifactReadResult> {
    try {
      const project = await this.loadProject(request.projectRoot)
      if (!project.manifest) {
        return { ok: false, code: 'FINDINGS_READ_FAILED', reference: '' }
      }
      const workspaceRoot = await this.resolveDeclaredWorkspace(
        project.root,
        project.manifest.workspaces.map((workspace) => workspace.workspace_path),
        request.workspacePath,
      )
      const result = await readVerifiedArtifactBytes(
        workspaceRoot,
        request.artifact.reference,
        PROJECT_BINARY_ARTIFACT_MAX_BYTES,
      )
      if (!result.ok) return result
      return { ok: true, bytes: Uint8Array.from(result.bytes) }
    } catch {
      return { ok: false, code: 'FINDINGS_READ_FAILED', reference: '' }
    }
  }

  private async loadProject(projectRoot: string) {
    const root = await canonicalizeExistingDirectory(projectRoot)
    const content = await readOptionalBoundedTextFile(
      join(root, 'project.json'),
      PROJECT_MANIFEST_MAX_BYTES,
    )
    if (!content) return { manifest: null, root }

    const manifest = await this.projectManifestReader.load(root)
    const manifestRoot = await canonicalizeExistingDirectory(manifest.root_path)
    if (!pathsEqual(root, manifestRoot)) {
      throw new Error(
        'Project manifest root_path does not match its containing directory.',
      )
    }
    for (const workspace of manifest.workspaces) {
      resolveDeclaredWorkspacePath(root, workspace.workspace_path)
    }
    return { manifest, root }
  }

  private async resolveDeclaredWorkspace(
    projectRoot: string,
    declaredWorkspacePaths: string[],
    workspacePath: string,
  ): Promise<string> {
    const candidatePath = isAbsolute(workspacePath)
      ? resolve(workspacePath)
      : resolve(projectRoot, workspacePath)
    const canonicalPath = await canonicalizeExistingDirectory(candidatePath)
    for (const declaredPath of declaredWorkspacePaths) {
      const declaredCandidate = resolveDeclaredWorkspacePath(projectRoot, declaredPath)
      try {
        const declaredCanonical = await canonicalizeExistingDirectory(declaredCandidate)
        if (pathsEqual(declaredCanonical, canonicalPath)) return canonicalPath
      } catch (error) {
        if (!isNodeErrorWithCode(error, 'ENOENT')) throw error
      }
    }
    throw new Error('Workspace is not declared by the requested project.')
  }
}

async function readVerifiedArtifactBytes(
  workspaceRoot: string,
  reference: string,
  maxBytes: number,
): Promise<
  | {
      ok: true
      bytes: Buffer
    }
  | Exclude<VerifiedProjectArtifactsReadResult, { ok: true }>
> {
  const unsafe = (): Exclude<VerifiedProjectArtifactsReadResult, { ok: true }> => ({
    ok: false,
    code: 'ARTIFACT_REFERENCE_OUTSIDE_WORKSPACE',
    reference,
  })
  if (!reference || isAbsolute(reference)) {
    return unsafe()
  }
  const candidate = resolve(workspaceRoot, reference)
  if (candidate === workspaceRoot || !isPathWithinRoot(candidate, workspaceRoot)) {
    return unsafe()
  }
  let canonicalPath: string
  try {
    canonicalPath = await realpath(candidate)
  } catch (error) {
    return isNodeErrorWithCode(error, 'ENOENT')
      ? { ok: false, code: 'ARTIFACT_REFERENCE_MISSING', reference }
      : { ok: false, code: 'FINDINGS_READ_FAILED', reference }
  }
  if (!isPathWithinRoot(canonicalPath, workspaceRoot)) return unsafe()

  const handle = await open(canonicalPath, 'r')
  try {
    const fileStats = await handle.stat()
    if (!fileStats.isFile()) {
      return {
        ok: false,
        code: 'ARTIFACT_REFERENCE_MISSING',
        reference,
      }
    }
    if (fileStats.size > maxBytes) {
      return {
        ok: false,
        code: 'FINDINGS_ARTIFACT_TOO_LARGE',
        reference,
      }
    }
    const buffer = Buffer.alloc(fileStats.size + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        offset,
        buffer.length - offset,
        offset,
      )
      if (bytesRead === 0) break
      offset += bytesRead
    }
    if (offset > maxBytes) {
      return {
        ok: false,
        code: 'FINDINGS_ARTIFACT_TOO_LARGE',
        reference,
      }
    }
    return { ok: true, bytes: buffer.subarray(0, offset) }
  } finally {
    await handle.close()
  }
}

async function readOptionalQorReport(workspaceRoot: string): Promise<QorReport | null> {
  try {
    const reportPath = await realpath(join(workspaceRoot, 'home', 'qor_report.json'))
    if (!isPathWithinRoot(reportPath, workspaceRoot)) return null
    const handle = await open(reportPath, 'r')
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size > QOR_REPORT_MAX_BYTES) return null
      const buffer = Buffer.alloc(QOR_REPORT_MAX_BYTES + 1)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(
          buffer,
          offset,
          buffer.length - offset,
          offset,
        )
        if (bytesRead === 0) break
        offset += bytesRead
      }
      if (offset > QOR_REPORT_MAX_BYTES) return null
      return parseQorReport(buffer.subarray(0, offset).toString('utf8'))
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

async function enrichSnapshotQorExtension(
  workspaceRoot: string,
  validated: EngineeringSnapshotValidationResult,
): Promise<EngineeringSnapshotValidationResult> {
  if (
    !validated.ok ||
    validated.sections.qorSnapshotExtension.status !== 'ready' ||
    validated.sections.qorSnapshotExtension.data.status !== 'available'
  ) {
    return validated
  }
  const report = await readOptionalQorReport(workspaceRoot)
  if (!report) return validated
  return {
    ...validated,
    sections: {
      ...validated.sections,
      qorSnapshotExtension: {
        ...validated.sections.qorSnapshotExtension,
        data: enrichQorSnapshotExtensionWithReport(
          validated.sections.qorSnapshotExtension.data,
          report,
        ),
      },
    },
  }
}

function snapshotFailure(
  code: string,
  readBytes: number,
): ProjectEngineeringSnapshotReadResult {
  return { ok: false, readBytes, issue: { code } }
}

async function readBoundedSnapshot(
  path: string,
): Promise<{ bytes: Buffer | null; sizeBytes: number }> {
  const handle = await open(path, 'r')
  try {
    const initialSize = (await handle.stat()).size
    if (initialSize > ENGINEERING_SNAPSHOT_MAX_BYTES) {
      return { bytes: null, sizeBytes: initialSize }
    }
    const buffer = Buffer.alloc(ENGINEERING_SNAPSHOT_MAX_BYTES + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        offset,
        buffer.length - offset,
        offset,
      )
      if (bytesRead === 0) break
      offset += bytesRead
    }
    if (offset > ENGINEERING_SNAPSHOT_MAX_BYTES) {
      return { bytes: null, sizeBytes: Math.max(offset, (await handle.stat()).size) }
    }
    return { bytes: buffer.subarray(0, offset), sizeBytes: offset }
  } finally {
    await handle.close()
  }
}

function resolveDeclaredWorkspacePath(
  projectRoot: string,
  workspacePath: string,
): string {
  const absolute = isAbsolute(workspacePath)
  const candidate = absolute
    ? resolve(workspacePath)
    : resolve(projectRoot, workspacePath)
  if (!absolute && !isPathWithinRoot(candidate, projectRoot)) {
    throw new Error('Project manifest contains a relative workspace path escape.')
  }
  if (
    pathsEqual(candidate, projectRoot) ||
    pathsEqual(candidate, join(projectRoot, 'runs')) ||
    isPathWithinRoot(projectRoot, candidate)
  ) {
    throw new Error('Project manifest contains a protected workspace path.')
  }
  return candidate
}
