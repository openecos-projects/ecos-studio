import { ui } from '@/i18n/messages'
import { computed, onUnmounted, ref, watch, type Ref } from 'vue'
import {
  extractDesignReportData,
  generateDesignReport,
  joinLocalPath,
  validateEngineeringSnapshot,
  type DesignReportFormat,
  type EccWorkspaceInspectSignoffResult,
  type SignoffAdditionalFile,
} from '@ecos-studio/shared'
import { useI18n } from '@/i18n'
import { getDesktopApi } from '@/platform/desktop'

const REVIEW_TIMEOUT_MS = 30_000

interface SignoffProject {
  path?: string
}

interface SignoffWorkspaceSession {
  sessionId?: string
  state: string
  workspaceId: string
  workspaceRevision?: number
}

interface ToastOptions {
  severity?: 'success' | 'info' | 'warn' | 'error' | 'secondary' | 'contrast'
  summary: string
  detail?: string
  life?: number
}

interface SignoffPackageExportDependencies {
  currentProject: Readonly<Ref<SignoffProject | null | undefined>>
  showToast(options: ToastOptions): void
  workspaceSession: Readonly<Ref<SignoffWorkspaceSession>>
}

interface SignoffPackageReviewState {
  reviewedRevision?: number
  error: string
  loading: boolean
  result: EccWorkspaceInspectSignoffResult | null
  visible: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function canExportSignoffPackage(flow: unknown): boolean {
  if (!isRecord(flow) || !Array.isArray(flow.steps) || flow.steps.length === 0) {
    return false
  }

  const finalStep = flow.steps[flow.steps.length - 1]
  return (
    isRecord(finalStep) &&
    typeof finalStep.name === 'string' &&
    finalStep.name.trim().toLowerCase() === 'harden' &&
    finalStep.state === 'Success'
  )
}

function workspaceLeaf(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/g, '')
  const parts = normalized.split('/').filter(Boolean)
  return parts[parts.length - 1] || normalized
}

function firstNonEmptyString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

/**
 * Prefer the configured design name from either vocabulary: legacy JSON
 * uses `Design`, TOML-flattened parameters use `design`.
 */
function signoffPackageDesignName(parameters: unknown, workspacePath: string): string {
  if (!isRecord(parameters)) return workspaceLeaf(workspacePath)
  return (
    firstNonEmptyString(parameters.Design, parameters.design) ||
    workspaceLeaf(workspacePath)
  )
}

function projectPathForWorkspace(workspacePath: string): string {
  const normalized = workspacePath.replace(/[\\/]+$/g, '')
  const separatorIndex = Math.max(
    normalized.lastIndexOf('/'),
    normalized.lastIndexOf('\\'),
  )

  if (separatorIndex <= 0) return normalized
  return normalized.slice(0, separatorIndex)
}

function signoffPackageDefaultPath(workspacePath: string, design: string): string {
  return joinLocalPath(
    joinLocalPath(projectPathForWorkspace(workspacePath), 'signoff'),
    `${design}_signoff_package.tar.gz`,
  )
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function useSignoffPackageExport({
  currentProject,
  showToast,
  workspaceSession,
}: SignoffPackageExportDependencies) {
  const { t } = useI18n()
  const signoffPackageReview = ref<SignoffPackageReviewState>({
    error: '',
    loading: false,
    result: null,
    visible: false,
  })
  const canConfirmSignoffPackageExport = computed(() => {
    const review = signoffPackageReview.value
    return (
      review.visible &&
      !review.loading &&
      !review.error &&
      (review.result?.status === 'ready' || review.result?.status === 'attention')
    )
  })
  // The active session can lag the committed snapshot after an external run.
  // Track the session that requested review separately from the revision reviewed.
  type ReviewTarget = NonNullable<ReturnType<typeof activeWorkspaceSnapshot>>
  let reviewTarget: ReviewTarget | null = null

  function activeWorkspaceSnapshot() {
    const workspacePath = currentProject.value?.path
    const session = workspaceSession.value
    if (!workspacePath || session.state !== 'active' || !session.workspaceId) return null
    return {
      sessionId: session.sessionId,
      workspaceHandle: session.workspaceId,
      workspacePath,
      workspaceRevision: session.workspaceRevision,
    }
  }

  function isActiveWorkspace(target: ReviewTarget): boolean {
    const current = activeWorkspaceSnapshot()
    return (
      current !== null &&
      current.sessionId === target.sessionId &&
      current.workspacePath === target.workspacePath &&
      current.workspaceHandle === target.workspaceHandle &&
      current.workspaceRevision === target.workspaceRevision
    )
  }

  function closeSignoffPackageReview(): void {
    reviewTarget = null
    signoffPackageReview.value = {
      error: '',
      loading: false,
      result: null,
      visible: false,
    }
  }

  watch(activeWorkspaceSnapshot, () => {
    if (reviewTarget && !isActiveWorkspace(reviewTarget)) closeSignoffPackageReview()
  })
  onUnmounted(closeSignoffPackageReview)

  async function refreshSignoffPackageReview(): Promise<void> {
    const workspace = activeWorkspaceSnapshot()
    if (!workspace) {
      closeSignoffPackageReview()
      return
    }

    reviewTarget = workspace
    signoffPackageReview.value = {
      error: '',
      loading: true,
      result: null,
      visible: true,
    }

    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const runtime = getDesktopApi().ecc.runtime
      if (!runtime) throw new Error('ECC Engineering Snapshot API is unavailable.')
      // Read the latest commit. Only export is pinned to an exact revision.
      const result = await Promise.race([
        runtime.engineeringSnapshot({ workspaceHandle: workspace.workspaceHandle }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(t('signoffReviewTimeout'))),
            REVIEW_TIMEOUT_MS,
          )
        }),
      ])
      if (reviewTarget !== workspace) return
      const validated = validateEngineeringSnapshot(result, result.workspaceId)
      if (!validated.ok) throw new Error(validated.issue.code)
      if (validated.sections.signoff.status !== 'ready') {
        throw new Error(
          validated.sections.signoff.issues[0]?.code ?? 'ENGINEERING_SIGNOFF_INVALID',
        )
      }
      if (
        workspace.workspaceRevision !== undefined &&
        result.workspaceRevision < workspace.workspaceRevision
      ) {
        throw new Error(t('signoffReviewOlderSnapshot'))
      }
      signoffPackageReview.value = {
        error: '',
        loading: false,
        result: validated.sections.signoff.data,
        reviewedRevision: result.workspaceRevision,
        visible: true,
      }
    } catch (error) {
      if (reviewTarget !== workspace) return
      signoffPackageReview.value = {
        error: errorDetail(error) || 'Signoff inspection failed.',
        loading: false,
        result: null,
        visible: true,
      }
    } finally {
      clearTimeout(timer)
      if (reviewTarget === workspace && !isActiveWorkspace(workspace)) {
        closeSignoffPackageReview()
      }
    }
  }

  async function exportSignoffPackage(): Promise<void> {
    const workspace = activeWorkspaceSnapshot()
    if (!workspace) {
      showToast({
        severity: 'warn',
        summary: ui('Signoff Package Not Available'),
        detail: ui('Open an eligible workspace before exporting a signoff package.'),
      })
      return
    }

    await refreshSignoffPackageReview()
  }

  function exportErrorDetail(error: unknown): string {
    const detail = errorDetail(error)
    // Electron may forward just ECC's formatted message without the error code.
    const code =
      /^\s*(?:kind=error\s+error=)?(revision_conflict|workspace_busy)(?:\s|:|$)/m.exec(
        detail,
      )?.[1] ?? (isRecord(error) ? error.code : undefined)
    if (code === 'revision_conflict') return t('signoffReviewWorkspaceChanged')
    if (code === 'workspace_busy' || code === 'WORKSPACE_BUSY')
      return t('signoffReviewWorkspaceBusy')
    return detail || 'Export failed.'
  }

  async function confirmSignoffPackageExport(): Promise<void> {
    if (!canConfirmSignoffPackageExport.value) return

    const workspace = reviewTarget
    const { reviewedRevision } = signoffPackageReview.value
    if (!workspace || reviewedRevision === undefined || !isActiveWorkspace(workspace)) {
      closeSignoffPackageReview()
      return
    }

    closeSignoffPackageReview()
    try {
      const api = getDesktopApi()
      const runtime = api.ecc.runtime
      if (!runtime) throw new Error('ECC runtime snapshot API is unavailable.')
      const runtimeSnapshot = await runtime.snapshot({
        workspaceHandle: workspace.workspaceHandle,
      })
      const parameters = runtimeSnapshot.parameters
      if (!isActiveWorkspace(workspace)) return

      const currentRevision = runtimeSnapshot.engineeringSnapshot?.workspaceRevision
      if (currentRevision !== undefined && currentRevision !== reviewedRevision) {
        throw new Error(t('signoffReviewWorkspaceChanged'))
      }

      const design = signoffPackageDesignName(parameters, workspace.workspacePath)
      const outputPath = await api.dialog.saveFile({
        title: ui('Export Signoff Package'),
        defaultPath: signoffPackageDefaultPath(workspace.workspacePath, design),
        ensureDirectory: true,
        filters: [{ name: 'Signoff Package', extensions: ['tar.gz'] }],
      })
      if (!outputPath || !isActiveWorkspace(workspace)) return

      const flow = runtimeSnapshot.flow
      const versions = await api.app
        .getVersions()
        .catch(() => ({ gui: '', ecc: '', eccTools: '' }))
      if (!isActiveWorkspace(workspace)) return
      const reportData = extractDesignReportData({
        workspacePath: workspace.workspacePath,
        parameters: isRecord(parameters) ? parameters : undefined,
        flow,
        versionInfo: isRecord(versions)
          ? {
              gui: typeof versions.gui === 'string' ? versions.gui : undefined,
              ecc: typeof versions.ecc === 'string' ? versions.ecc : undefined,
              eccTools:
                typeof versions.eccTools === 'string' ? versions.eccTools : undefined,
            }
          : undefined,
      })

      const reportFormats: DesignReportFormat[] = [
        'latex',
        'markdown',
        'typst',
        'csv',
        'text',
      ]
      const formatExtMap: Record<DesignReportFormat, string> = {
        latex: 'tex',
        markdown: 'md',
        typst: 'typ',
        csv: 'csv',
        text: 'txt',
      }
      const additionalFiles: SignoffAdditionalFile[] = reportFormats.map((fmt) => {
        const ext = formatExtMap[fmt]
        const content = generateDesignReport(reportData, fmt, {
          includeMultiCorner: true,
          includeStageBreakdown: true,
          includeVerificationBreakdown: true,
          latexStandalone: true,
          typstStandalone: true,
        })
        return {
          archivePath: `design_summaries/${design}_design_summary.${ext}`,
          content,
        }
      })

      const result = await api.productCommands.execute({
        command: 'workspace.exportSignoff',
        payload: {
          additionalFiles,
          expectedWorkspaceRevision: reviewedRevision,
          outputPath,
          workspaceHandle: workspace.workspaceHandle,
        },
      })
      if (!isActiveWorkspace(workspace)) return

      showToast({
        severity: 'success',
        summary: ui('Signoff Package Exported'),
        detail: ui(
          'Saved package and design summaries to {0}',
          'outputPath' in result ? result.outputPath : outputPath,
        ),
      })
    } catch (error) {
      if (!isActiveWorkspace(workspace)) return
      showToast({
        severity: 'error',
        summary: ui('Failed to Export Signoff Package'),
        detail: exportErrorDetail(error),
      })
    }
  }

  return {
    canConfirmSignoffPackageExport,
    closeSignoffPackageReview,
    confirmSignoffPackageExport,
    exportSignoffPackage,
    refreshSignoffPackageReview,
    signoffPackageReview,
  }
}
