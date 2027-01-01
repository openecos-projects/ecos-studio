import { open, readdir, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { readBoundedHandle } from './boundedFileRead'
import { reviewHistory } from './frontendProjectRuns'
import { isFixedReviewRun } from './frontendReviewSettings'
import {
  frontendReviewSettings,
  eccFlowStepKey,
  isObsoleteFlowStepName,
} from '@ecos-studio/shared'
import type {
  WorkspaceResourceFile,
  WorkspaceResourceIndex,
  WorkspaceResourceStatus,
  WorkspaceStepInfoRequest,
  WorkspaceStepInfoResult,
  WorkspaceStepResource,
  WorkspaceTechResources,
} from '@ecos-studio/shared'
import type { ProjectScopeProvider } from './workspaceService'
import { authorizePathWithinProjectRoot } from './projectScopeService'
import { isWorkspaceStepDirectory } from './workspaceStepDirectory'
import {
  locateWorkspaceParametersFile,
  parseWorkspaceParametersText,
  type WorkspaceParametersFileLocation,
} from './workspaceParametersFile'

type WorkspaceResourceFileKind = WorkspaceResourceFile['kind']
type ResourceBucketName = keyof WorkspaceStepResource['resources']
type StepFileBuckets = WorkspaceStepResource['resources']

const WORKSPACE_INDEX_JSON_MAX_BYTES = 4 * 1024 * 1024
const WORKSPACE_INDEX_CACHE_TTL_MS = 500

interface CachedIndexEntry {
  root: string
  flowStamp: string
  expiresAt: number
  result: IndexBuildResult
}

interface WorkspaceResourceServiceOptions {
  reviewCapabilities?: () => Promise<Record<string, unknown>>
  reviewDoctor?: (root: string) => Promise<Record<string, unknown>[]>
  readReviewScope?: (root: string) => Promise<Record<string, unknown>>
  projectScopeProvider: Pick<
    ProjectScopeProvider,
    'getProjectRoot' | 'requestProjectPathAccess'
  >
}

interface FlowStepInput {
  directory?: string
  name: string
  tool: string
  state: string
  runtime: string
  peakMemoryMb?: number
  info: Record<string, unknown>
}

interface IndexBuildResult {
  index: WorkspaceResourceIndex
  statErrors: string[]
}

interface StepInfoBuildResult {
  info: Record<string, unknown>
  errors: string[]
}

export class WorkspaceResourceService {
  private readonly projectScopeProvider: WorkspaceResourceServiceOptions['projectScopeProvider']
  private cachedIndex: CachedIndexEntry | null = null
  private inFlightIndex: { root: string; promise: Promise<IndexBuildResult> } | null =
    null

  private readonly reviewCapabilities: WorkspaceResourceServiceOptions['reviewCapabilities']
  private readonly reviewDoctor: WorkspaceResourceServiceOptions['reviewDoctor']
  private readonly readReviewScope: WorkspaceResourceServiceOptions['readReviewScope']

  constructor(options: WorkspaceResourceServiceOptions) {
    this.reviewCapabilities = options.reviewCapabilities
    this.reviewDoctor = options.reviewDoctor
    this.readReviewScope = options.readReviewScope
    this.projectScopeProvider = options.projectScopeProvider
  }

  private async flowStamp(root: string): Promise<string> {
    const flowStat = await stat(join(root, 'home', 'flow.json')).catch(() => null)
    const homeStat = await stat(join(root, 'home')).catch(() => null)
    return [
      flowStat ? `${flowStat.mtimeMs}:${flowStat.size}` : 'missing',
      homeStat ? `${homeStat.mtimeMs}` : 'missing',
    ].join('|')
  }

  private async getCachedBuildIndex(): Promise<IndexBuildResult> {
    const root = await this.projectScopeProvider.getProjectRoot()
    const now = Date.now()
    const stamp = await this.flowStamp(root)
    if (
      this.cachedIndex &&
      this.cachedIndex.root === root &&
      this.cachedIndex.flowStamp === stamp &&
      this.cachedIndex.expiresAt > now
    ) {
      return this.cachedIndex.result
    }
    if (this.inFlightIndex?.root === root) {
      return await this.inFlightIndex.promise
    }
    const promise = this.buildIndex(root)
      .then((result) => {
        if (result.index.status === 'available') {
          this.cachedIndex = {
            root,
            flowStamp: stamp,
            expiresAt: Date.now() + WORKSPACE_INDEX_CACHE_TTL_MS,
            result,
          }
        } else {
          this.cachedIndex = null
        }
        return result
      })
      .finally(() => {
        if (this.inFlightIndex?.promise === promise) {
          this.inFlightIndex = null
        }
      })
    this.inFlightIndex = { root, promise }
    return await promise
  }

  async getIndex(): Promise<WorkspaceResourceIndex> {
    const { index } = await this.getCachedBuildIndex()
    return index
  }

  async readFlow(): Promise<Record<string, unknown> | null> {
    const root = await this.projectScopeProvider.getProjectRoot()
    return await this.readJsonOrNull(join(root, 'home', 'flow.json'))
  }

  async readParameters(): Promise<Record<string, unknown> | null> {
    const root = await this.projectScopeProvider.getProjectRoot()
    const location = await locateWorkspaceParametersFile(root)
    const raw = await this.readTextOrNull(location.path)
    if (raw === null) return null
    return parseWorkspaceParametersText(raw, location.format, root)
  }

  /** The caller supplies a canonical workspace already authorized in main. */
  resolveStepInfoForWorkspace(
    request: WorkspaceStepInfoRequest,
    workspacePath: string,
  ): Promise<WorkspaceStepInfoResult> {
    return this.forWorkspace(workspacePath).resolveStepInfo(request)
  }

  /** Only for a canonical candidate that main has already authorized. */
  async latestLayoutStepForWorkspace(workspacePath: string): Promise<string> {
    const index = await this.forWorkspace(workspacePath).getIndex()
    const step = index.flow.steps.findLast(
      (s) => s.resources.output.geometryManifest?.exists,
    )
    if (!step) throw Error('候选工作区暂无已保存的版图')
    return step.name
  }

  private forWorkspace(workspacePath: string) {
    return new WorkspaceResourceService({
      projectScopeProvider: {
        getProjectRoot: async () => workspacePath,
        requestProjectPathAccess: (path) =>
          authorizePathWithinProjectRoot(path, workspacePath),
      },
    })
  }

  async resolveStepInfo(
    request: WorkspaceStepInfoRequest,
  ): Promise<WorkspaceStepInfoResult> {
    try {
      const { index, statErrors } = await this.getCachedBuildIndex()
      if (index.status === 'error') {
        return {
          step: request.step,
          id: request.id,
          response: 'error',
          info: {},
          missing: [],
          message: index.messages,
        }
      }

      const stepKey = eccFlowStepKey(request.step)
      const step = index.flow.steps.find(
        (candidate) => eccFlowStepKey(candidate.name) === stepKey,
      )
      if (!step) {
        return {
          step: request.step,
          id: request.id,
          response: 'missing',
          info: {},
          missing: [],
          message: [`Workspace step not found: ${request.step}`, ...index.messages],
        }
      }

      const stepInfoResult = await this.buildStepInfoResponse(
        request.id,
        step,
        index.root,
      )
      const info = stepInfoResult.info
      if (request.id === 'layout' && stepKey === 'antennacheck') {
        const antenna = step.resources.feature.step
        if (antenna?.exists) info.antenna = antenna.path
      }
      const requiredFiles = this.requiredFilesForStepInfo(request.id, step)
      const missing = requiredFiles
        .filter((file) => !file.exists)
        .map((file) => file.path)
      const messages = [...statErrors, ...stepInfoResult.errors]
      const response =
        messages.length > 0 ? 'error' : missing.length > 0 ? 'missing' : 'available'

      return {
        step: step.name,
        id: request.id,
        response,
        info,
        missing,
        message: messages,
      }
    } catch (error) {
      return {
        step: request.step,
        id: request.id,
        response: 'error',
        info: {},
        missing: [],
        message: [formatErrorMessage('Failed to resolve workspace step info', error)],
      }
    }
  }

  private async buildIndex(root: string): Promise<IndexBuildResult> {
    const messages: string[] = []
    const statErrors: string[] = []
    const flowPath = join(root, 'home', 'flow.json')
    const parametersLocation = await locateWorkspaceParametersFile(root)
    const parametersPath = parametersLocation.path
    const checklistPath = join(root, 'home', 'checklist.json')

    const [flowJson, parametersJson, checklistJson] = await Promise.all([
      this.describeFile(flowPath, 'flow', statErrors),
      this.describeFile(parametersPath, 'parameters', statErrors),
      this.describeFile(checklistPath, 'checklist', statErrors),
    ])

    const parameters = await this.readParametersForIndex(
      root,
      parametersLocation,
      messages,
    )
    const flowData = await this.readJsonForIndex(flowPath, messages)

    if (!parametersJson.exists)
      messages.push(`Missing workspace parameters: ${parametersPath}`)
    if (!flowJson.exists) messages.push(`Missing workspace flow: ${flowPath}`)

    const design = stringValue(parameters, 'Design') || stringValue(parameters, 'design')
    const topModule =
      stringValue(parameters, 'Top module') || stringValue(parameters, 'top_module')
    const pdk = stringValue(parameters, 'PDK') || stringValue(parameters, 'pdk')
    const steps =
      isRecord(flowData) && Array.isArray(flowData.steps)
        ? flowData.steps
            .map((step) => readFlowStep(step, flowData.schema_version === 3))
            .filter(
              (step): step is FlowStepInput =>
                step !== null && !isObsoleteFlowStepName(step.name),
            )
        : []
    const flowSteps = await Promise.all(
      steps.map((step) =>
        this.buildStepResource(root, design, topModule, step, statErrors),
      ),
    )
    const tech = await this.discoverTechResources(root, design, flowSteps, statErrors)
    const status = resolveIndexStatus({
      messages,
      statErrors,
      parametersExists: parametersJson.exists,
      flowExists: flowJson.exists,
    })

    return {
      index: {
        root,
        design,
        topModule,
        pdk,
        home: {
          flowJson,
          parametersJson,
          checklistJson,
        },
        parameters,
        flow: {
          steps: flowSteps,
        },
        ...(tech ? { tech } : {}),
        status,
        messages: [...messages, ...statErrors],
      },
      statErrors,
    }
  }

  private async buildStepResource(
    root: string,
    design: string,
    topModule: string,
    step: FlowStepInput,
    errors: string[],
  ): Promise<WorkspaceStepResource> {
    const tool = step.tool || 'unknown'
    const directory = join(
      root,
      step.directory ?? workspaceStepDirectoryName(step.name, tool),
    )
    const resources = createEmptyBuckets()
    const toolKey = tool.toLowerCase()

    if (toolKey === 'yosys') {
      addYosysResources(resources, directory, design, step.name)
    } else if (eccFlowStepKey(step.name) === 'postroutelec' || toolKey === 'ecc') {
      addEccLikeResources(resources, directory, design, topModule, step.name)
    } else if (toolKey === 'dreamplace') {
      addEccLikeResources(resources, directory, design, topModule, step.name)
    } else if (toolKey === 'sizer') {
      addEccLikeResources(
        resources,
        directory,
        design,
        topModule,
        step.name,
        workspaceStepFileName(step.name, tool),
      )
    } else if (isFrontendTool(toolKey)) {
      addFrontendResources(resources, directory, design, step.name)
    } else {
      addUnknownResources(resources, directory, step.name)
    }

    await this.discoverReportFiles(resources, directory, errors)
    await this.describeBuckets(resources, errors)
    const { image, geometryManifest } = resources.output
    await Promise.all([
      image && !image.exists && geometryManifest
        ? this.describeFile(
            join(directory, 'output', 'thumbnail.png'),
            image.kind,
            errors,
          ).then((thumbnail) => {
            if (thumbnail.exists) resources.output.image = thumbnail
          })
        : undefined,
      geometryManifest && !geometryManifest.exists
        ? this.describeFile(
            join(directory, 'output', 'geometry', 'geometry.manifest'),
            geometryManifest.kind,
            errors,
          ).then((manifest) => {
            resources.output.geometryManifest = manifest
          })
        : undefined,
    ])

    return {
      name: step.name,
      tool,
      state: step.state,
      runtime: step.runtime,
      ...(step.peakMemoryMb === undefined ? {} : { peakMemoryMb: step.peakMemoryMb }),
      directory,
      info: step.info,
      resources,
    }
  }

  private async discoverTechResources(
    root: string,
    design: string,
    flowSteps: WorkspaceStepResource[],
    errors: string[],
  ): Promise<WorkspaceTechResources | undefined> {
    if (!design) return undefined

    const candidateRoots = uniqueStrings([
      join(root, `${design}_view`),
      ...flowSteps.map((step) =>
        join(step.directory, 'output', `${design}_${step.name}_view`),
      ),
    ])

    for (const packageRoot of candidateRoots) {
      const tech = await this.describeTechPackage(packageRoot, errors)
      if (tech) return tech
    }

    return undefined
  }

  private async describeTechPackage(
    packageRoot: string,
    errors: string[],
  ): Promise<WorkspaceTechResources | undefined> {
    const manifestPath = join(packageRoot, 'manifest.json')
    const manifest = await this.describeFile(manifestPath, 'tech-json', errors)
    if (!manifest.exists) return undefined

    const manifestJson = await this.readJsonForIndex(manifestPath, errors)
    const files = isRecord(manifestJson?.files) ? manifestJson.files : {}
    const filePath = (key: string, fallback: string): string => {
      const value = files[key]
      return typeof value === 'string' && value.length > 0 ? value : fallback
    }

    const metaPath = filePath('meta', 'meta.json')
    const meta = await this.describeFile(join(packageRoot, metaPath), 'tech-json', errors)
    const [layers, sites, vias, cellMasters] = await Promise.all([
      this.describeFile(
        join(packageRoot, filePath('layers', 'tech/layers.json')),
        'tech-json',
        errors,
      ),
      this.describeFile(
        join(packageRoot, filePath('sites', 'tech/sites.json')),
        'tech-json',
        errors,
      ),
      this.describeFile(
        join(packageRoot, filePath('vias', 'tech/vias.json')),
        'tech-json',
        errors,
      ),
      this.describeFile(
        join(packageRoot, filePath('cell_masters', 'tech/cell_masters.json')),
        'tech-json',
        errors,
      ),
    ])

    return {
      packageRoot,
      source: 'view-package',
      manifest,
      ...(meta.exists ? { meta } : {}),
      layers,
      sites,
      vias,
      cellMasters,
    }
  }

  private async describeBuckets(
    resources: StepFileBuckets,
    errors: string[],
  ): Promise<void> {
    const files = collectFiles(resources)
    await Promise.all(
      files.map(async (file) => {
        const described = await this.describeFile(file.path, file.kind, errors)
        Object.assign(file, described)
      }),
    )
    await this.resolveLegacyVerilog(resources, errors)
  }

  private async resolveLegacyVerilog(
    resources: StepFileBuckets,
    errors: string[],
  ): Promise<void> {
    const verilog = resources.output.verilog
    if (!verilog || verilog.exists || !verilog.path.endsWith('.v.gz')) return

    const legacy = await this.describeFile(
      verilog.path.slice(0, -'.gz'.length),
      verilog.kind,
      errors,
    )
    if (legacy.exists) resources.output.verilog = legacy
  }

  /**
   * Keep the resource index aligned with every artifact emitted below a step's
   * report directory. Some steps, notably STA, use nested corner directories
   * rather than a fixed report path known before execution.
   */
  private async discoverReportFiles(
    resources: StepFileBuckets,
    directory: string,
    errors: string[],
  ): Promise<void> {
    const reportDirectory = join(directory, 'report')
    const reportPaths = await this.findReportFiles(reportDirectory, errors)
    const knownPaths = new Set(
      collectBucketFiles(resources.report).map((file) => file.path),
    )

    for (const reportPath of reportPaths) {
      if (knownPaths.has(reportPath)) continue
      const relativePath = relative(reportDirectory, reportPath).replaceAll('\\', '/')
      resources.report[`rpt:${relativePath}`] = createFile(reportPath, 'report')
    }
  }

  private async findReportFiles(directory: string, errors: string[]): Promise<string[]> {
    let canonicalDirectory: string
    try {
      canonicalDirectory =
        await this.projectScopeProvider.requestProjectPathAccess(directory)
    } catch (error) {
      if (isNodeErrorWithCode(error, 'ENOENT')) return []
      errors.push(
        formatErrorMessage(`Failed to read report directory: ${directory}`, error),
      )
      return []
    }

    const reportPaths: string[] = []
    const visit = async (currentDirectory: string): Promise<void> => {
      try {
        const entries = await readdir(currentDirectory, {
          encoding: 'utf8',
          withFileTypes: true,
        })
        for (const entry of entries.sort((left, right) =>
          left.name.localeCompare(right.name),
        )) {
          const entryPath = join(currentDirectory, entry.name)
          if (entry.isDirectory()) {
            await visit(entryPath)
          } else if (entry.isFile()) {
            reportPaths.push(entryPath)
          }
        }
      } catch (error) {
        if (isNodeErrorWithCode(error, 'ENOENT')) return
        errors.push(
          formatErrorMessage(
            `Failed to read report directory: ${currentDirectory}`,
            error,
          ),
        )
        return
      }
    }

    await visit(canonicalDirectory)
    return reportPaths
  }

  private async describeFile(
    path: string,
    kind: WorkspaceResourceFileKind,
    errors: string[],
  ): Promise<WorkspaceResourceFile> {
    try {
      const canonicalPath = await this.projectScopeProvider.requestProjectPathAccess(path)
      const fileStats = await stat(canonicalPath)
      return {
        path: canonicalPath,
        exists: true,
        kind,
        sizeBytes: fileStats.size,
        mtimeMs: fileStats.mtimeMs,
      }
    } catch (error) {
      if (isNodeErrorWithCode(error, 'ENOENT')) {
        return { path, exists: false, kind }
      }

      errors.push(formatErrorMessage(`Failed to stat workspace resource: ${path}`, error))
      return { path, exists: false, kind }
    }
  }

  private async readJsonForIndex(
    path: string,
    messages: string[],
  ): Promise<Record<string, unknown> | null> {
    try {
      return await this.readJsonOrNull(path)
    } catch (error) {
      messages.push(formatErrorMessage(`Failed to parse workspace JSON: ${path}`, error))
      return null
    }
  }

  private async readParametersForIndex(
    root: string,
    location: WorkspaceParametersFileLocation,
    messages: string[],
  ): Promise<Record<string, unknown> | null> {
    try {
      const raw = await this.readTextOrNull(location.path)
      if (raw === null) return null
      return parseWorkspaceParametersText(raw, location.format, root)
    } catch (error) {
      messages.push(
        formatErrorMessage(
          `Failed to parse workspace parameters: ${location.path}`,
          error,
        ),
      )
      return null
    }
  }

  private async readTextOrNull(path: string): Promise<string | null> {
    try {
      const canonicalPath = await this.projectScopeProvider.requestProjectPathAccess(path)
      const handle = await open(canonicalPath, 'r')
      try {
        const { bytes } = await readBoundedHandle(handle, WORKSPACE_INDEX_JSON_MAX_BYTES)
        if (!bytes) {
          throw new Error(
            `Workspace config exceeds ${WORKSPACE_INDEX_JSON_MAX_BYTES} bytes: ${path}`,
          )
        }
        return bytes.toString('utf8')
      } finally {
        await handle.close()
      }
    } catch (error) {
      if (isNodeErrorWithCode(error, 'ENOENT')) {
        return null
      }

      throw error
    }
  }

  private async readJsonOrNull(path: string): Promise<Record<string, unknown> | null> {
    try {
      const raw = await this.readTextOrNull(path)
      if (raw === null) return null
      const parsed: unknown = JSON.parse(raw)
      return isRecord(parsed) ? parsed : {}
    } catch (error) {
      if (isNodeErrorWithCode(error, 'ENOENT')) {
        return null
      }

      throw error
    }
  }

  private async buildStepInfoResponse(
    id: WorkspaceStepInfoRequest['id'],
    step: WorkspaceStepResource,
    root: string,
  ): Promise<StepInfoBuildResult> {
    switch (id) {
      case 'layout':
        return stepInfo({
          db: step.resources.output.db?.path,
          def: step.resources.output.def?.path,
          gds: step.resources.output.gds?.path,
          image: step.resources.output.image?.path,
          json: step.resources.output.json?.path,
          viewJson: step.resources.output.viewJson?.path,
          geometryManifest: step.resources.output.geometryManifest?.path,
        })
      case 'views':
        return stepInfo({
          image: step.resources.output.image?.path,
          json: step.resources.output.json?.path,
          metrics: step.resources.analysis.metrics?.path,
          information: {},
        })
      case 'metrics':
        return stepInfo({ metrics: step.resources.analysis.metrics?.path })
      case 'subflow':
        return stepInfo({ path: step.resources.subflow.path?.path })
      case 'analysis':
        return stepInfo(buildAnalysisInfo(step))
      case 'checklist':
        return stepInfo({ path: step.resources.checklist.path?.path })
      case 'config':
        return stepInfo(buildConfigInfo(step))
      case 'maps':
        return await this.buildDensityMapInfo(step)
      case 'sta':
        return stepInfo({ sta: nestedResourcePaths(step.resources.report.sta) })
      case 'frontend_review_runs': {
        if (step.name !== 'review' || step.tool !== 'fe' || !this.reviewCapabilities)
          throw new Error('Select RTL Review.')
        const [capabilities, history] = await Promise.all([
          this.reviewCapabilities(),
          reviewHistory(root),
        ])
        return stepInfo({ root, ...capabilities, history })
      }
      case 'frontend_review_settings': {
        if (step.name !== 'review' || step.tool !== 'fe')
          throw new Error('Select RTL Review.')
        const parameters = await this.readParameters()
        if (
          parameters?.['Design Tool'] !== 'frontend' ||
          (await this.projectScopeProvider.getProjectRoot()) !== root
        )
          throw new Error('Select an ECC-FE workspace.')
        const settings = frontendReviewSettings(parameters)
        const readOnly = await isFixedReviewRun(root)
        try {
          const tools = await this.reviewDoctor?.(root)
          return stepInfo({ root, settings, readOnly, tools })
        } catch (error) {
          return stepInfo({
            root,
            settings,
            readOnly,
            toolError: formatErrorMessage('Tool check failed', error),
          })
        }
      }
      case 'frontend_review_scope':
        if (step.name !== 'review' || step.tool !== 'fe' || !this.readReviewScope) {
          throw new Error('Review checks require an ECC-FE Review step.')
        }
        if (!['success', 'invalid', 'incomplete'].includes(step.state.toLowerCase())) {
          throw new Error('No completed Review run is available.')
        }
        return stepInfo(await this.readReviewScope(root))
      case 'frontend_detail':
        return await this.buildFrontendDetailInfo(step, root)
    }
  }

  private async buildFrontendDetailInfo(
    step: WorkspaceStepResource,
    root: string,
  ): Promise<StepInfoBuildResult> {
    // A single-step rerun can leave the previous report on disk while the
    // engine revalidates it. The live flow state takes precedence over that snapshot.
    if (step.info.stale === true) {
      return stepInfo({
        step: step.name,
        tool: step.tool,
        state: step.state,
        runtime: step.runtime,
        info: step.info,
        summary: { status: step.state },
        logs: [],
        reports: [],
        artifacts: [],
      })
    }
    const [handoff, coverage] = await Promise.all([
      this.readOptionalFrontendReport(join(root, 'handoff', 'handoff.json')),
      eccFlowStepKey(step.name) === 'sim'
        ? this.readOptionalFrontendReport(join(step.directory, 'report', 'coverage.json'))
        : null,
    ])
    const reports = {
      ...(isRecord(handoff?.design) ? { handoff: { design: handoff.design } } : {}),
      ...(coverage
        ? { coverage: { status: coverage.status, by_ownership: coverage.by_ownership } }
        : {}),
    }
    const detailPath = nestedResource(step.resources.report, 'frontend_detail')?.path
    if (detailPath) {
      const detail = await this.readJsonOrNull(detailPath)
      if (detail) {
        if (Object.hasOwn(detail, 'qor')) return stepInfo({ ...detail, ...reports })
        const qor = await this.readFrontendQor(step.directory)
        return stepInfo({ ...detail, ...reports, ...(qor ? { qor } : {}) })
      }
    }

    const cases = await this.readFrontendCases(
      nestedResource(step.resources.report, 'cases')?.path,
    )
    return stepInfo({
      ...reports,
      step: step.name,
      tool: step.tool,
      state: step.state,
      runtime: step.runtime,
      directory: step.directory,
      log: step.resources.log.file?.path,
      report: step.resources.report.step?.path,
      subflow: step.resources.subflow.path?.path,
      cases,
    })
  }

  private async readOptionalFrontendReport(
    path: string,
  ): Promise<Record<string, unknown> | null> {
    try {
      return await this.readJsonOrNull(path)
    } catch {
      // Optional reports may be incomplete while the runtime is writing them.
      return null
    }
  }

  private async readFrontendQor(
    stepDirectory: string,
  ): Promise<Record<string, unknown> | null> {
    const analysisDirectory = join(stepDirectory, 'analysis')
    const [metrics, summary, hotspots] = await Promise.all([
      this.readJsonOrNull(join(analysisDirectory, 'qor_metrics.json')),
      this.readJsonOrNull(join(analysisDirectory, 'qor_summary.json')),
      this.readJsonOrNull(join(analysisDirectory, 'qor_hotspots.json')),
    ])
    if (!metrics && !summary && !hotspots) return null
    return { metrics, summary, hotspots }
  }

  private async readFrontendCases(path: string | undefined): Promise<unknown[]> {
    if (!path) return []
    const report = await this.readJsonOrNull(path)
    return Array.isArray(report?.cases) ? report.cases : []
  }

  private async buildDensityMapInfo(
    step: WorkspaceStepResource,
  ): Promise<StepInfoBuildResult> {
    const directory = join(step.directory, 'feature', 'density_map')

    try {
      const canonicalDirectory =
        await this.projectScopeProvider.requestProjectPathAccess(directory)
      const entries = await readdir(canonicalDirectory, { withFileTypes: true })
      const csvEntries = entries
        .filter(
          (entry) =>
            entry.isFile() &&
            entry.name.toLowerCase().endsWith('.csv') &&
            entry.name.toLowerCase() !== 'layout.csv',
        )
        .sort((a, b) => a.name.localeCompare(b.name))

      return stepInfo(
        Object.fromEntries(
          csvEntries.map((entry) => [
            stripCsvExtension(entry.name),
            {
              path: join(canonicalDirectory, entry.name),
              info: [],
            },
          ]),
        ),
      )
    } catch (error) {
      if (isNodeErrorWithCode(error, 'ENOENT')) return stepInfo({})

      return {
        info: {},
        errors: [
          formatErrorMessage(
            `Failed to read workspace density maps: ${directory}`,
            error,
          ),
        ],
      }
    }
  }

  private requiredFilesForStepInfo(
    id: WorkspaceStepInfoRequest['id'],
    step: WorkspaceStepResource,
  ): WorkspaceResourceFile[] {
    switch (id) {
      case 'layout':
        if (step.resources.output.geometryManifest?.exists) {
          return [step.resources.output.geometryManifest]
        }
        return existingResourceRefs([
          step.resources.output.def,
          step.resources.output.gds,
          step.resources.output.image,
          step.resources.output.db,
        ])
      case 'views':
        return existingResourceRefs([
          step.resources.output.image,
          step.resources.output.json,
          step.resources.analysis.metrics,
        ])
      case 'metrics':
        return existingResourceRefs([step.resources.analysis.metrics])
      case 'subflow':
        return existingResourceRefs([step.resources.subflow.path])
      case 'analysis':
        return analysisFiles(step)
      case 'checklist':
        return existingResourceRefs([step.resources.checklist.path])
      case 'config':
        return configFiles(step)
      case 'maps':
      case 'frontend_review_scope':
      case 'frontend_review_runs':
      case 'frontend_review_settings':
        return []
      case 'sta':
        return resourceRecordValues(step.resources.report.sta)
      case 'frontend_detail': {
        const snapshot = nestedResource(step.resources.report, 'frontend_detail')
        if (snapshot?.exists) return [snapshot]
        return existingResourceRefs([
          step.resources.log.file,
          nestedResource(step.resources.report, 'step'),
          step.resources.subflow.path,
        ])
      }
    }
  }
}

function createFile(
  path: string,
  kind: WorkspaceResourceFileKind,
): WorkspaceResourceFile {
  return { path, exists: false, kind }
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values))
}

export function workspaceStepDirectoryName(stepName: string, tool: string): string {
  // Workaround for Sizer step directory name
  // Perhaps we should establish some conventions for naming folder paths
  // during the creation of the ecc tool directory to better unify these paths.
  if (tool.toLowerCase() === 'sizer') {
    return `${stepName.trim().split(/\s+/).join('_').toLowerCase()}_sizer`
  }
  return `${stepName}_${tool}`
}

function workspaceStepFileName(stepName: string, tool: string): string {
  if (tool.toLowerCase() === 'sizer') {
    return stepName.trim().split(/\s+/).join('_').toLowerCase()
  }
  return stepName
}

function createEmptyBuckets(): StepFileBuckets {
  return {
    output: {},
    data: {},
    feature: {},
    report: {},
    log: {},
    script: {},
    analysis: {},
    subflow: {},
    checklist: {},
    config: {},
  }
}

function addEccLikeResources(
  resources: StepFileBuckets,
  directory: string,
  design: string,
  topModule: string,
  stepName: string,
  outputStepName = stepName,
): void {
  resources.output.dir = createFile(join(directory, 'output'), 'output')
  resources.output.def = createFile(
    join(directory, 'output', `${design}_${outputStepName}.def.gz`),
    'output',
  )
  resources.output.verilog = createFile(
    join(directory, 'output', `${design}_${outputStepName}.v.gz`),
    'output',
  )
  resources.output.gds = createFile(
    join(directory, 'output', `${design}_${stepName}.gds`),
    'output',
  )
  resources.output.db = createFile(
    join(directory, 'output', `${design}_${stepName}_db`),
    'output',
  )
  resources.output.image = createFile(
    join(directory, 'output', `${design}_${stepName}.png`),
    'layout-image',
  )
  resources.output.json = createFile(
    join(directory, 'output', `${design}_${stepName}.json`),
    'layout-json',
  )
  resources.output.viewJson = createFile(
    join(directory, 'output', `${design}_${stepName}_view`),
    'view-json',
  )
  resources.output.geometry = createFile(join(directory, 'output', 'geometry'), 'output')
  resources.output.geometryManifest = createFile(
    join(directory, 'output', 'design.edb'),
    'output',
  )
  resources.output.lef = createFile(
    join(directory, 'output', `${design}_${stepName}.lef`),
    'output',
  )
  resources.output.lib = createFile(
    join(directory, 'output', `${design}_${stepName}.lib`),
    'output',
  )
  resources.data.dir = createFile(join(directory, 'data'), 'unknown')
  resources.data.sta = createFile(join(directory, 'data', 'sta'), 'unknown')
  resources.feature.dir = createFile(join(directory, 'feature'), 'analysis')
  resources.feature.db = createFile(
    join(directory, 'feature', `${stepName}.db.json`),
    'analysis',
  )
  resources.feature.step = createFile(
    join(directory, 'feature', `${stepName}.step.json`),
    'analysis',
  )
  resources.feature.map = createFile(
    join(directory, 'feature', `${stepName}.map.json`),
    'analysis',
  )
  resources.feature.timing = createFile(
    join(directory, 'data', 'sta', `${topModule}.rpt.json`),
    'analysis',
  )
  resources.report.dir = createFile(join(directory, 'report'), 'report')
  resources.report.db = createFile(
    join(directory, 'report', `${stepName}.db.rpt`),
    'report',
  )
  resources.report.step = createFile(
    join(directory, 'report', `${stepName}.rpt`),
    'report',
  )
  resources.report.sta = {
    timing: createFile(join(directory, 'data', 'sta', `${topModule}.rpt`), 'report'),
    hold: createFile(join(directory, 'data', 'sta', `${topModule}_hold.skew`), 'report'),
    setup: createFile(
      join(directory, 'data', 'sta', `${topModule}_setup.skew`),
      'report',
    ),
    cap: createFile(join(directory, 'data', 'sta', `${topModule}.cap`), 'report'),
    fanout: createFile(join(directory, 'data', 'sta', `${topModule}.fanout`), 'report'),
    trans: createFile(join(directory, 'data', 'sta', `${topModule}.trans`), 'report'),
  }
  resources.log.file = createFile(join(directory, 'log', `${stepName}.log`), 'log')
  resources.script.main = createFile(
    join(directory, 'script', `${stepName}_main.tcl`),
    'script',
  )
  resources.analysis.metrics = createFile(
    join(directory, 'analysis', 'qor_metrics.json'),
    'metrics',
  )
  resources.analysis.statis_csv = createFile(
    join(directory, 'analysis', `${stepName}_statis.csv`),
    'analysis',
  )
  resources.subflow.path = createFile(join(directory, 'subflow.json'), 'subflow')
  resources.checklist.path = createFile(join(directory, 'checklist.json'), 'checklist')
}

function addYosysResources(
  resources: StepFileBuckets,
  directory: string,
  design: string,
  stepName: string,
): void {
  resources.output.dir = createFile(join(directory, 'output'), 'output')
  resources.output.def = createFile(
    join(directory, 'output', `${design}_${stepName}.def.gz`),
    'output',
  )
  resources.output.verilog = createFile(
    join(directory, 'output', `${design}_${stepName}.v.gz`),
    'output',
  )
  resources.output.fixed_verilog = createFile(
    join(directory, 'output', `${design}_${stepName}_fixed.v`),
    'output',
  )
  resources.output.json = createFile(
    join(directory, 'output', `${design}_${stepName}.json`),
    'layout-json',
  )
  resources.output.report = createFile(
    join(directory, 'output', `${design}_${stepName}.rpt`),
    'report',
  )
  resources.output.image = createFile(
    join(directory, 'output', `${design}_${stepName}.png`),
    'layout-image',
  )
  resources.feature.generic_stat = createFile(
    join(directory, 'feature', `${stepName}_generic_stat.json`),
    'analysis',
  )
  resources.feature.stat = createFile(
    join(directory, 'feature', `${stepName}_stat.json`),
    'analysis',
  )
  resources.report.stat = createFile(
    join(directory, 'report', `${stepName}_stat.json`),
    'report',
  )
  resources.report.check = createFile(
    join(directory, 'report', `${stepName}_check.rpt`),
    'report',
  )
  resources.log.file = createFile(join(directory, 'log', `${stepName}.log`), 'log')
  resources.script.main = createFile(
    join(directory, 'script', `${stepName}_main.tcl`),
    'script',
  )
  resources.analysis.metrics = createFile(
    join(directory, 'analysis', 'qor_metrics.json'),
    'metrics',
  )
  resources.subflow.path = createFile(join(directory, 'subflow.json'), 'subflow')
  resources.checklist.path = createFile(join(directory, 'checklist.json'), 'checklist')
}

function isFrontendTool(tool: string): boolean {
  return tool === 'fe' || tool === 'slang' || tool === 'verilator'
}

function addFrontendResources(
  resources: StepFileBuckets,
  directory: string,
  design: string,
  stepName: string,
): void {
  resources.output.dir = createFile(join(directory, 'output'), 'output')
  resources.output.json = createFile(
    join(directory, 'output', `${design}_${stepName}.json`),
    'layout-json',
  )
  resources.output.merged_filelist = createFile(
    join(directory, 'output', 'merged_rtl.f'),
    'output',
  )
  resources.output.prepared_inputs = createFile(
    join(directory, 'output', 'prepared_inputs.json'),
    'output',
  )
  resources.output.sim_binary = createFile(
    join(directory, 'output', `${design}_sim`),
    'output',
  )
  resources.output.cases = createFile(join(directory, 'output', 'cases'), 'output')
  resources.data.dir = createFile(join(directory, 'data'), 'unknown')
  resources.feature.dir = createFile(join(directory, 'feature'), 'analysis')
  resources.report.dir = createFile(join(directory, 'report'), 'report')
  resources.report.step = createFile(
    join(directory, 'report', `${stepName}.rpt`),
    'report',
  )
  resources.report.log = createFile(join(directory, 'report', 'log.txt'), 'log')
  resources.report.cases = createFile(join(directory, 'report', 'cases.json'), 'report')
  resources.report.frontend_detail = createFile(
    join(directory, 'report', 'frontend_detail.json'),
    'report',
  )
  resources.report.build_programs = createFile(
    join(directory, 'report', 'build_programs.log.txt'),
    'log',
  )
  resources.log.file = createFile(join(directory, 'log', 'log.txt'), 'log')
  resources.script.main = createFile(
    join(directory, 'script', `${stepName}_main.tcl`),
    'script',
  )
  resources.analysis.metrics = createFile(
    join(directory, 'analysis', `${stepName}_metrics.json`),
    'metrics',
  )
  resources.analysis.statis_csv = createFile(
    join(directory, 'analysis', `${stepName}_statis.csv`),
    'analysis',
  )
  resources.subflow.path = createFile(join(directory, 'subflow.json'), 'subflow')
  resources.checklist.path = createFile(join(directory, 'checklist.json'), 'checklist')
  resources.config.flow = createFile(
    join(directory, 'config', 'flow_config.json'),
    'config',
  )
}

function addUnknownResources(
  resources: StepFileBuckets,
  directory: string,
  stepName: string,
): void {
  resources.output.dir = createFile(join(directory, 'output'), 'output')
  resources.analysis.dir = createFile(join(directory, 'analysis'), 'analysis')
  resources.log.file = createFile(join(directory, 'log', `${stepName}.log`), 'log')
  resources.subflow.path = createFile(join(directory, 'subflow.json'), 'subflow')
  resources.checklist.path = createFile(join(directory, 'checklist.json'), 'checklist')
}

function collectFiles(resources: StepFileBuckets): WorkspaceResourceFile[] {
  return Object.values(resources).flatMap((bucket) => collectBucketFiles(bucket))
}

function collectBucketFiles(
  bucket: Record<string, WorkspaceResourceFile | Record<string, WorkspaceResourceFile>>,
): WorkspaceResourceFile[] {
  return Object.values(bucket).flatMap((value) => {
    if (isWorkspaceResourceFile(value)) return [value]
    return Object.values(value)
  })
}

function isWorkspaceResourceFile(value: unknown): value is WorkspaceResourceFile {
  return (
    isRecord(value) && typeof value.path === 'string' && typeof value.exists === 'boolean'
  )
}

function readFlowStep(value: unknown, directoryRequired: boolean): FlowStepInput | null {
  if (!isRecord(value)) return null
  const directory = value.directory
  if (
    (directoryRequired || directory !== undefined) &&
    !isWorkspaceStepDirectory(directory)
  ) {
    return null
  }
  const name = typeof value.name === 'string' ? value.name : ''
  if (!name) return null

  return {
    ...(typeof directory === 'string' ? { directory } : {}),
    name,
    tool: typeof value.tool === 'string' ? value.tool : 'unknown',
    state: typeof value.state === 'string' ? value.state : '',
    runtime: typeof value.runtime === 'string' ? value.runtime : '',
    ...(typeof value['peak memory (mb)'] === 'number' &&
    Number.isFinite(value['peak memory (mb)'])
      ? { peakMemoryMb: value['peak memory (mb)'] }
      : {}),
    info: isRecord(value.info) ? value.info : {},
  }
}

function stringValue(record: Record<string, unknown> | null, key: string): string {
  const value = record?.[key]
  return typeof value === 'string' ? value : ''
}

function resolveIndexStatus(input: {
  messages: string[]
  statErrors: string[]
  parametersExists: boolean
  flowExists: boolean
}): WorkspaceResourceStatus {
  if (
    input.messages.some((message) => message.startsWith('Failed to parse')) ||
    input.statErrors.length > 0
  ) {
    return 'error'
  }
  if (!input.parametersExists || !input.flowExists) return 'missing'
  return 'available'
}

function buildAnalysisInfo(step: WorkspaceStepResource): Record<string, unknown> {
  const tool = step.tool.toLowerCase()
  if (tool === 'yosys') {
    return {
      metrics: step.resources.analysis.metrics?.path,
      'data summary': step.resources.feature.stat?.path,
      'step report': {
        stat: nestedResourcePath(step.resources.report, 'stat'),
        check: nestedResourcePath(step.resources.report, 'check'),
      },
    }
  }

  return {
    metrics: step.resources.analysis.metrics?.path,
    statis: step.resources.analysis.statis_csv?.path,
    'data summary': step.resources.feature.db?.path,
    'step feature': step.resources.feature.step?.path,
    'step report': nestedResourcePath(step.resources.report, 'db'),
  }
}

function analysisFiles(step: WorkspaceStepResource): WorkspaceResourceFile[] {
  const tool = step.tool.toLowerCase()
  if (tool === 'yosys') {
    return existingResourceRefs([
      step.resources.analysis.metrics,
      step.resources.feature.stat,
      nestedResource(step.resources.report, 'stat'),
      nestedResource(step.resources.report, 'check'),
    ])
  }

  return existingResourceRefs([
    step.resources.analysis.metrics,
    step.resources.analysis.statis_csv,
    step.resources.feature.db,
    step.resources.feature.step,
    nestedResource(step.resources.report, 'db'),
  ])
}

function buildConfigInfo(step: WorkspaceStepResource): Record<string, unknown> {
  const tool = step.tool.toLowerCase()
  return isFrontendTool(tool) ? { config: step.resources.config.flow?.path } : {}
}

function stepInfo(info: Record<string, unknown>): StepInfoBuildResult {
  return { info, errors: [] }
}

function stripCsvExtension(filename: string): string {
  return filename.replace(/\.csv$/i, '')
}

function configFiles(step: WorkspaceStepResource): WorkspaceResourceFile[] {
  const tool = step.tool.toLowerCase()
  return isFrontendTool(tool) ? existingResourceRefs([step.resources.config.flow]) : []
}

function existingResourceRefs(
  files: Array<WorkspaceResourceFile | undefined>,
): WorkspaceResourceFile[] {
  return files.filter((file): file is WorkspaceResourceFile => file !== undefined)
}

function nestedResource(
  bucket: StepFileBuckets[ResourceBucketName],
  key: string,
): WorkspaceResourceFile | undefined {
  const value = bucket[key]
  return isWorkspaceResourceFile(value) ? value : undefined
}

function nestedResourcePath(
  bucket: StepFileBuckets[ResourceBucketName],
  key: string,
): string | undefined {
  return nestedResource(bucket, key)?.path
}

function nestedResourcePaths(
  value: unknown,
): Record<string, string> | string | undefined {
  if (isWorkspaceResourceFile(value)) return value.path
  if (!isRecord(value)) return undefined

  return Object.fromEntries(
    Object.entries(value)
      .filter((entry): entry is [string, WorkspaceResourceFile] =>
        isWorkspaceResourceFile(entry[1]),
      )
      .map(([key, file]) => [key, file.path]),
  )
}

function resourceRecordValues(value: unknown): WorkspaceResourceFile[] {
  if (isWorkspaceResourceFile(value)) return [value]
  if (!isRecord(value)) return []
  return Object.values(value).filter(isWorkspaceResourceFile)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNodeErrorWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' && error !== null && 'code' in error && error.code === code
  )
}

function formatErrorMessage(prefix: string, error: unknown): string {
  if (error instanceof Error) return `${prefix}: ${error.message}`
  return prefix
}
