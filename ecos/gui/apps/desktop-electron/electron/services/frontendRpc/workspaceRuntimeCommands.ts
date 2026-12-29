import type {
  EccFlowRunRequest,
  EccFlowRunResult,
  EccWorkspaceCloseResult,
  EccWorkspaceHandleRequest,
  EccWorkspaceInfoRequest,
  EccWorkspaceInfoResult,
  EccWorkspaceOpenRequest,
  EccWorkspaceOpenResult,
  EccWorkspaceRefreshConfigRequest,
  EccWorkspaceRefreshConfigResult,
  EccWorkspaceResetFlowResult,
} from '@ecos-studio/shared'

import type { EccRpcRuntimeClient, EccRpcRuntimeSidecar } from './runtimeClient'
import { WorkspaceSessionRegistry } from './workspaceSessions'

export interface EccWorkspaceSessionResult {
  directory: string
  reused?: boolean
  workspaceId: string
  workspaceRevision?: number
}

export type RuntimeOperation<T> = () => Promise<T>

export interface RuntimeOperationMetadata {
  rerun?: boolean
  step?: string
}

interface WorkspaceRuntimeCommandContext {
  boundDirectory(): string | null
  enqueue<T>(
    method: string,
    workspaceHandle: string | undefined,
    operation: RuntimeOperation<T>,
    metadata?: RuntimeOperationMetadata,
  ): Promise<T>
  ensureStarted(): Promise<EccRpcRuntimeClient>
  resolveEccWorkspaceId(workspaceHandle: string): Promise<string>
  sessions: WorkspaceSessionRegistry
  sidecar: EccRpcRuntimeSidecar
}

export class WorkspaceRuntimeCommands {
  constructor(private readonly context: WorkspaceRuntimeCommandContext) {}

  openWorkspace(request: EccWorkspaceOpenRequest): Promise<EccWorkspaceOpenResult> {
    return this.context.enqueue('workspace.open', undefined, async () => {
      const client = await this.context.ensureStarted()
      const response = await client.call<EccWorkspaceSessionResult>('workspace.open', {
        directory: request.directory,
        ...(request.workspaceBindings
          ? { workspaceBindings: request.workspaceBindings }
          : {}),
      })
      const session = this.context.sessions.activate(
        response.directory,
        response.workspaceId,
        response.workspaceRevision ?? 1,
        request.workspaceBindings,
      )
      return {
        directory: session.directory,
        ...(response.reused === true ? { reused: true } : {}),
        workspaceHandle: session.workspaceHandle,
        workspaceId: session.eccWorkspaceId ?? undefined,
        workspaceRevision: session.workspaceRevision,
      }
    })
  }

  closeWorkspace(request: EccWorkspaceHandleRequest): Promise<EccWorkspaceCloseResult> {
    return this.context.enqueue('workspace.close', request.workspaceHandle, async () => {
      try {
        let session = this.context.sessions.require(request.workspaceHandle)
        if (
          session.eccWorkspaceId &&
          !this.context.sessions.hasOtherEccWorkspaceReference(
            request.workspaceHandle,
            session.eccWorkspaceId,
          )
        ) {
          const client = await this.context.ensureStarted()
          session = this.context.sessions.require(request.workspaceHandle)
          if (
            session.eccWorkspaceId &&
            !this.context.sessions.hasOtherEccWorkspaceReference(
              request.workspaceHandle,
              session.eccWorkspaceId,
            )
          ) {
            await client.call('workspace.close', { workspaceId: session.eccWorkspaceId })
          }
        }
        return { ok: true }
      } finally {
        this.context.sessions.close(request.workspaceHandle)
      }
    })
  }

  workspaceInfo(request: EccWorkspaceInfoRequest): Promise<EccWorkspaceInfoResult> {
    return this.workspaceCall('workspace.info', request, (workspaceId) => ({
      id: request.id,
      step: request.step,
      workspaceId,
    }))
  }

  refreshConfig(
    request: EccWorkspaceRefreshConfigRequest,
  ): Promise<EccWorkspaceRefreshConfigResult> {
    return this.workspaceCall('workspace.refresh_config', request, (workspaceId) => ({
      workspaceId,
      ...(request.force === true ? { force: true } : {}),
    }))
  }

  async resetFlow(
    request: EccWorkspaceHandleRequest,
  ): Promise<EccWorkspaceResetFlowResult> {
    const result = await this.workspaceCall<EccWorkspaceResetFlowResult>(
      'workspace.reset_flow',
      request,
      (workspaceId) => ({
        expectedWorkspaceRevision: request.expectedWorkspaceRevision,
        workspaceId,
      }),
    )
    if (typeof result.workspaceRevision === 'number') {
      this.context.sessions.updateRevision(
        request.workspaceHandle,
        result.workspaceRevision,
      )
    }
    return result
  }

  runFlow(request: EccFlowRunRequest): Promise<EccFlowRunResult> {
    const rerun = Boolean(request.rerun)
    return this.context.enqueue(
      'flow.run',
      request.workspaceHandle,
      async () => {
        const client = await this.context.ensureStarted()
        if (rerun)
          this.context.sidecar.relocateLogFileFrom?.(this.context.boundDirectory())
        const workspaceId = await this.context.resolveEccWorkspaceId(
          request.workspaceHandle,
        )
        return await client.call<EccFlowRunResult>(
          'flow.run',
          {
            expectedWorkspaceRevision: request.expectedWorkspaceRevision,
            rerun,
            workspaceId,
          },
          { timeoutMs: 0 },
        )
      },
      { rerun },
    )
  }

  private workspaceCall<T>(
    method: string,
    request: EccWorkspaceHandleRequest,
    params: (workspaceId: string) => Record<string, unknown>,
  ): Promise<T> {
    return this.context.enqueue(method, request.workspaceHandle, async () => {
      const client = await this.context.ensureStarted()
      const workspaceId = await this.context.resolveEccWorkspaceId(
        request.workspaceHandle,
      )
      return await client.call<T>(method, params(workspaceId))
    })
  }
}
