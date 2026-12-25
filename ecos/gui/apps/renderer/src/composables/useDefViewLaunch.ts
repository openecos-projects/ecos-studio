import { ui } from '@/i18n/messages'
import { currentStudioTheme } from '@/stores/themeStore'
import { getDesktopApi } from '@/platform/desktop'
import { beginChipViewerOpening } from './chipViewerOpeningStatus'

export interface DefViewLaunchDeps {
  workspacePath: string
  workspaceHandle: string
  showToast(toast: {
    severity: 'error' | 'warn' | 'info'
    summary: string
    detail?: string
    life?: number
  }): void
}

export function defViewWorkspaceIssue(input: {
  path?: string
  state?: string
  designTool?: string
}): string | null {
  if (!input.path || input.state !== 'active') {
    return 'Open a Workspace before viewing a DEF layout.'
  }
  if ((input.designTool ?? 'backend') !== 'backend') {
    return 'DEF Layout is only available for backend Workspaces.'
  }
  return null
}

/**
 * Generate a layout snapshot from a DEF in the active Workspace, then open it
 * in the native Chip Viewer. The Workspace's existing PDK and parameters are
 * reused by the ECC runtime.
 */
export async function launchDefView(
  defPath: string,
  deps: DefViewLaunchDeps,
): Promise<void> {
  const api = getDesktopApi()
  const openingStatus = beginChipViewerOpening(
    'Preparing DEF layout',
    'Selected DEF file',
  )
  let started = false
  try {
    await api.productCommands.execute({
      command: 'workspace.defView',
      payload: {
        defPath,
        workspaceHandle: deps.workspaceHandle,
      },
    })
    openingStatus.update('Opening Chip Viewer', 'DEF View')
    const theme = currentStudioTheme()
    await api.chipViewer.open({
      projectPath: deps.workspacePath,
      step: 'defview',
      mode: 'view',
      ...(theme ? { theme } : {}),
    })
    openingStatus.complete()
    started = true
  } catch (error) {
    openingStatus.finish()
    deps.showToast({
      severity: 'error',
      summary: ui('DEF View Error'),
      detail: error instanceof Error ? error.message : String(error),
      life: 15000,
    })
  } finally {
    if (!started) openingStatus.finish()
  }
}
