/**
 * Minimal structural typing for the window.ecosDesktop preload bridge as
 * consumed by the e2e harness. Only the methods the harness drives are
 * declared; payloads cross as plain JSON exactly as the renderer sends them.
 */
import type {
  DesktopApi,
  EccBackgroundOperationProjection,
  ProjectManifest,
  ProjectWorkspaceFlows,
  ProjectWorkspaceFlowsRequest,
} from '@ecos-studio/shared'

export interface E2EBridge {
  app: {
    getVersions(): Promise<Record<string, string | undefined>>
    getQuickStartRoot?(): Promise<string>
  }
  cliInstaller: {
    getStatus(): Promise<{ status: string; error?: string | null }>
  }
  pdkInventory: {
    import(request: {
      root: string
      familyId: string
      displayName: string
    }): Promise<{ id?: string; readiness?: string }>
  }
  projectManifest: {
    mutate(request: unknown): Promise<unknown>
  }
  projectManagement: {
    readManifest(projectRoot: string): Promise<ProjectManifest | null>
    watchWorkspaceFlows(
      request: ProjectWorkspaceFlowsRequest,
    ): Promise<ProjectWorkspaceFlows>
  }
  backendProjectComparison: {
    selectProject(request: { projectRootLocator: string }): Promise<unknown>
  }
  productCommands: {
    execute(request: { command: string; payload: unknown }): Promise<unknown>
  }
  settings: {
    get(key: string): Promise<unknown>
    set(key: string, value: unknown): Promise<void>
  }
  runtime: {
    workspace: {
      create(request: {
        designTool: 'frontend'
        payload: Record<string, unknown> & { directory: string }
      }): Promise<{ directory: string; workspaceHandle: string }>
    }
  }
  resources: Pick<DesktopApi['resources'], 'list' | 'install'>
  workspace: {
    registerProjectRoot(path: string): Promise<string>
  }
  workspaceResources: Pick<DesktopApi['workspaceResources'], 'getIndex'>
  backendWorkspace: {
    readEngineeringAnalysis: DesktopApi['backendWorkspace']['readEngineeringAnalysis']
    refreshOverview(): Promise<unknown>
  }
  ecc: {
    runtime: {
      operationProjection(): Promise<EccBackgroundOperationProjection>
      snapshot(request: { workspaceHandle: string }): Promise<unknown>
      waitForOperation(request: {
        workspaceHandle: string
        operationId: string
      }): Promise<unknown>
      operationLog(request: {
        workspaceHandle: string
        operationId: string
      }): Promise<{ content: string }>
    }
  }
}

declare global {
  interface Window {
    ecosDesktop: E2EBridge
  }
}
