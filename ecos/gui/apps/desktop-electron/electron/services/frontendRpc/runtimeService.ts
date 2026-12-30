import type {
  EccFlowRunRequest,
  EccFlowRunResult,
  EccFlowRunStepResult,
  EccRuntimeEvent,
  EccWorkspaceCloseResult,
  EccWorkspaceCreateResult,
  EccWorkspaceHandleRequest,
  EccWorkspaceInfoRequest,
  EccWorkspaceInfoResult,
  EccWorkspaceOpenRequest,
  EccWorkspaceOpenResult,
  EccWorkspaceRefreshConfigRequest,
  EccWorkspaceRefreshConfigResult,
  EccWorkspaceResetFlowResult,
} from '@ecos-studio/shared'

import { electronLogger } from '../logger'
import { normalizeWorkspacePath } from '../workspacePath'
import { WorkspaceSessionNotFoundError } from './workspaceSessions'
import {
  EccWorkspaceRuntime,
  type EccRpcRuntimeClient,
  type EccRpcRuntimeSidecar,
} from './workspaceRuntime'

export type { EccRpcRuntimeClient, EccRpcRuntimeSidecar }

interface EccRpcRuntimeServiceOptions {
  createSidecar(
    directory: string | null,
    onEvent: (event: EccRuntimeEvent) => void,
  ): EccRpcRuntimeSidecar
  onEvent?: (event: EccRuntimeEvent) => void
}

/**
 * Pool facade that routes ECC RPC work to one sidecar runtime per workspace
 * directory. Cross-directory operations run in parallel; same-directory
 * operations remain serialized inside their runtime.
 */
export class EccRpcRuntimeService {
  private readonly runtimes = new Map<string, EccWorkspaceRuntime>()
  private readonly handleToDirectory = new Map<string, string>()
  private readonly eventListeners = new Set<(event: EccRuntimeEvent) => void>()
  private controlRuntime: EccWorkspaceRuntime | null = null

  constructor(private readonly options: EccRpcRuntimeServiceOptions) {}

  get activeWorkspaceDirectory(): string | null {
    return this.handleToDirectory.values().next().value ?? null
  }

  callRuntime<T>(
    method: string,
    params: Record<string, unknown> = {},
    options: { timeoutMs?: number } = {},
  ): Promise<T> {
    return this.getOrCreateControlRuntime().callRuntime(method, params, options)
  }

  async cancelOperationLegacy(
    operationId?: string,
  ): Promise<{ cancelled: boolean; operationId?: string }> {
    const runtime = this.uniqueRuntimes().find((candidate) =>
      candidate.hasInFlightOperation(operationId),
    )
    if (!runtime) return { cancelled: false, ...(operationId ? { operationId } : {}) }
    return await runtime.cancelOperationLegacy(operationId)
  }

  createWorkspacePayload(
    payload: Record<string, unknown> & { directory: string },
  ): Promise<EccWorkspaceCreateResult> {
    const requestKey = normalizeWorkspacePath(payload.directory)
    const runtime = this.getOrCreateRuntime(payload.directory)
    return runtime.createWorkspacePayload(payload).then((result) => {
      this.bindHandleToRuntime(result.workspaceHandle, requestKey, result.directory)
      return result
    })
  }

  runStepPayload(
    workspaceHandle: string,
    payload: Record<string, unknown> & { step: string },
  ): Promise<EccFlowRunStepResult> {
    return this.runtimeForHandle(workspaceHandle).runStepPayload(workspaceHandle, payload)
  }

  onEvent(listener: (event: EccRuntimeEvent) => void): () => void {
    this.eventListeners.add(listener)
    return () => {
      this.eventListeners.delete(listener)
    }
  }

  isWorkspaceRuntimeActive(directory: string): boolean {
    const key = normalizeWorkspacePath(directory)
    return this.runtimes.get(key)?.isActive() ?? false
  }

  hasActiveOperations(): boolean {
    return this.uniqueRuntimes().some((runtime) => runtime.isActive())
  }

  hasPendingRuntimeWork(workspaceHandles?: readonly string[]): boolean {
    // ECC-FE has no separate backend snapshot finalization phase.
    return this.runtimesForHandles(workspaceHandles).some((runtime) => runtime.isActive())
  }

  async openWorkspace(request: EccWorkspaceOpenRequest): Promise<EccWorkspaceOpenResult> {
    const requestKey = normalizeWorkspacePath(request.directory)
    const runtime = this.getOrCreateRuntime(request.directory)

    const result = await runtime.openWorkspace(request)
    this.bindHandleToRuntime(result.workspaceHandle, requestKey, result.directory)
    if (!result.reused) {
      try {
        const recovery = await runtime.recoverInterrupted(result.workspaceHandle)
        if (typeof recovery.workspaceRevision === 'number') {
          result.workspaceRevision = recovery.workspaceRevision
        }
      } catch (error) {
        electronLogger.error(
          '[runtime] failed to recover interrupted operations while opening %s: %s',
          result.directory,
          error,
        )
      }
    }
    return result
  }

  async closeWorkspace(
    request: EccWorkspaceHandleRequest,
  ): Promise<EccWorkspaceCloseResult> {
    const directory = this.requireDirectory(request.workspaceHandle)
    const runtime = this.requireRuntime(directory)
    try {
      return await runtime.closeWorkspace(request)
    } finally {
      this.handleToDirectory.delete(request.workspaceHandle)
      if (!runtime.hasSessions()) {
        this.removeRuntimeAliases(runtime)
        await runtime.shutdown()
      }
    }
  }

  async workspaceInfo(request: EccWorkspaceInfoRequest): Promise<EccWorkspaceInfoResult> {
    return this.runtimeForHandle(request.workspaceHandle).workspaceInfo(request)
  }

  async refreshConfig(
    request: EccWorkspaceRefreshConfigRequest,
  ): Promise<EccWorkspaceRefreshConfigResult> {
    return this.runtimeForHandle(request.workspaceHandle).refreshConfig(request)
  }

  async resetFlow(
    request: EccWorkspaceHandleRequest,
  ): Promise<EccWorkspaceResetFlowResult> {
    return this.runtimeForHandle(request.workspaceHandle).resetFlow(request)
  }

  async runFlow(request: EccFlowRunRequest): Promise<EccFlowRunResult> {
    return this.runtimeForHandle(request.workspaceHandle).runFlow(request)
  }

  private getOrCreateRuntime(directory: string): EccWorkspaceRuntime {
    const key = normalizeWorkspacePath(directory)
    if (!key) {
      throw new Error('Workspace directory is empty')
    }
    let runtime = this.runtimes.get(key)
    if (!runtime) {
      runtime = new EccWorkspaceRuntime({
        createSidecar: (onEvent) => this.options.createSidecar(key, onEvent),
        directory: key,
        onEvent: (event) => this.emit(event),
      })
      this.runtimes.set(key, runtime)
    }
    return runtime
  }

  private uniqueRuntimes(): EccWorkspaceRuntime[] {
    return Array.from(
      new Set([
        ...this.runtimes.values(),
        ...(this.controlRuntime ? [this.controlRuntime] : []),
      ]),
    )
  }

  private runtimesForHandles(
    workspaceHandles?: readonly string[],
  ): EccWorkspaceRuntime[] {
    if (!workspaceHandles) return this.uniqueRuntimes()
    const runtimes = new Set<EccWorkspaceRuntime>()
    for (const workspaceHandle of workspaceHandles) {
      try {
        runtimes.add(this.runtimeForHandle(workspaceHandle))
      } catch {
        // A scoped handle may finish releasing while shutdown state is reconciling.
      }
    }
    return [...runtimes]
  }

  private getOrCreateControlRuntime(): EccWorkspaceRuntime {
    if (!this.controlRuntime) {
      this.controlRuntime = new EccWorkspaceRuntime({
        createSidecar: (onEvent) => this.options.createSidecar(null, onEvent),
        directory: null,
        onEvent: (event) => this.emit(event),
      })
    }
    return this.controlRuntime
  }

  /**
   * Bind a GUI handle to the runtime created for `requestKey`, then alias the
   * ECC-canonical `resultDirectory` onto the same runtime. ECC often returns a
   * resolved realpath that differs from the request path (symlinks).
   */
  private bindHandleToRuntime(
    workspaceHandle: string,
    requestKey: string,
    resultDirectory: string,
  ): void {
    const runtime = this.runtimes.get(requestKey)
    if (!runtime) {
      throw new Error(`ECC workspace runtime not found for directory: ${requestKey}`)
    }

    const resultKey = normalizeWorkspacePath(resultDirectory) || requestKey
    if (resultKey === requestKey) {
      this.handleToDirectory.set(workspaceHandle, requestKey)
      return
    }

    const existing = this.runtimes.get(resultKey)
    if (existing && existing !== runtime) {
      // Canonical key already owned by another runtime. Keep this handle on the
      // runtime that created the session so subsequent RPC still routes.
      this.handleToDirectory.set(workspaceHandle, requestKey)
      return
    }

    // Alias both keys to one runtime; events use the ECC-canonical directory.
    this.runtimes.set(resultKey, runtime)
    this.runtimes.set(requestKey, runtime)
    runtime.rebindDirectory(resultKey)
    this.handleToDirectory.set(workspaceHandle, resultKey)
  }

  private removeRuntimeAliases(runtime: EccWorkspaceRuntime): void {
    for (const [key, value] of this.runtimes) {
      if (value === runtime) {
        this.runtimes.delete(key)
      }
    }
  }

  private requireDirectory(workspaceHandle: string): string {
    const directory = this.handleToDirectory.get(workspaceHandle)
    if (!directory) {
      throw new WorkspaceSessionNotFoundError(workspaceHandle)
    }
    return directory
  }

  private requireRuntime(directory: string): EccWorkspaceRuntime {
    const runtime = this.runtimes.get(directory)
    if (!runtime) {
      throw new Error(`ECC workspace runtime not found for directory: ${directory}`)
    }
    return runtime
  }

  private runtimeForHandle(workspaceHandle: string): EccWorkspaceRuntime {
    return this.requireRuntime(this.requireDirectory(workspaceHandle))
  }

  private emit(event: EccRuntimeEvent): void {
    this.options.onEvent?.(event)
    for (const listener of this.eventListeners) {
      listener(event)
    }
  }
}
