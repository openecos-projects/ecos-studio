import { randomUUID } from 'node:crypto'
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

import { normalizeRuntimeError } from './errors'
import { electronLogger } from '../logger'
import type {
  EccRpcRuntimeClient,
  EccRpcRuntimeSidecar,
  RuntimeShutdownBarrier,
  RuntimeShutdownResult,
} from './runtimeClient'
import {
  WorkspaceRuntimeCommands,
  type EccWorkspaceSessionResult,
  type RuntimeOperation,
  type RuntimeOperationMetadata,
} from './workspaceRuntimeCommands'
import { WorkspaceSessionRegistry } from './workspaceSessions'

export type { EccRpcRuntimeClient, EccRpcRuntimeSidecar } from './runtimeClient'

interface EccWorkspaceRuntimeOptions {
  /**
   * Bound workspace directory for this runtime. `null` is used for the
   * control runtime.
   */
  directory: string | null
  createSidecar(onEvent: (event: EccRuntimeEvent) => void): EccRpcRuntimeSidecar
  onEvent?: (event: EccRuntimeEvent) => void
}

interface InFlightOperation {
  operationId: string
  workspaceHandle: string | undefined
}

export class EccWorkspaceRuntime {
  private readonly sessions = new WorkspaceSessionRegistry()
  private readonly sidecar: EccRpcRuntimeSidecar
  private client: EccRpcRuntimeClient | null = null
  private readonly cancelledOperationIds = new Set<string>()
  private inFlightOperation: InFlightOperation | null = null
  private inFlightCount = 0
  private readonly crashRecoveryAttempts = new Set<string>()
  private readonly commands: WorkspaceRuntimeCommands
  private queue = Promise.resolve()
  private helloResult: Record<string, unknown> | null = null
  private boundDirectory: string | null

  constructor(private readonly options: EccWorkspaceRuntimeOptions) {
    this.boundDirectory = options.directory
    this.sidecar = options.createSidecar((event) => this.handleSidecarEvent(event))
    this.commands = new WorkspaceRuntimeCommands({
      boundDirectory: () => this.boundDirectory,
      enqueue: (method, workspaceHandle, operation, metadata) =>
        this.enqueue(method, workspaceHandle, operation, metadata),
      ensureStarted: () => this.ensureStarted(),
      resolveEccWorkspaceId: (workspaceHandle) =>
        this.resolveEccWorkspaceId(workspaceHandle),
      sessions: this.sessions,
      sidecar: this.sidecar,
    })
  }

  /**
   * Update the directory identity used for events / routing after ECC returns a
   * canonical path (e.g. symlink request → resolved realpath).
   */
  rebindDirectory(directory: string): void {
    this.boundDirectory = directory
  }

  hasSessions(): boolean {
    return this.sessions.size > 0
  }

  isActive(): boolean {
    return this.inFlightCount > 0
  }

  hasInFlightOperation(operationId?: string): boolean {
    const operation = this.inFlightOperation
    return Boolean(operation && (!operationId || operation.operationId === operationId))
  }

  async cancelOperationLegacy(
    operationId?: string,
  ): Promise<{ cancelled: boolean; operationId?: string }> {
    const operation = this.inFlightOperation
    if (!operation || (operationId && operation.operationId !== operationId)) {
      return { cancelled: false, ...(operationId ? { operationId } : {}) }
    }
    this.cancelledOperationIds.add(operation.operationId)
    // ECC-FE cancels the in-flight request by stopping its sidecar.
    await this.shutdown()
    return { cancelled: true, operationId: operation.operationId }
  }

  callRuntime<T>(
    method: string,
    params: Record<string, unknown> = {},
    options: { timeoutMs?: number } = {},
  ): Promise<T> {
    return this.enqueue(method, undefined, async () => {
      const client = await this.ensureStarted()
      if (method === 'rpc.hello') return this.helloResult as T
      return await client.call<T>(method, params, options)
    })
  }

  async createWorkspacePayload(
    payload: Record<string, unknown> & { directory: string },
  ): Promise<EccWorkspaceCreateResult> {
    return this.enqueue('workspace.create', undefined, async () => {
      const client = await this.ensureStarted()
      const response = await client.call<EccWorkspaceSessionResult>(
        'workspace.create',
        payload,
        { timeoutMs: 0 },
      )
      const session = this.sessions.activate(
        response.directory,
        response.workspaceId,
        response.workspaceRevision ?? 1,
      )
      return {
        directory: session.directory,
        workspaceHandle: session.workspaceHandle,
        workspaceId: session.eccWorkspaceId ?? undefined,
        workspaceRevision: session.workspaceRevision,
      }
    })
  }

  openWorkspace(request: EccWorkspaceOpenRequest): Promise<EccWorkspaceOpenResult> {
    return this.commands.openWorkspace(request)
  }

  closeWorkspace(request: EccWorkspaceHandleRequest): Promise<EccWorkspaceCloseResult> {
    return this.commands.closeWorkspace(request)
  }

  workspaceInfo(request: EccWorkspaceInfoRequest): Promise<EccWorkspaceInfoResult> {
    return this.commands.workspaceInfo(request)
  }

  refreshConfig(
    request: EccWorkspaceRefreshConfigRequest,
  ): Promise<EccWorkspaceRefreshConfigResult> {
    return this.commands.refreshConfig(request)
  }

  resetFlow(request: EccWorkspaceHandleRequest): Promise<EccWorkspaceResetFlowResult> {
    return this.commands.resetFlow(request)
  }

  runFlow(request: EccFlowRunRequest): Promise<EccFlowRunResult> {
    return this.commands.runFlow(request)
  }

  runStepPayload(
    workspaceHandle: string,
    payload: Record<string, unknown> & { step: string },
  ): Promise<EccFlowRunStepResult> {
    const rerun = Boolean(payload.rerun)
    return this.enqueue(
      'flow.run_step',
      workspaceHandle,
      async () => {
        const client = await this.ensureStarted()
        if (rerun) this.sidecar.relocateLogFileFrom?.(this.boundDirectory)
        const workspaceId = await this.resolveEccWorkspaceId(workspaceHandle)
        return await client.call<EccFlowRunStepResult>(
          'flow.run_step',
          { ...payload, rerun, workspaceId },
          { timeoutMs: 0 },
        )
      },
      { rerun, step: payload.step },
    )
  }

  async recoverInterrupted(
    workspaceHandle: string,
  ): Promise<{ workspaceRevision?: number }> {
    const client = await this.ensureStarted()
    const workspaceId = await this.resolveEccWorkspaceId(workspaceHandle)
    const result = await client.call<{
      workspaceRevision?: number
    }>('workspace.recover_interrupted', {
      workspaceId,
    })
    if (typeof result.workspaceRevision === 'number') {
      this.sessions.updateRevision(workspaceHandle, result.workspaceRevision)
      this.emit({
        data: { workspaceRevision: result.workspaceRevision },
        method: 'workspace.recover_interrupted',
        phase: 'recovered',
        type: 'operation.progress',
        workspaceDirectory: this.runtimeDirectoryForHandle(workspaceHandle) ?? undefined,
        workspaceHandle,
      })
    }
    return result
  }

  async shutdown(): Promise<RuntimeShutdownResult> {
    try {
      await this.sidecar.shutdown()
    } catch (error) {
      const shutdownBarrier = shutdownBarrierFrom(error)
      if (shutdownBarrier) {
        return { deferred: true, ok: false, shutdownBarrier }
      }
      throw error
    }
    this.client = null
    this.helloResult = null
    this.sessions.clearEccWorkspaceIds()
    return { ok: true }
  }

  private async ensureStarted(): Promise<EccRpcRuntimeClient> {
    const client = await this.sidecar.start()
    if (client !== this.client) {
      this.client = client
      this.helloResult = null
      this.sessions.clearEccWorkspaceIds()
    }
    if (this.helloResult) return client

    this.helloResult = await client.call<Record<string, unknown>>('rpc.hello', {
      version: 1,
    })
    this.emit({
      type: 'runtime.ready',
      ...(this.boundDirectory ? { workspaceDirectory: this.boundDirectory } : {}),
    })
    return client
  }

  private async resolveEccWorkspaceId(workspaceHandle: string): Promise<string> {
    const session = this.sessions.require(workspaceHandle)
    if (session.eccWorkspaceId) {
      return session.eccWorkspaceId
    }

    const client = this.client ?? (await this.ensureStarted())
    const response = await client.call<EccWorkspaceSessionResult>('workspace.open', {
      directory: session.directory,
      ...(session.workspaceBindings
        ? { workspaceBindings: session.workspaceBindings }
        : {}),
    })
    this.sessions.rebind(
      workspaceHandle,
      response.workspaceId,
      response.workspaceRevision ?? 1,
    )
    return response.workspaceId
  }

  private enqueue<T>(
    method: string,
    workspaceHandle: string | undefined,
    operation: RuntimeOperation<T>,
    metadata: RuntimeOperationMetadata = {},
  ): Promise<T> {
    if (workspaceHandle && isFlowOperationMethod(method)) {
      this.crashRecoveryAttempts.delete(workspaceHandle)
    }
    const run = async (): Promise<T> => {
      const operationId = `operation-${randomUUID()}`
      const runtimeDirectory =
        this.runtimeDirectoryForHandle(workspaceHandle) ?? this.boundDirectory
      this.inFlightCount += 1
      this.inFlightOperation = {
        operationId,
        workspaceHandle,
      }
      const emitOperationLifecycle = isFlowOperationMethod(method)
      try {
        if (emitOperationLifecycle) {
          this.emit({
            logFile: this.sidecar.logFile ?? undefined,
            method,
            operationId,
            ...metadata,
            type: 'operation.started',
            workspaceDirectory: runtimeDirectory ?? undefined,
            workspaceHandle,
          })
        }
        const result = await operation()
        if (emitOperationLifecycle) {
          this.emit({
            logFile: this.sidecar.logFile ?? undefined,
            method,
            operationId,
            ...metadata,
            type: 'operation.completed',
            workspaceDirectory: runtimeDirectory ?? undefined,
            workspaceHandle,
          })
        }
        return result
      } catch (error) {
        const normalized = normalizeRuntimeError(error, {
          logFile: this.sidecar.logFile,
          method,
          operationId,
          workspaceHandle,
        })
        if (emitOperationLifecycle) {
          if (this.cancelledOperationIds.has(operationId)) {
            this.emit({
              logFile: normalized.logFile,
              method,
              operationId,
              ...metadata,
              type: 'operation.cancelled',
              workspaceDirectory: runtimeDirectory ?? undefined,
              workspaceHandle,
            })
          } else {
            this.emit({
              code: normalized.code,
              details: normalized.details,
              logFile: normalized.logFile,
              message: normalized.message,
              method,
              operationId,
              ...metadata,
              type: 'operation.failed',
              workspaceDirectory: runtimeDirectory ?? undefined,
              workspaceHandle,
            })
          }
        }
        throw normalized
      } finally {
        this.cancelledOperationIds.delete(operationId)
        if (this.inFlightOperation?.operationId === operationId) {
          this.inFlightOperation = null
        }
        this.inFlightCount = Math.max(0, this.inFlightCount - 1)
      }
    }

    const next = this.queue.then(run, run)
    this.queue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  private handleSidecarEvent(event: EccRuntimeEvent): void {
    if (event.type === 'operation.progress') {
      const inFlight = this.inFlightOperation
      const sessionHandle = this.sessions.active?.workspaceHandle
      const workspaceHandle = inFlight?.workspaceHandle ?? sessionHandle
      this.emit({
        ...event,
        ...(inFlight?.operationId ? { operationId: inFlight.operationId } : {}),
        workspaceDirectory:
          event.workspaceDirectory ??
          this.runtimeDirectoryForHandle(workspaceHandle) ??
          this.boundDirectory ??
          undefined,
        ...(workspaceHandle ? { workspaceHandle } : {}),
      })
      return
    }
    if (event.type === 'runtime.exited') {
      const inFlight = this.inFlightOperation
      const workspaceHandle =
        inFlight?.workspaceHandle ?? this.sessions.active?.workspaceHandle
      this.client = null
      this.helloResult = null
      this.sessions.clearEccWorkspaceIds()
      this.emit(
        workspaceHandle
          ? {
              ...event,
              interruptedOperationId: inFlight?.operationId,
              workspaceDirectory:
                this.runtimeDirectoryForHandle(workspaceHandle) ??
                this.boundDirectory ??
                undefined,
              workspaceHandle,
            }
          : {
              ...event,
              ...(this.boundDirectory ? { workspaceDirectory: this.boundDirectory } : {}),
            },
      )
      if (event.reason === 'unexpected' && workspaceHandle && !inFlight) {
        void this.startCrashRecovery(workspaceHandle)
      }
      return
    }
    if (event.type === 'runtime.stderr') {
      this.emit({
        ...event,
        ...(this.boundDirectory ? { workspaceDirectory: this.boundDirectory } : {}),
      })
      return
    }
    this.emit(event)
  }

  private runtimeDirectoryForHandle(workspaceHandle: string | undefined): string | null {
    if (!workspaceHandle) {
      return this.boundDirectory
    }
    try {
      return this.sessions.require(workspaceHandle).directory
    } catch {
      return this.boundDirectory
    }
  }

  private emitRecoverySettled(workspaceHandle: string): void {
    const directory = this.runtimeDirectoryForHandle(workspaceHandle)
    this.emit({
      type: 'runtime.idle',
      ...(directory ? { workspaceDirectory: directory } : {}),
    })
  }

  private async startCrashRecovery(workspaceHandle: string): Promise<void> {
    // Avoid a restart loop if the replacement process also exits unexpectedly.
    if (this.crashRecoveryAttempts.has(workspaceHandle)) return
    this.crashRecoveryAttempts.add(workspaceHandle)
    try {
      await this.recoverInterrupted(workspaceHandle)
      this.crashRecoveryAttempts.add(workspaceHandle)
    } catch (error) {
      this.crashRecoveryAttempts.delete(workspaceHandle)
      electronLogger.error(
        '[runtime] failed to recover interrupted operation %s: %s',
        workspaceHandle,
        error,
      )
    } finally {
      this.emitRecoverySettled(workspaceHandle)
    }
  }

  private emit(event: EccRuntimeEvent): void {
    this.options.onEvent?.(event)
  }
}

function isFlowOperationMethod(method: string): boolean {
  return method === 'flow.run' || method === 'flow.run_step'
}

function shutdownBarrierFrom(error: unknown): RuntimeShutdownBarrier | null {
  if (!(error instanceof Error) || !('shutdownBarrier' in error)) return null
  const barrier = (error as Error & { shutdownBarrier?: unknown }).shutdownBarrier
  if (typeof barrier !== 'object' || barrier === null || Array.isArray(barrier))
    return null
  const value = barrier as Record<string, unknown>
  return typeof value.operationId === 'string' &&
    typeof value.state === 'string' &&
    typeof value.step === 'string' &&
    typeof value.workspaceId === 'string'
    ? (value as unknown as RuntimeShutdownBarrier)
    : null
}
