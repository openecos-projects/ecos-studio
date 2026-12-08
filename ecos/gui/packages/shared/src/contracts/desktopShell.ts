export interface DesktopShellSessionOptions {
  cols: number
  cwd?: string
  /** Hold Chip Viewer run protection until this ECC PTY exits. */
  workspaceRun?: boolean
  rows: number
}

export interface DesktopShellSession {
  pid: number
  sessionId: string
  shell: string
}

export interface DesktopShellDataEvent {
  data: string
  sessionId: string
}

export interface DesktopShellExitEvent {
  exitCode: number
  sessionId: string
  signal?: number
}
