import { ui } from '@/i18n/messages'
import { getOptionalDesktopApi } from '@/platform/desktop'
import type { GdsViewerOpenRequest } from '@ecos-studio/shared'

export interface GdsViewToast {
  severity: 'error' | 'warn' | 'info' | 'success'
  summary: string
  detail?: string
  life?: number
}

export interface GdsViewLaunchDeps {
  showToast(toast: GdsViewToast): void
}

export function gdsViewWorkspaceIssue(input: {
  path?: string
  state?: string
  designTool?: string
}): string | null {
  if (!input.path || input.state !== 'active') {
    return 'Open a Workspace before viewing a GDS layout.'
  }
  if ((input.designTool ?? 'backend') !== 'backend') {
    return 'GDS Layout is only available for backend Workspaces.'
  }
  return null
}

export type StepGdsUnavailableReason = 'bridge_unavailable' | 'not_found' | 'error'

export interface StepGdsLookupResult {
  gdsPath: string | null
  unavailableReason: StepGdsUnavailableReason | null
  errorMessage?: string
}

export async function findStepGdsStatus(
  workspacePath: string,
  step = 'harden',
): Promise<StepGdsLookupResult> {
  if (!workspacePath) {
    return { gdsPath: null, unavailableReason: 'not_found' }
  }
  const api = getOptionalDesktopApi()
  if (!api?.gdsViewer) {
    return { gdsPath: null, unavailableReason: 'bridge_unavailable' }
  }
  try {
    const result = await api.gdsViewer.findStepGds({ workspacePath, step })
    if (result.gdsPath) {
      return { gdsPath: result.gdsPath, unavailableReason: null }
    }
    return { gdsPath: null, unavailableReason: 'not_found' }
  } catch (error) {
    return {
      gdsPath: null,
      unavailableReason: 'error',
      errorMessage: error instanceof Error ? error.message : String(error),
    }
  }
}

export async function findStepGdsPath(
  workspacePath: string,
  step = 'harden',
): Promise<string | null> {
  const result = await findStepGdsStatus(workspacePath, step)
  return result.gdsPath
}

export async function launchGdsView(
  request: GdsViewerOpenRequest,
  deps: GdsViewLaunchDeps,
): Promise<boolean> {
  const api = getOptionalDesktopApi()
  if (!api?.gdsViewer) {
    deps.showToast({
      severity: 'error',
      summary: ui('GDS View Error'),
      detail: ui('KLayout GDS launcher API is unavailable in this environment.'),
      life: 10000,
    })
    return false
  }
  try {
    await api.gdsViewer.open(request)
    return true
  } catch (error) {
    deps.showToast({
      severity: 'error',
      summary: ui('GDS View Error'),
      detail: error instanceof Error ? error.message : String(error),
      life: 15000,
    })
    return false
  }
}
