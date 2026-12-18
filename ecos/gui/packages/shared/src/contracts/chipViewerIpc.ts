export type ChipViewerTheme = 'dark' | 'light'
export type ChipViewerEditDomain = 'none' | 'macro' | 'pdn' | 'routing'
export type ChipViewerIpcMode = 'view' | 'edit'
export type ChipViewerFocusTargetKind =
  | 'bbox'
  | 'timing_path'
  | 'clock_tree'
  | 'drc'
  | 'antenna'
  | 'lvs'
  | 'net'
  | 'instance'
export type ChipViewerBoundingBox = [number, number, number, number]

export interface ChipViewerWorkspaceRequest {
  workspacePath: string
  step?: string
}

export interface ChipViewerFocusTargetRequest extends ChipViewerWorkspaceRequest {
  step: string
  kind: ChipViewerFocusTargetKind
  id?: string | null
  name?: string | null
  bbox?: ChipViewerBoundingBox | null
  layer?: string | null
  overlayName?: string
  overlay?: string
  highlightNet?: string | null
  raiseWindow?: boolean
}

export type ChipViewerReloadSnapshotRequest = ChipViewerWorkspaceRequest

export interface ChipViewerNotifyUpdatingRequest extends ChipViewerWorkspaceRequest {
  message?: string
}

export interface ChipViewerThemeRequest {
  theme: ChipViewerTheme
}

export interface ChipViewerWireState {
  edit_domain?: ChipViewerEditDomain
  editDomain?: ChipViewerEditDomain
  step?: string | null
  manifest_path?: string | null
  mode: ChipViewerIpcMode
  theme: ChipViewerTheme
  dirty: boolean
  busy: boolean
  snapshot_updating: boolean
  snapshot_epoch: number
  /** ECCDB edit revision within this snapshot. Absent on older viewers. */
  revision?: number
}

export interface ChipViewerWireSelection {
  owner_type?: string | null
  master_name?: string | null
  cell_kind?: string | null
  shape_id: number | null
  layer_id: number | null
  layer_name: string | null
  instance_name: string | null
  net_name: string | null
  pin_name: string | null
  bbox: ChipViewerBoundingBox | null
}

export interface ChipViewerStateEvent {
  editDomain?: ChipViewerEditDomain
  workspacePath: string
  step: string
  open: boolean
  mode: ChipViewerIpcMode
  theme: ChipViewerTheme
  dirty: boolean
  busy: boolean
  saving: boolean
  editOpen: boolean
  snapshotUpdating: boolean
  snapshotEpoch: number
}

export interface ChipViewerSelectionEvent {
  ownerType?: string | null
  masterName?: string | null
  cellKind?: string | null
  workspacePath: string
  step: string
  mode: ChipViewerIpcMode
  shapeId: number | null
  layerId: number | null
  layerName: string | null
  instanceName: string | null
  netName: string | null
  pinName: string | null
  bbox: ChipViewerBoundingBox | null
}

export interface ChipViewerResumeFlowEvent {
  workspacePath: string
  step: string
}

export interface ChipViewerHello {
  type: 'hello'
  protocol_version: 1
  token: string
  pid: number
  mode: ChipViewerIpcMode
  theme: ChipViewerTheme
  capabilities: string[]
}

export type ChipViewerEditEvent =
  | { type: 'edit_command'; command: Record<string, unknown> }
  | { type: 'edit_control'; request: Record<string, unknown> }

export type ChipViewerWireEvent =
  | ChipViewerEditEvent
  | ChipViewerHello
  | ({ type: 'state_changed' } & ChipViewerWireState)
  | ({ type: 'selection_changed' } & ChipViewerWireSelection)
  | { type: 'command_ack'; request_id: string; ok: boolean; error: string | null }
  | { type: 'resume_flow'; step?: string | null }
  | { type: 'closing' }

export interface ChipViewerSnapshotPaths {
  geometry_companion?: string | null
  manifest?: string | null
  drc_data?: string | null
  drc_statis?: string | null
  antenna_data?: string | null
  antenna_statis?: string | null
  lvs_data?: string | null
  sta_feature_dir?: string | null
  map_root?: string | null
}

export type ChipViewerCommand =
  | {
      type: 'focus_target'
      kind: ChipViewerFocusTargetKind
      id?: string | null
      name?: string | null
      bbox?: ChipViewerBoundingBox | null
      layer?: string | null
      highlight_net?: string | null
      raise_window?: boolean | null
    }
  | {
      type: 'switch_step'
      edit_domain?: ChipViewerEditDomain
      step: string
      manifest_path: string
      sidecars?: ChipViewerSnapshotPaths
    }
  | { type: 'set_overlay'; kind: string; name?: string; enabled: boolean }
  | { type: 'set_theme'; theme: ChipViewerTheme }
  | { type: 'notify_snapshot_updating'; step?: string | null; message?: string | null }
  | { type: 'clear_snapshot_updating' }
  | ({ type: 'reload_snapshot' } & ChipViewerSnapshotPaths)
  // Main-to-native only. Bind mutations to both the open snapshot and its
  // current ECCDB revision. The renderer cannot send these commands.
  | {
      type: 'move_shape'
      expected_epoch: number
      expected_version: number
      shape_id: number
      instance_name: string
      /** [lx, ly, hx, hy] in DBU, preserving the selected macro's size. */
      requested_bbox: ChipViewerBoundingBox
    }
  | { type: 'discard_edits'; expected_epoch: number; expected_version: number }
  | { type: 'enable_edit_ipc' }
  | { type: 'edit_result' | 'edit_control_result'; result: Record<string, unknown> }
  | { type: 'raise_window' }

export type ChipViewerWireCommand = ChipViewerCommand & { request_id?: string | null }
