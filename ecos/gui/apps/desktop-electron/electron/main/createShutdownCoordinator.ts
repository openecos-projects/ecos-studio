import { app, BrowserWindow, dialog, type MessageBoxOptions } from 'electron'
import {
  desktopApiEventChannels,
  type EccBackgroundOperationProjection,
  type EccBackgroundWorkspaceCreation,
} from '@ecos-studio/shared'
import { disconnectRunnerClients } from '../services/aiRunner/runnerClient'
import { confirmWindowClose } from '../services/windowService'
import { logShutdownFailure, ShutdownCoordinator } from './shutdownCoordinator'
import type { ShutdownScope } from './shutdownBlockers'

interface RuntimeHost {
  cancelOperation(request: {
    operationId: string
    workspaceHandle: string
  }): Promise<unknown>
  forceShutdown(workspaceHandles?: readonly string[]): Promise<void>
  flushPendingState(): Promise<void>
  onOperationProjectionInvalidated(listener: () => void): () => void
  operationProjection(): EccBackgroundOperationProjection
  reconcileOperationProjection(): Promise<EccBackgroundOperationProjection>
  waitForIdle(workspaceHandles?: readonly string[]): Promise<void>
}

interface CreationJournal {
  allEntries(): Promise<EccBackgroundWorkspaceCreation[]>
  markActiveUnfinished(windowIds?: ReadonlySet<number>): Promise<void>
  onInvalidated(listener: () => void): () => void
}

export function createShutdownCoordinator(
  runtime: RuntimeHost,
  journal: CreationJournal,
  disposeViewer?: () => Promise<void>,
  disposeCopilot?: () => Promise<void>,
): ShutdownCoordinator {
  const withoutDetachedFlows = (
    projection: EccBackgroundOperationProjection,
  ): EccBackgroundOperationProjection => ({ ...projection, operations: [] })
  const showDialog = async (scope: ShutdownScope, options: MessageBoxOptions) => {
    const parent =
      scope.kind === 'window'
        ? BrowserWindow.getAllWindows().find(
            (window) => window.webContents.id === scope.windowId,
          )
        : (BrowserWindow.getFocusedWindow() ?? undefined)
    return parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options)
  }

  let coordinator!: ShutdownCoordinator
  coordinator = new ShutdownCoordinator({
    disconnectRunnerClients,
    approve: async (scope) => {
      if (scope.kind === 'application') {
        for (const dispose of [disposeCopilot, disposeViewer]) {
          try {
            await dispose?.()
          } catch (error) {
            logShutdownFailure(error)
          }
        }
        for (const window of BrowserWindow.getAllWindows()) {
          if (!window.isDestroyed()) confirmWindowClose(window)
        }
        app.quit()
        return
      }
      const window = BrowserWindow.getAllWindows().find(
        (candidate) => candidate.webContents.id === scope.windowId,
      )
      if (window) confirmWindowClose(window)
    },
    cancelOperation: (workspaceHandle, operationId) =>
      runtime.cancelOperation({ operationId, workspaceHandle }),
    creationEntries: () => journal.allEntries(),
    currentOperationProjection: () => withoutDetachedFlows(runtime.operationProjection()),
    forceTerminate: (workspaceHandles) => runtime.forceShutdown(workspaceHandles),
    flushRuntimeState: () => runtime.flushPendingState(),
    listWindowIds: () =>
      BrowserWindow.getAllWindows()
        .filter(
          (window) =>
            !window.isDestroyed() &&
            !window.webContents.isDestroyed() &&
            !window.webContents.isLoadingMainFrame() &&
            !window.webContents.isCrashed(),
        )
        .map((window) => window.webContents.id),
    markCreationsUnfinished: (windowIds) => journal.markActiveUnfinished(windowIds),
    operationProjection: async () =>
      withoutDetachedFlows(await runtime.reconcileOperationProjection()),
    promptForce: async (blockers) => {
      const result = await showDialog(coordinator.scope(), {
        buttons: ['Keep Waiting', 'Force Quit'],
        cancelId: 0,
        defaultId: 0,
        detail: [
          ...blockers.details,
          '',
          'Force quit may leave local Workspace details or Runtime logs unsynchronized. Unfinished creation will require recovery next time.',
        ].join('\n'),
        message: 'Force quit ECOS Studio?',
        noLink: true,
        title: 'Force quit ECOS Studio?',
        type: 'warning',
      })
      return result.response === 1 ? 'force' : 'keep-waiting'
    },
    promptInitial: async (blockers) => {
      const result = await showDialog(coordinator.scope(), {
        buttons: ['Wait and Close Safely', 'Cancel'],
        cancelId: 1,
        defaultId: 0,
        detail: [
          ...blockers.details,
          '',
          'ECOS Studio can stay open until active Flows, final snapshots, and Workspace creation finish safely.',
        ].join('\n'),
        message: 'Work is still in progress',
        noLink: true,
        title: 'Work is still in progress',
        type: 'warning',
      })
      return result.response === 0 ? 'wait' : 'cancel'
    },
    requestRendererCleanup: (attemptId, windowIds) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (
          !window.isDestroyed() &&
          !window.webContents.isDestroyed() &&
          windowIds.includes(window.webContents.id)
        ) {
          window.webContents.send(desktopApiEventChannels.shutdownCleanupRequested, {
            attemptId,
          })
        }
      }
    },
    waitForRuntimeIdle: (workspaceHandles) => runtime.waitForIdle(workspaceHandles),
  })

  const notify = () => {
    void coordinator.notifyBlockersChanged().catch(logShutdownFailure)
  }
  runtime.onOperationProjectionInvalidated(notify)
  journal.onInvalidated(notify)
  app.on('before-quit', (event) => {
    if (coordinator.isApplicationApproved()) return
    event.preventDefault()
    void coordinator.requestApplicationQuit().catch(logShutdownFailure)
  })
  return coordinator
}
