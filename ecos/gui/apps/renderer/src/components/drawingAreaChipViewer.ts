import {
  eccCliFlowStepId,
  type ChipViewerOpenRequest,
  type ChipViewerTheme,
} from '@ecos-studio/shared'
import { currentStudioTheme } from '@/stores/themeStore'
import { getStepMetadata } from '@/api/type'

export const CHIP_VIEWER_LOADING_MESSAGE = 'Opening saved Chip Viewer layout...'

export interface ChipViewerAvailability {
  isDesktopRuntime: boolean
  projectPath: string | null | undefined
  step: string | null | undefined
}

export interface ChipViewerLaunchState extends ChipViewerAvailability {
  chipViewerBusy: boolean
}

function hasText(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.length > 0
}

export function shouldShowChipViewer(state: ChipViewerAvailability): boolean {
  return state.isDesktopRuntime && hasText(state.projectPath) && hasText(state.step)
}

export function canOpenChipViewer(state: ChipViewerLaunchState): boolean {
  return shouldShowChipViewer(state) && !state.chipViewerBusy
}

export function buildChipViewerOpenRequest(
  projectPath: string,
  step: string,
  theme: ChipViewerTheme | undefined = currentStudioTheme(),
): ChipViewerOpenRequest {
  const trimmed = step.trim()
  const persistedEccSelector =
    /^[a-z][a-z0-9_]*$/.test(trimmed) && eccCliFlowStepId(trimmed) === trimmed
  return {
    mode: 'view',
    ...(theme ? { theme } : {}),
    projectPath,
    step: persistedEccSelector ? trimmed : (getStepMetadata(step)?.path ?? step),
  }
}
