import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import type {
  ChipViewerNotifyUpdatingRequest,
  EccRuntimeOperationRequest,
  EccRuntimeStartFlowRequest,
} from '@ecos-studio/shared'

export interface ChipViewerRunProtection {
  isLayoutEditActive(workspacePath: string): boolean
  isWorkspaceMutationBusy(workspaceHandle: string): boolean
  beginWorkspaceRun(
    request: ChipViewerNotifyUpdatingRequest,
    guard: () => void,
  ): Promise<() => Promise<void>>
}

export async function startChipViewerProtectedFlow<T extends { operationId: string }>(
  viewer: ChipViewerRunProtection,
  runtime: {
    workspaceSession(workspaceHandle: string): Promise<{ directory: string }>
    startFlowOperation(request: EccRuntimeStartFlowRequest): Promise<T>
    waitForOperation(request: EccRuntimeOperationRequest): Promise<unknown>
  },
  request: EccRuntimeStartFlowRequest,
): Promise<T> {
  const { workspaceHandle } = request
  const { directory } = await runtime.workspaceSession(workspaceHandle)
  return executeChipViewerProtectedRun(
    viewer,
    { workspacePath: directory, workspaceHandle },
    () => runtime.startFlowOperation(request),
    ({ operationId }) => runtime.waitForOperation({ workspaceHandle, operationId }),
  )
}

export async function executeChipViewerProtectedRun<T>(
  viewer: ChipViewerRunProtection,
  target: ChipViewerNotifyUpdatingRequest & { workspaceHandle: string },
  execute: () => Promise<T>,
  waitForTerminal?: (operation: T) => Promise<unknown>,
): Promise<T> {
  const workspacePath = await realpath(target.workspacePath).catch(() =>
    resolve(target.workspacePath),
  )
  const finish = await viewer.beginWorkspaceRun(
    { workspacePath, step: target.step },
    () => {
      if (viewer.isWorkspaceMutationBusy(target.workspaceHandle)) {
        throw Object.assign(new Error('Chip Viewer is saving layout edits.'), {
          code: 'WORKSPACE_MUTATION_BUSY',
        })
      }
      if (viewer.isLayoutEditActive(workspacePath)) {
        throw Object.assign(
          new Error('Save or discard Chip Viewer edits before running the flow.'),
          {
            code: 'CHIP_VIEWER_EDIT_ACTIVE',
          },
        )
      }
    },
  )
  let monitoring = false
  try {
    const result = await execute()
    if (waitForTerminal) {
      monitoring = true
      void Promise.resolve()
        .then(() => waitForTerminal(result))
        .finally(finish)
        .catch(() => undefined)
    }
    return result
  } finally {
    if (!monitoring) await finish()
  }
}
