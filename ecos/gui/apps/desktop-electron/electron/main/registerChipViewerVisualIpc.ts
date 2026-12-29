import {
  desktopApiIpcChannels,
  type ChipViewerOpenRequest,
  type ChipViewerTargetRef,
  type DesktopApi,
} from '@ecos-studio/shared'
import {
  visualFocusTargetKinds,
  isCaptureDimension,
  overlayKinds,
} from '../services/chipViewerVisualIpc'

function readKind<T extends string>(value: unknown, kinds: readonly T[]): T {
  const kind = kinds.find((candidate) => candidate === value)
  if (!kind) throw new Error('Invalid Chip Viewer visual IPC kind')
  return kind
}

export function registerChipViewerVisualIpc(
  handle: (
    channel: string,
    handler: (event: unknown, request: unknown) => Promise<unknown>,
  ) => void,
  viewer: Pick<
    DesktopApi['chipViewer'],
    'setOverlay' | 'visualFocusTarget' | 'captureViewport'
  >,
  authorizedViewerRequest: (value: unknown) => Promise<ChipViewerOpenRequest>,
): void {
  async function authorizedTarget(request: unknown): Promise<ChipViewerTargetRef> {
    const { projectPath, step, mode } = await authorizedViewerRequest(request)
    if (mode === 'replay') throw new Error('Invalid Chip Viewer visual IPC mode')
    return { projectPath, step, mode }
  }

  handle(desktopApiIpcChannels.chipViewerSetOverlay, async (_event, request) => {
    const workspace = await authorizedTarget(request)
    const { layer, focusPeak, kind } = request as Record<string, unknown>
    if (
      (layer !== undefined && (typeof layer !== 'string' || !layer.trim())) ||
      (focusPeak !== undefined && typeof focusPeak !== 'boolean')
    ) {
      throw new Error('Invalid Chip Viewer overlay request')
    }
    return viewer.setOverlay({
      ...workspace,
      kind: readKind(kind, overlayKinds),
      layer,
      focusPeak,
    })
  })

  handle(desktopApiIpcChannels.chipViewerVisualFocusTarget, async (_event, request) => {
    const workspace = await authorizedTarget(request)
    const { kind, target, zoomPadding } = request as Record<string, unknown>
    if (
      typeof target !== 'string' ||
      !target.trim() ||
      (zoomPadding !== undefined &&
        (typeof zoomPadding !== 'number' || !Number.isFinite(zoomPadding)))
    ) {
      throw new Error('Invalid Chip Viewer focus request')
    }
    return viewer.visualFocusTarget({
      ...workspace,
      kind: readKind(kind, visualFocusTargetKinds),
      target,
      zoomPadding,
    })
  })

  handle(desktopApiIpcChannels.chipViewerCaptureViewport, async (_event, request) => {
    const workspace = await authorizedTarget(request)
    const { outputPath, width, height, canvasOnly } = request as Record<string, unknown>
    if (
      typeof outputPath !== 'string' ||
      !outputPath.trim() ||
      (width !== undefined && !isCaptureDimension(width)) ||
      (height !== undefined && !isCaptureDimension(height)) ||
      (canvasOnly !== undefined && typeof canvasOnly !== 'boolean')
    ) {
      throw new Error('Invalid Chip Viewer capture request')
    }
    return viewer.captureViewport({ ...workspace, outputPath, width, height, canvasOnly })
  })
}
