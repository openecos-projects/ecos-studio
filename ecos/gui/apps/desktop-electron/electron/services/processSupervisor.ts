export type SidecarName =
  | 'ecc-backend'
  | 'ecc-frontend'
  | 'chip-viewer'
  | 'ecos-agent'
  | 'shell-pty'

export type SidecarLifecycleState =
  | 'idle'
  | 'starting'
  | 'ready'
  | 'degraded'
  | 'restarting'
  | 'stopping'
  | 'stopped'

export interface SidecarHealthSnapshot {
  readonly name: SidecarName
  readonly state: SidecarLifecycleState
  readonly restartCount: number
  readonly maxRestarts: number
  readonly lastExitCode: number | null
  readonly lastSignal: string | null
  readonly lastError: string | null
  readonly recentLogs: readonly string[]
}

export interface ProcessSupervisorOptions {
  readonly name: SidecarName
  readonly maxRestarts?: number
  readonly baseBackoffMs?: number
  readonly maxBackoffMs?: number
  readonly maxLogLines?: number
  readonly onStateChange?: (snapshot: SidecarHealthSnapshot) => void
}

/**
 * Unified sidecar supervision state machine shared across Studio's 5 sidecars:
 * ecc-backend, ecc-frontend, chip-viewer, ecos-agent, and shell-pty.
 */
export class ProcessSupervisor {
  readonly name: SidecarName
  private state: SidecarLifecycleState = 'idle'
  private restartCount = 0
  private readonly maxRestarts: number
  private readonly baseBackoffMs: number
  private readonly maxBackoffMs: number
  private readonly maxLogLines: number
  private lastExitCode: number | null = null
  private lastSignal: string | null = null
  private lastError: string | null = null
  private readonly logRing: string[] = []
  private readonly onStateChange?: (snapshot: SidecarHealthSnapshot) => void

  constructor(options: ProcessSupervisorOptions) {
    this.name = options.name
    this.maxRestarts = options.maxRestarts ?? 5
    this.baseBackoffMs = options.baseBackoffMs ?? 500
    this.maxBackoffMs = options.maxBackoffMs ?? 15_000
    this.maxLogLines = options.maxLogLines ?? 200
    this.onStateChange = options.onStateChange
  }

  snapshot(): SidecarHealthSnapshot {
    return {
      name: this.name,
      state: this.state,
      restartCount: this.restartCount,
      maxRestarts: this.maxRestarts,
      lastExitCode: this.lastExitCode,
      lastSignal: this.lastSignal,
      lastError: this.lastError,
      recentLogs: [...this.logRing],
    }
  }

  recordLog(line: string): void {
    const clean = line.slice(0, 1024)
    if (this.logRing.length >= this.maxLogLines) this.logRing.shift()
    this.logRing.push(clean)
  }

  markStarting(): void {
    this.transition('starting')
  }

  markReady(): void {
    this.restartCount = 0
    this.lastError = null
    this.transition('ready')
  }

  markStopping(): void {
    this.transition('stopping')
  }

  markStopped(): void {
    this.transition('stopped')
  }

  /**
   * Handles an unexpected sidecar exit and returns the bounded backoff delay
   * (or null when restart budget is exhausted -> state transitions to 'degraded').
   */
  handleUnexpectedExit(
    exitCode: number | null,
    signal: string | null,
    errorMessage?: string,
  ): { shouldRestart: boolean; backoffMs: number | null } {
    this.lastExitCode = exitCode
    this.lastSignal = signal
    this.lastError =
      errorMessage ??
      `Sidecar ${this.name} exited unexpectedly (code=${exitCode}, signal=${signal})`
    if (this.state === 'stopping' || this.state === 'stopped') {
      this.transition('stopped')
      return { shouldRestart: false, backoffMs: null }
    }
    if (this.restartCount >= this.maxRestarts) {
      this.transition('degraded')
      return { shouldRestart: false, backoffMs: null }
    }
    this.restartCount += 1
    const backoffMs = Math.min(
      this.baseBackoffMs * 2 ** (this.restartCount - 1),
      this.maxBackoffMs,
    )
    this.transition('restarting')
    return { shouldRestart: true, backoffMs }
  }

  private transition(next: SidecarLifecycleState): void {
    if (this.state === next) return
    this.state = next
    this.onStateChange?.(this.snapshot())
  }
}

export interface ChipViewerConditions {
  readonly processAlive: boolean
  readonly ipcBound: boolean
  readonly handshakeOk: boolean
  readonly snapshotValid: boolean
  readonly viewportReady: boolean
}

export type ChipViewerHealthState =
  | 'disconnected'
  | 'starting'
  | 'handshake_pending'
  | 'snapshot_stale'
  | 'ready'
  | 'crashed'

/**
 * 5-condition health/readiness state machine for the native Chip Viewer sidecar.
 */
export class ChipViewerHealthStateMachine {
  private conditions: ChipViewerConditions = {
    processAlive: false,
    ipcBound: false,
    handshakeOk: false,
    snapshotValid: false,
    viewportReady: false,
  }
  private crashed = false

  update(patch: Partial<ChipViewerConditions>): ChipViewerHealthState {
    if (patch.processAlive === false && this.conditions.processAlive) {
      this.crashed = true
    }
    if (patch.processAlive === true) {
      this.crashed = false
    }
    this.conditions = { ...this.conditions, ...patch }
    return this.state()
  }

  reset(): void {
    this.crashed = false
    this.conditions = {
      processAlive: false,
      ipcBound: false,
      handshakeOk: false,
      snapshotValid: false,
      viewportReady: false,
    }
  }

  snapshot(): { state: ChipViewerHealthState; conditions: ChipViewerConditions } {
    return { state: this.state(), conditions: { ...this.conditions } }
  }

  state(): ChipViewerHealthState {
    if (this.crashed && !this.conditions.processAlive) return 'crashed'
    if (!this.conditions.processAlive) return 'disconnected'
    if (!this.conditions.ipcBound) return 'starting'
    if (!this.conditions.handshakeOk) return 'handshake_pending'
    if (!this.conditions.snapshotValid) return 'snapshot_stale'
    if (!this.conditions.viewportReady) return 'starting'
    return 'ready'
  }
}
