export type ChipViewerOverlayKind =
  | 'congestion'
  | 'rudy'
  | 'density'
  | 'power'
  | 'ir_drop'
  | 'none'

export type ChipViewerVisualFocusTargetKind =
  | 'net'
  | 'instance'
  | 'pin'
  | 'shape'
  | 'bbox'
  | 'drc'
  | 'antenna'
  | 'timing'
  | 'lvs'
  | 'clock_tree'

export type ChipViewerTargetRef = {
  projectPath: string
  step: string
  mode?: 'view' | 'edit'
}

export type ChipViewerSetOverlayRequest = ChipViewerTargetRef & {
  kind: ChipViewerOverlayKind
  layer?: string
  focusPeak?: boolean
}

export interface ChipViewerSetOverlayResult {
  active: boolean
  kind: ChipViewerOverlayKind
  label?: string
  peakCell?: [number, number]
  peakValue?: number
  peakBbox?: [number, number, number, number]
}

export type ChipViewerVisualFocusTargetRequest = ChipViewerTargetRef & {
  kind: ChipViewerVisualFocusTargetKind
  target: string
  zoomPadding?: number
}

export interface ChipViewerVisualFocusTargetResult {
  focused: boolean
  kind: ChipViewerVisualFocusTargetKind
  target?: string
  reason?: string
  message?: string
  groupCount?: number
  bbox?: [number, number, number, number]
}

export type ChipViewerCaptureViewportRequest = ChipViewerTargetRef & {
  outputPath: string
  width?: number
  height?: number
  canvasOnly?: boolean
}

export interface ChipViewerCaptureViewportResult {
  path: string
  width: number
  height: number
}
