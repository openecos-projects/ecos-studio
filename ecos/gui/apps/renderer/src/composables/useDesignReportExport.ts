import { ui } from '@/i18n/messages'
import { computed, onUnmounted, reactive, ref, watch, type Ref } from 'vue'
import {
  canonicalizeStageName,
  eccStaTimingIssuesPath,
  eccStepAnalysisPaths,
  extractDesignReportData,
  generateDesignReport,
  joinLocalPath,
  parsePowerRpt,
  parseQorSummaryRpt,
  projectManagementWorkspaceStepAnalysisSpecs,
  type DesignReportData,
  type DesignReportExportOptions,
  type DesignReportFormat,
  type EccFlowStepDirectoryRecord,
  type ParsedPowerMetrics,
  type ParsedQorSummaryMetrics,
  type WorkspaceResourceIndex,
} from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'
import {
  getWorkspaceResourceIndexApi,
  getWorkspaceRuntimeSnapshotApi,
  readWorkspaceFlowResourceApi,
  readWorkspaceParametersResourceApi,
} from '@/api/workspaceResources'
import { resolveProjectPathAccess } from '@/utils/projectFs'
import {
  readOptionalProjectTextFile,
  resolveProjectFilePath,
  writeProjectTextFile,
} from '@/utils/projectFiles'
import { parseDrcStatisCsv } from '@/components/flow-insights/flowInsightsData'

interface WorkspaceProject {
  path?: string
  name?: string
  pdk?: string
  topModule?: string
  designTool?: string
  frequencyTarget?: number
}

interface ToastOptions {
  severity?: 'success' | 'info' | 'warn' | 'error' | 'secondary' | 'contrast'
  summary: string
  detail?: string
  life?: number
}

interface UseDesignReportExportDependencies {
  currentProject: Readonly<Ref<WorkspaceProject | null | undefined>>
  showToast(options: ToastOptions): void
  workspaceSession?: Readonly<Ref<{ state: string; workspaceId: string }>>
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatFileExtension(format: DesignReportFormat): string {
  switch (format) {
    case 'latex':
      return 'tex'
    case 'markdown':
      return 'md'
    case 'typst':
      return 'typ'
    case 'csv':
      return 'csv'
    case 'text':
      return 'txt'
  }
}

async function readJsonFrom(
  path: string | undefined,
  projectPath: string,
): Promise<Record<string, unknown> | null> {
  if (!path) return null
  const authorized = await resolveProjectPathAccess(
    resolveProjectFilePath(path, projectPath),
  )
  if (!authorized) return null
  try {
    const text = await readOptionalProjectTextFile(authorized)
    if (!text) return null
    return JSON.parse(text) as Record<string, unknown>
  } catch {
    return null
  }
}

async function readOptionalTextFrom(
  path: string | undefined,
  projectPath: string,
): Promise<string | null> {
  if (!path) return null
  const authorized = await resolveProjectPathAccess(
    resolveProjectFilePath(path, projectPath),
  )
  if (!authorized) return null
  try {
    return await readOptionalProjectTextFile(authorized)
  } catch {
    return null
  }
}

// An empty summary or a corner label alone cannot replace a legacy timing report.
function hasCornerQor(data: Record<string, unknown> | null): boolean {
  if (!data) return false
  const summary = data.summary as Record<string, unknown> | undefined
  return [data, data.setup, data.hold, summary, summary?.setup, summary?.hold].some(
    (section) =>
      section &&
      typeof section === 'object' &&
      Object.entries(section).some(
        ([key, value]) =>
          /^(?:setup_|hold_)?(?:wns|tns|nvp|frequency_mhz)$/.test(key) &&
          (typeof value === 'number' ||
            (typeof value === 'string' &&
              value.trim() !== '' &&
              Number.isFinite(Number(value)))),
      ),
  )
}

function powerSummaryMw(
  summary: Record<string, unknown> | null,
): ParsedPowerMetrics | null {
  const mw = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? value / 1000
      : null
  const dynamicPowerMw = mw(summary?.dynamic_uw)
  const leakagePowerMw = mw(summary?.leakage_uw)
  const totalPowerMw =
    mw(summary?.total_uw) ??
    (dynamicPowerMw !== null && leakagePowerMw !== null
      ? dynamicPowerMw + leakagePowerMw
      : null)
  if (totalPowerMw === null) return null
  return {
    totalPowerMw,
    dynamicPowerMw,
    leakagePowerMw,
    internalPowerMw: mw(summary?.internal_uw),
    switchingPowerMw: mw(summary?.switching_uw),
    voltageV: null,
  }
}

const COMMON_CORNER_CANDIDATES = [
  'MAX_125/Cworst',
  'MAX_125/RCworst',
  'MIN_m40/Cbest',
  'MIN_m40/Cworst',
  'MIN_m40/RCbest',
  'MIN_m40/RCworst',
  'ML_125/Cbest',
  'ML_125/Cworst',
  'ML_125/RCbest',
  'ML_125/RCworst',
  'TYP_25/TYPICAL',
  'WCL_m40/Cworst',
  'WCL_m40/RCworst',
  'nom_tt_025C_1v80',
  'slow_ss_125C_1v60',
  'fast_ff_m40C_1v95',
  'default',
]

export function useDesignReportExport({
  currentProject,
  showToast,
  workspaceSession,
}: UseDesignReportExportDependencies) {
  const dialogVisible = ref(false)
  const loading = ref(false)
  const error = ref('')
  const selectedFormat = ref<DesignReportFormat>('latex')
  const reportData = ref<DesignReportData | null>(null)
  const exportOptions = reactive<DesignReportExportOptions>({
    includeMultiCorner: true,
    includeStageBreakdown: true,
    includeVerificationBreakdown: true,
    includeProvenance: false,
    latexStandalone: false,
    latexUseBooktabs: true,
    latexUseSiunitx: true,
    typstStandalone: true,
  })

  let unmounted = false
  let loadGeneration = 0

  const generatedContent = computed(() => {
    if (!reportData.value) return ''
    return generateDesignReport(reportData.value, selectedFormat.value, exportOptions)
  })

  watch(
    () => currentProject.value?.path,
    (newPath, oldPath) => {
      if (newPath !== oldPath) {
        loadGeneration++
        reportData.value = null
        error.value = ''
        if (dialogVisible.value) {
          if (newPath) {
            void loadWorkspaceReportData()
          } else {
            closeDesignReportExport()
          }
        }
      }
    },
    { immediate: true },
  )

  onUnmounted(() => {
    unmounted = true
    closeDesignReportExport()
  })

  async function loadWorkspaceReportData(): Promise<void> {
    const workspacePath = currentProject.value?.path
    if (!workspacePath) {
      error.value = 'No active workspace open.'
      return
    }

    const generation = ++loadGeneration
    loading.value = true
    error.value = ''
    const readWorkspaceJson = (path: string | undefined) =>
      readJsonFrom(path, workspacePath)
    const readWorkspaceText = (path: string | undefined) =>
      readOptionalTextFrom(path, workspacePath)

    try {
      const api = getDesktopApi()
      const isBackend = (currentProject.value?.designTool ?? 'backend') === 'backend'

      // 1. Get version info from desktop app
      let versionInfo = null
      try {
        versionInfo = await api.app.getVersions()
      } catch {
        /* ignore */
      }

      // 2. Query workspace resource index
      let resourceIndex: WorkspaceResourceIndex | null = null
      if (!isBackend) {
        try {
          resourceIndex = await getWorkspaceResourceIndexApi()
        } catch {
          /* ignore if index API fails */
        }
      }

      // 3. Backend configuration comes from ECC; frontend keeps its file resources.
      let flow: Record<string, unknown> | null = null
      let parameters: Record<string, unknown> | null = null
      let projectMetadata: Record<string, unknown> | null = null

      let runtimeSnapshot = null
      if (
        isBackend &&
        workspaceSession?.value.state === 'active' &&
        workspaceSession.value.workspaceId
      ) {
        try {
          runtimeSnapshot = await getWorkspaceRuntimeSnapshotApi(
            workspaceSession.value.workspaceId,
          )
        } catch {}
      }

      if (runtimeSnapshot) {
        flow = runtimeSnapshot.flow
        parameters = runtimeSnapshot.parameters
      }

      if (isBackend && !runtimeSnapshot) {
        flow = await readWorkspaceJson('home/flow.json')
        parameters = await readWorkspaceJson('home/parameters.json')
        projectMetadata =
          (await readWorkspaceJson('home/pdk.json')) ||
          (await readWorkspaceJson('config/pdk.json')) ||
          (await readWorkspaceJson('pdk.json'))
      }

      if (!runtimeSnapshot && !isBackend) {
        try {
          flow = await readWorkspaceFlowResourceApi()
        } catch {
          /* ignore */
        }
        if (!flow && resourceIndex?.home.flowJson?.exists) {
          flow = await readWorkspaceJson(resourceIndex.home.flowJson.path)
        }
        if (!flow) flow = await readWorkspaceJson('home/flow.json')

        try {
          parameters = await readWorkspaceParametersResourceApi()
        } catch {
          /* ignore */
        }
        if (!parameters && resourceIndex?.parameters)
          parameters = resourceIndex.parameters
        if (!parameters && resourceIndex?.home.parametersJson?.exists) {
          parameters = await readWorkspaceJson(resourceIndex.home.parametersJson.path)
        }
        if (!parameters) parameters = await readWorkspaceJson('home/parameters.json')

        projectMetadata =
          (await readWorkspaceJson('home/pdk.json')) ||
          (await readWorkspaceJson('config/pdk.json')) ||
          (await readWorkspaceJson('pdk.json'))
      }

      const topModule =
        (!isBackend && (resourceIndex?.topModule || resourceIndex?.design)) ||
        currentProject.value?.topModule ||
        currentProject.value?.name ||
        'gcd'

      // v6 snapshots carry no inlined analysis payloads; backend workspaces use
      // the same bounded artifact-path scanning as frontend workspaces below.
      const stepMetrics: Record<string, unknown> = {}
      const stepSummaries: Record<string, unknown> = {}
      const stepHotspots: Record<string, unknown> = {}

      const stepList =
        resourceIndex &&
        Array.isArray(resourceIndex.flow?.steps) &&
        resourceIndex.flow.steps.length > 0
          ? resourceIndex.flow.steps
          : Array.isArray(flow?.steps)
            ? flow!.steps
            : []

      await Promise.all(
        stepList.map(async (rawStep: unknown) => {
          if (!rawStep || typeof rawStep !== 'object') return
          const stepObj = rawStep as Record<string, unknown>
          const stepName = typeof stepObj.name === 'string' ? stepObj.name : ''
          const stepDir =
            typeof stepObj.directory === 'string'
              ? stepObj.directory.replace(/\/+$/, '')
              : stepName
          if (!stepName) return

          // ECC persists power_analysis (formerly powerAnalysis). The report
          // extractor groups power metrics under Power.
          const canonical = /^power[ _]?analysis$/i.test(stepName.trim())
            ? ui('Power')
            : canonicalizeStageName(stepName)
          const resources =
            typeof stepObj.resources === 'object' && stepObj.resources !== null
              ? (stepObj.resources as Record<
                  string,
                  Record<string, { exists: boolean; path: string }>
                >)
              : null

          // 4.1 Check analysis metrics
          const hasResourceIndex = resources !== null
          if (resources?.analysis?.metrics?.exists) {
            const m = await readWorkspaceJson(resources.analysis.metrics.path)
            if (m) {
              stepMetrics[stepName] = {
                ...(stepMetrics[stepName] as Record<string, unknown>),
                ...m,
              }
              stepMetrics[canonical] = {
                ...(stepMetrics[canonical] as Record<string, unknown>),
                ...m,
              }
            }
          } else if (!hasResourceIndex) {
            const m = await readWorkspaceJson(`${stepDir}/analysis/qor_metrics.json`)
            if (m) {
              stepMetrics[stepName] = {
                ...(stepMetrics[stepName] as Record<string, unknown>),
                ...m,
              }
              stepMetrics[canonical] = {
                ...(stepMetrics[canonical] as Record<string, unknown>),
                ...m,
              }
            }
          }

          // 4.2 Check analysis summary
          if (resources?.analysis?.summary?.exists) {
            const s = await readWorkspaceJson(resources.analysis.summary.path)
            if (s) {
              stepSummaries[stepName] = {
                ...(stepSummaries[stepName] as Record<string, unknown>),
                ...s,
              }
              stepSummaries[canonical] = {
                ...(stepSummaries[canonical] as Record<string, unknown>),
                ...s,
              }
            }
          } else if (!hasResourceIndex) {
            const s = await readWorkspaceJson(`${stepDir}/analysis/qor_summary.json`)
            if (s) {
              stepSummaries[stepName] = {
                ...(stepSummaries[stepName] as Record<string, unknown>),
                ...s,
              }
              stepSummaries[canonical] = {
                ...(stepSummaries[canonical] as Record<string, unknown>),
                ...s,
              }
            }
          }

          // 4.3 Check feature db (step.db.json)
          if (resources?.feature?.db?.exists) {
            const db = await readWorkspaceJson(resources.feature.db.path)
            if (db) {
              stepMetrics[stepName] = {
                ...(stepMetrics[stepName] as Record<string, unknown>),
                ...db,
              }
              stepMetrics[canonical] = {
                ...(stepMetrics[canonical] as Record<string, unknown>),
                ...db,
              }
            }
          } else if (!hasResourceIndex) {
            const dbCandidates = [
              `${stepDir}/feature/${stepName}.db.json`,
              `${stepDir}/feature/db.json`,
              `${stepDir}/db.json`,
              `${stepDir}/feature/${canonical}.db.json`,
            ]
            for (const cand of dbCandidates) {
              const db = await readWorkspaceJson(cand)
              if (db) {
                stepMetrics[stepName] = {
                  ...(stepMetrics[stepName] as Record<string, unknown>),
                  ...db,
                }
                stepMetrics[canonical] = {
                  ...(stepMetrics[canonical] as Record<string, unknown>),
                  ...db,
                }
                break
              }
            }
          }

          // 4.4 Check feature stat (Synthesis_stat.json)
          const statFile = resources?.feature?.stat ?? resources?.feature?.generic_stat
          if (statFile?.exists) {
            const stat = await readWorkspaceJson(statFile.path)
            if (stat) {
              stepMetrics[stepName] = {
                ...(stepMetrics[stepName] as Record<string, unknown>),
                ...stat,
              }
              stepMetrics[canonical] = {
                ...(stepMetrics[canonical] as Record<string, unknown>),
                ...stat,
              }
            }
          } else if (!hasResourceIndex && canonical === 'Synth') {
            const stat =
              (await readWorkspaceJson(`${stepDir}/feature/Synthesis_stat.json`)) ||
              (await readWorkspaceJson(`${stepDir}/report/Synthesis_stat.json`))
            if (stat) {
              stepMetrics[stepName] = {
                ...(stepMetrics[stepName] as Record<string, unknown>),
                ...stat,
              }
              stepMetrics[canonical] = {
                ...(stepMetrics[canonical] as Record<string, unknown>),
                ...stat,
              }
            }
          }

          // 4.5 Check feature step (e.g. sta.step.json, cts.step.json)
          let stepJson: Record<string, unknown> | null = null
          if (resources?.feature?.step?.exists) {
            stepJson = await readWorkspaceJson(resources.feature.step.path)
          } else if (!hasResourceIndex) {
            stepJson =
              (await readWorkspaceJson(`${stepDir}/feature/${stepName}.step.json`)) ||
              (await readWorkspaceJson(
                `${stepDir}/feature/${canonical.toLowerCase()}.step.json`,
              )) ||
              (await readWorkspaceJson(`${stepDir}/feature/step.json`))
          }
          if (stepJson) {
            stepMetrics[stepName] = {
              ...(stepMetrics[stepName] as Record<string, unknown>),
              ...stepJson,
            }
            stepMetrics[canonical] = {
              ...(stepMetrics[canonical] as Record<string, unknown>),
              ...stepJson,
            }
          }

          // 4.6 Check DRC statis CSV
          if (resources?.analysis?.statis_csv?.exists) {
            const drcCsv = await readWorkspaceText(resources.analysis.statis_csv.path)
            if (drcCsv) {
              const parsedDrc = parseDrcStatisCsv(drcCsv)
              if (parsedDrc) {
                const drcExisting = (stepMetrics['DRC'] as Record<string, unknown>) || {}
                stepMetrics['DRC'] = {
                  ...drcExisting,
                  drc_violations: parsedDrc.totalCount,
                  drc_count: parsedDrc.totalCount,
                }
              }
            }
          } else if (!hasResourceIndex && canonical === 'DRC') {
            const drcCsv = await readWorkspaceText(`${stepDir}/analysis/drc_statis.csv`)
            if (drcCsv) {
              const parsedDrc = parseDrcStatisCsv(drcCsv)
              if (parsedDrc) {
                const drcExisting = (stepMetrics['DRC'] as Record<string, unknown>) || {}
                stepMetrics['DRC'] = {
                  ...drcExisting,
                  drc_violations: parsedDrc.totalCount,
                  drc_count: parsedDrc.totalCount,
                }
              }
            }
          }

          // 4.7 Direct reports are specific to the producing step.
          if (canonical !== 'Power' && canonical !== 'Synth' && canonical !== 'STA')
            return
          const mergeReport = (metrics: ParsedPowerMetrics | ParsedQorSummaryMetrics) => {
            for (const key of new Set([stepName, canonical])) {
              stepMetrics[key] = {
                ...(stepMetrics[key] as Record<string, unknown>),
                ...metrics,
              }
            }
          }
          const legacyPower = 'data/sta/power_reporter/power.rpt'
          const legacyQor = 'data/sta/timing_reporter/qor_summary.rpt'
          if (canonical === 'Power') {
            for (const path of [
              'report/power_analysis.rpt',
              'report/powerAnalysis.rpt',
              'data/pw/power_reporter/power.rpt',
              legacyPower,
            ]) {
              const power = await readWorkspaceText(`${stepDir}/${path}`)
              if (power) {
                const parsed = parsePowerRpt(power)
                if (parsed.totalPowerMw !== null) {
                  mergeReport(parsed)
                  return
                }
              }
            }
            const summary = stepJson?.power_summary
            if (summary && typeof summary === 'object') {
              const parsed = powerSummaryMw(summary as Record<string, unknown>)
              if (parsed) {
                mergeReport(parsed)
                return
              }
            }
            // The report has one power summary. Keep all components from the
            // configured corner or, if unspecified, the highest total.
            const candidates = COMMON_CORNER_CANDIDATES.filter(
              (corner) => !parameters?.POWER_CORNER || parameters.POWER_CORNER === corner,
            )
            const readings = await Promise.all(
              candidates.map(async (corner) => {
                const summary = await readWorkspaceJson(
                  `${stepDir}/feature/${corner}/power_summary.json`,
                )
                const power =
                  powerSummaryMw(summary) ??
                  parsePowerRpt(
                    await readWorkspaceText(`${stepDir}/report/${corner}/power.rpt`),
                  )
                return { ...power, power_corner: corner }
              }),
            )
            const worst = readings
              .filter((r) => r.totalPowerMw !== null)
              .sort((a, b) => Number(b.totalPowerMw) - Number(a.totalPowerMw))[0]
            if (worst) mergeReport(worst)
            return
          }

          const mergeTimingReports = async (
            power: ParsedPowerMetrics | null = null,
            qor: ParsedQorSummaryMetrics | null = null,
          ) => {
            if (!power) {
              const text = await readWorkspaceText(`${stepDir}/${legacyPower}`)
              if (text) power = parsePowerRpt(text)
            }
            if (!qor) {
              const text = await readWorkspaceText(`${stepDir}/${legacyQor}`)
              if (text) qor = parseQorSummaryRpt(text)
            }
            if (power) mergeReport(power)
            if (qor) mergeReport(qor)
          }

          // 4.8 Reuse post_synthesis as both the direct Synth report and a corner.
          const candidates =
            canonical === 'Synth'
              ? ['post_synthesis', ...COMMON_CORNER_CANDIDATES]
              : COMMON_CORNER_CANDIDATES
          const results = await Promise.all(
            candidates.map(async (corner) => {
              const qorJson = await readWorkspaceJson(
                `${stepDir}/feature/${corner}/qor_summary.json`,
              )
              const powerRptText =
                corner === 'post_synthesis'
                  ? await readWorkspaceText(`${stepDir}/report/${corner}/power.rpt`)
                  : null
              const qorRptText = await readWorkspaceText(
                `${stepDir}/report/${corner}/qor_summary.rpt`,
              )

              const power = powerRptText ? parsePowerRpt(powerRptText) : null
              const qor = qorRptText ? parseQorSummaryRpt(qorRptText) : null
              const validQor =
                qor && Object.values(qor).some((value) => value !== null) ? qor : null
              if (corner === 'post_synthesis') {
                await mergeTimingReports(power, validQor)
              }
              return hasCornerQor(qorJson) || validQor
                ? ([corner, { ...qorJson, ...validQor }] as const)
                : null
            }),
          )

          const corners = results.filter((entry) => entry !== null)
          if (canonical === 'STA' && !corners.length) {
            await mergeTimingReports()
          }
          if (corners.length) {
            const existing = stepMetrics[canonical] as Record<string, unknown> | undefined
            stepMetrics[canonical] = {
              ...existing,
              corners: {
                ...(existing?.corners as Record<string, unknown>),
                ...Object.fromEntries(corners),
              },
            }
          }
        }),
      )

      // 5. Fallback standard predefined analysis specs. Step directories come
      // from the workspace's own flow records (falling back to the canonical
      // spelling); they are never hardcoded stems.
      const flowSteps = Array.isArray(flow?.steps)
        ? (flow!.steps as readonly EccFlowStepDirectoryRecord[])
        : undefined
      await Promise.all(
        projectManagementWorkspaceStepAnalysisSpecs.map(async (spec) => {
          const paths = eccStepAnalysisPaths(spec.eccStepIds[0], flowSteps)
          if (!stepMetrics[spec.step]) {
            const m = await readWorkspaceJson(paths.metricsPath)
            if (m) stepMetrics[spec.step] = m
          }
          if (!stepSummaries[spec.step]) {
            const s = await readWorkspaceJson(paths.summaryPath)
            if (s) stepSummaries[spec.step] = s
          }
          if (!stepHotspots[spec.step]) {
            const h = await readWorkspaceJson(paths.hotspotsPath)
            if (h) stepHotspots[spec.step] = h
          }
        }),
      )

      // 6. STA timing issues
      const staTimingReference = runtimeSnapshot?.engineeringSnapshot?.artifacts.find(
        (artifact) => artifact.kind === 'sta_timing_issues',
      )?.reference
      const staTimingIssues = await readWorkspaceJson(
        staTimingReference ?? eccStaTimingIssuesPath(flowSteps),
      )

      if (unmounted || generation !== loadGeneration) return

      const extracted = extractDesignReportData({
        workspacePath,
        workspaceName: currentProject.value?.name,
        designName: resourceIndex?.design || currentProject.value?.topModule,
        topModule,
        pdk: resourceIndex?.pdk || currentProject.value?.pdk,
        frequencyTarget: currentProject.value?.frequencyTarget,
        parameters,
        flow,
        projectMetadata,
        stepMetrics,
        stepSummaries,
        stepHotspots,
        staTimingIssues,
        versionInfo,
      })

      reportData.value = extracted
      loading.value = false
    } catch (err) {
      if (unmounted || generation !== loadGeneration) return
      error.value = errorDetail(err) || 'Failed to extract design metrics.'
      loading.value = false
    }
  }

  function openDesignReportExport(initialFormat?: DesignReportFormat): void {
    if (!currentProject.value?.path) {
      showToast({
        severity: 'warn',
        summary: ui('No Workspace Open'),
        detail: ui('Open or run a workspace before exporting signoff reports.'),
      })
      return
    }

    if (initialFormat) {
      selectedFormat.value = initialFormat
    }
    dialogVisible.value = true
    void loadWorkspaceReportData()
  }

  function closeDesignReportExport(): void {
    loadGeneration++
    dialogVisible.value = false
    loading.value = false
    error.value = ''
  }

  async function copyToClipboard(): Promise<boolean> {
    const text = generatedContent.value
    if (!text) return false

    try {
      await navigator.clipboard.writeText(text)
      showToast({
        severity: 'success',
        summary: ui('Copied to Clipboard'),
        detail: ui(
          'Exported {0} report copied to clipboard.',
          selectedFormat.value.toUpperCase(),
        ),
        life: 3000,
      })
      return true
    } catch (err) {
      showToast({
        severity: 'error',
        summary: ui('Clipboard Error'),
        detail: errorDetail(err) || 'Failed to copy to clipboard.',
      })
      return false
    }
  }

  async function saveCurrentReport(): Promise<boolean> {
    const text = generatedContent.value
    if (!text || !currentProject.value?.path) return false

    const design = reportData.value?.design.designName || 'design'
    const ext = formatFileExtension(selectedFormat.value)
    const defaultFilename = `${design}_design_summary.${ext}`
    const defaultPath = joinLocalPath(currentProject.value.path, defaultFilename)

    try {
      const api = getDesktopApi()
      const destination = await api.dialog.saveFile({
        title: ui('Save {0} Design Summary', selectedFormat.value.toUpperCase()),
        defaultPath,
        content: text,
        filters: [
          {
            name: `${selectedFormat.value.toUpperCase()} Files`,
            extensions: [ext],
          },
          { name: 'All Files', extensions: ['*'] },
        ],
      })

      if (!destination) return false

      showToast({
        severity: 'success',
        summary: ui('Report Saved'),
        detail: ui('Report written to {0}', destination),
        life: 4000,
      })
      return true
    } catch (err) {
      showToast({
        severity: 'error',
        summary: ui('Save Failed'),
        detail: errorDetail(err) || 'Could not save report file.',
      })
      return false
    }
  }

  async function exportAllFormats(): Promise<boolean> {
    if (!reportData.value || !currentProject.value?.path) return false

    const formats: DesignReportFormat[] = ['latex', 'markdown', 'typst', 'csv', 'text']
    const design = reportData.value.design.designName || 'design'
    const targetDir = currentProject.value.path

    try {
      await Promise.all(
        formats.map(async (fmt) => {
          const ext = formatFileExtension(fmt)
          const content = generateDesignReport(reportData.value!, fmt, exportOptions)
          const targetPath = joinLocalPath(targetDir, `${design}_design_summary.${ext}`)
          await writeProjectTextFile(targetPath, content)
        }),
      )

      showToast({
        severity: 'success',
        summary: ui('All Formats Exported'),
        detail: ui(
          'Successfully generated .tex, .md, .typ, .csv, and .txt files in {0}',
          targetDir,
        ),
        life: 5000,
      })
      return true
    } catch (err) {
      showToast({
        severity: 'error',
        summary: ui('Batch Export Failed'),
        detail: errorDetail(err) || 'Failed to export all format artifacts.',
      })
      return false
    }
  }

  return {
    dialogVisible,
    loading,
    error,
    selectedFormat,
    reportData,
    generatedContent,
    exportOptions,
    openDesignReportExport,
    closeDesignReportExport,
    copyToClipboard,
    saveCurrentReport,
    exportAllFormats,
    loadWorkspaceReportData,
    refreshReportData: loadWorkspaceReportData,
  }
}
