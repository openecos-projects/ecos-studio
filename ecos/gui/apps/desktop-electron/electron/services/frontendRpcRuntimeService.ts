import type {
  FrontendSourceChange,
  FrontendRtlProject,
  FrontendRtlRevision,
  EccFlowRunResult,
  EccFlowRunStepResult,
  DesignRuntimeHelloResult,
  DesignRuntimePingResult,
  DesignRuntimeShutdownResult,
  EccRuntimeEvent,
  EccWorkspaceCloseResult,
  EccWorkspaceCreateResult,
  EccWorkspaceInfoResult,
  EccWorkspaceOpenResult,
} from '@ecos-studio/shared'
import { EccRpcRuntimeService } from './frontendRpc/runtimeService'
import { normalizeFrontendRuntimeEvent } from './frontendRpcRuntime'

export type FrontendRpcHelloResult = DesignRuntimeHelloResult & {
  eccFeVersion: string
  supportsPortDiscovery?: boolean
}

export interface FrontendRpcRuntimeServiceOptions {
  runtime: EccRpcRuntimeService
}

export class FrontendRpcRuntimeService {
  private readonly runtime: EccRpcRuntimeService

  constructor(options: FrontendRpcRuntimeServiceOptions) {
    this.runtime = options.runtime
  }

  get activeWorkspaceDirectory(): string | null {
    return this.runtime.activeWorkspaceDirectory
  }

  onEvent(listener: (event: EccRuntimeEvent) => void): () => void {
    return this.runtime.onEvent((event) => listener(normalizeFrontendRuntimeEvent(event)))
  }

  isWorkspaceRuntimeActive(directory: string): boolean {
    return this.runtime.isWorkspaceRuntimeActive(directory)
  }

  rpcHello(): Promise<FrontendRpcHelloResult> {
    return this.runtime.callRuntime<FrontendRpcHelloResult>('rpc.hello', { version: 1 })
  }

  rpcPing(): Promise<DesignRuntimePingResult> {
    return this.runtime.callRuntime('rpc.ping')
  }

  rpcShutdown(): Promise<DesignRuntimeShutdownResult> {
    return this.runtime.shutdown()
  }

  cancelOperationLegacy(
    operationId?: string,
  ): Promise<{ cancelled: boolean; operationId?: string }> {
    return this.runtime.cancelOperationLegacy(operationId)
  }

  rtlVersion(
    directory: string,
    revision: string,
    action: string,
    options: { path?: string; digest?: string } = {},
  ): Promise<unknown> {
    return this.runtime.callRuntime('project.rtl_version', {
      directory,
      revision,
      action,
      ...options,
    })
  }

  rtlProject(directory: string): Promise<FrontendRtlProject | null> {
    return this.runtime.callRuntime('project.rtl_state', { directory })
  }

  rtlHistory(directory: string): Promise<FrontendRtlRevision[]> {
    return this.runtime.callRuntime('project.rtl_history', { directory })
  }

  commitRtl(
    directory: string,
    message: string,
    expectedHead: string,
    approved: string[],
  ): Promise<FrontendRtlProject> {
    return this.runtime.callRuntime('project.rtl_commit', {
      directory,
      message,
      expected_head: expectedHead,
      approved,
    })
  }

  updateSources({
    root,
    revision,
    paths,
    create,
  }: FrontendSourceChange): Promise<unknown> {
    return this.runtime.callRuntime('project.update_sources', {
      directory: root,
      revision,
      paths,
      create,
    })
  }

  async inspectInputs(
    directory: string,
    approved: string[],
    discoverPorts = false,
  ): Promise<unknown> {
    return this.runtime.callRuntime('project.inspect', {
      directory,
      approved,
      ...(discoverPorts ? { discover_ports: true } : {}),
    })
  }

  catalogList(): Promise<Record<string, unknown>> {
    return this.runtime.callRuntime('frontend.catalog')
  }

  validateConfig(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.runtime.callRuntime('frontend.validate_config', payload)
  }

  createWorkspace(
    payload: Record<string, unknown> & { directory: string },
  ): Promise<EccWorkspaceCreateResult> {
    return this.runtime.createWorkspacePayload(payload)
  }

  openWorkspace(directory: string): Promise<EccWorkspaceOpenResult> {
    return this.runtime.openWorkspace({ directory })
  }

  closeWorkspace(workspaceHandle: string): Promise<EccWorkspaceCloseResult> {
    return this.runtime.closeWorkspace({ workspaceHandle })
  }

  workspaceInfo(
    workspaceHandle: string,
    step: string,
    id: string,
  ): Promise<EccWorkspaceInfoResult> {
    return this.runtime.workspaceInfo({ id, step, workspaceHandle })
  }

  refreshConfig(workspaceHandle: string) {
    return this.runtime.refreshConfig({ workspaceHandle })
  }

  resetFlow(workspaceHandle: string) {
    return this.runtime.resetFlow({ workspaceHandle })
  }

  runFlow(workspaceHandle: string, rerun = false): Promise<EccFlowRunResult> {
    return this.runtime.runFlow({ rerun, workspaceHandle })
  }

  runStep(
    workspaceHandle: string,
    payload: Record<string, unknown> & { step: string },
  ): Promise<EccFlowRunStepResult> {
    return this.runtime.runStepPayload(workspaceHandle, payload)
  }
}
