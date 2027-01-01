import { dirname, basename, join } from 'node:path'
import { isWorkspaceStepDirectory } from '../workspaceStepDirectory'
import type {
  ChipViewerIpcMode,
  ChipViewerEditEvent,
  ChipViewerCommand,
  ChipViewerOpenRequest,
  ChipViewerOpenResult,
  ChipViewerResumeFlowEvent,
  ChipViewerSelectionEvent,
  ChipViewerSnapshotPaths,
  ChipViewerStateEvent,
  ChipViewerTheme,
} from '@ecos-studio/shared'
import { chipViewerStepsMatch } from './chipViewerEditDomain'
import { ChipViewerIpcServer, type ViewerCallbacks } from './chipViewerIpcServer'
import { ViewerSidecars } from './chipViewerSidecars'

export const CONNECTION_TIMEOUT_MS = 10_000
export type ViewerEditHandler = (event: ChipViewerEditEvent) => Promise<ChipViewerCommand>
export type ViewerServerFactory = (callbacks: ViewerCallbacks) => ChipViewerIpcServer

export interface ViewerSession {
  server: ChipViewerIpcServer
  workspacePath: string
  status: 'launching' | 'connected' | 'disconnected'
  state: ChipViewerStateEvent
  result: ChipViewerOpenResult
  launchResult: ChipViewerOpenResult
  launchStep: string
  needsSnapshotResolution?: boolean
  selection?: ChipViewerSelectionEvent
  switchingStep?: { step: string; stepDirectory?: string; previousEpoch: number }
  desiredTheme: ChipViewerTheme
  sidecars: ViewerSidecars
  capabilities?: string[]
  stateListeners: Set<() => void>
}

export interface ViewerProcessOptions {
  createServer?: ViewerServerFactory
  onRegistered?(session: ViewerSession): void
  onConnected?(session: ViewerSession): void
  isSaving(workspacePath: string): boolean
  onState(event: ChipViewerStateEvent): void
  onSelection(event: ChipViewerSelectionEvent): void
  onResumeFlow?(event: ChipViewerResumeFlowEvent): void
}

function closedState(state: ChipViewerStateEvent): ChipViewerStateEvent {
  return {
    ...state,
    open: false,
    dirty: false,
    busy: false,
    snapshotUpdating: false,
  }
}

export class ChipViewerProcessRegistry {
  private readonly sessions = new Set<ViewerSession>()
  private theme: ChipViewerTheme = 'dark'
  private disposed = false

  constructor(private readonly options: ViewerProcessOptions) {}

  get currentTheme() {
    return this.theme
  }

  async start(
    request: ChipViewerOpenRequest,
    mode: ChipViewerIpcMode,
    result: ChipViewerOpenResult,
    paths: ChipViewerSnapshotPaths,
    dirty = false,
    handleEdit?: ViewerEditHandler,
  ) {
    if (this.disposed) throw new Error('Chip Viewer is shutting down.')
    const workspacePath = request.projectPath
    const state: ChipViewerStateEvent = {
      workspacePath,
      step: request.step,
      stepDirectory: basename(result.workspaceStepDirectory),
      editDomain: request.editDomain,
      mode,
      open: false,
      theme: request.theme ?? this.theme,
      dirty,
      busy: false,
      editOpen: mode === 'edit',
      saving: false,
      snapshotUpdating: false,
      snapshotEpoch: 0,
    }
    const createServer =
      this.options.createServer ?? ((callbacks) => new ChipViewerIpcServer(callbacks))
    const disconnected = () => {
      if (session.status === 'disconnected') return
      session.status = 'disconnected'
      state.open = false
      session.selection = undefined
      for (const listener of session.stateListeners) listener()
      this.publishClosed(state)
    }
    const server = createServer({
      onEdit: (event) => {
        if (mode !== 'edit' || !handleEdit || !state.open) {
          server.close()
          return
        }
        void handleEdit(event)
          .then((reply) => server.sendCommand(reply))
          .catch(() => server.close())
      },
      onHello: (hello) => {
        if (hello.mode !== mode) {
          server.close()
          return
        }
        session.capabilities = hello.capabilities
        session.status = 'connected'
        state.open = true
        state.theme = hello.theme
        if (mode === 'edit' && handleEdit && hello.capabilities.includes('edit_ipc'))
          void server.sendCommand({ type: 'enable_edit_ipc' }).catch(() => undefined)
        this.publish(state)
        this.options.onConnected?.(session)
        if (state.theme !== session.desiredTheme) {
          void server
            .sendCommand(
              { type: 'set_theme', theme: session.desiredTheme },
              CONNECTION_TIMEOUT_MS,
            )
            .catch(() => undefined)
        }
      },
      onStateChanged: (event) => {
        if (!state.open || event.mode !== mode) return
        const reportedStep = event.step ?? state.step
        if (!session.switchingStep && isWorkspaceStepDirectory(reportedStep)) {
          const manifest = event.manifest_path
          const directory = manifest ? dirname(dirname(dirname(manifest))) : undefined
          const validPath =
            directory &&
            isWorkspaceStepDirectory(basename(directory)) &&
            manifest ===
              join(
                workspacePath,
                basename(directory),
                'output',
                'geometry',
                'geometry.manifest',
              )
          if (
            (!manifest || validPath) &&
            (!chipViewerStepsMatch(
              state.step,
              reportedStep,
              session.result.workspaceStepDirectory,
            ) ||
              (manifest && manifest !== session.result.geometryManifestPath))
          ) {
            this.publishClosed(state)
            state.step = reportedStep
            session.needsSnapshotResolution = !manifest
            if (manifest && directory) {
              state.stepDirectory = basename(directory)
              session.result = {
                ...session.result,
                geometryManifestPath: manifest,
                workspaceStepDirectory: directory,
                macroStaging:
                  manifest === session.launchResult.geometryManifestPath
                    ? session.launchResult.macroStaging
                    : undefined,
              }
            }
            session.selection = undefined
          }
        }
        Object.assign(state, {
          editDomain: event.edit_domain ?? event.editDomain ?? state.editDomain,
          theme: event.theme,
          dirty: event.dirty,
          busy: event.busy,
          snapshotUpdating: event.snapshot_updating,
          snapshotEpoch: event.snapshot_epoch,
        })
        for (const listener of session.stateListeners) listener()
        if (!session.switchingStep) this.publish(state)
      },
      onSelectionChanged: (event) => {
        if (!state.open) return
        const switching = session.switchingStep
        if (switching && state.snapshotEpoch <= switching.previousEpoch) return
        session.selection = {
          workspacePath,
          step: switching?.step ?? state.step,
          stepDirectory: switching?.stepDirectory ?? state.stepDirectory,
          mode,
          bbox: event.bbox,
          shapeId: event.shape_id,
          layerId: event.layer_id,
          ...(event.mask !== undefined && { mask: event.mask }),
          layerName: event.layer_name,
          instanceName: event.instance_name,
          netName: event.net_name,
          pinName: event.pin_name,
          ownerType: event.owner_type,
          masterName: event.master_name,
          cellKind: event.cell_kind,
        }
        this.publishSelection(session)
      },
      onResumeFlow: (event) => {
        if (!state.open || mode !== 'edit') return
        this.options.onResumeFlow?.({
          workspacePath,
          step: event.step ?? state.step,
        })
      },
      onClosing: disconnected,
      onDisconnect: disconnected,
    })
    const session: ViewerSession = {
      server,
      status: 'launching',
      state,
      workspacePath,
      result,
      launchResult: result,
      launchStep: request.step,
      desiredTheme: state.theme,
      sidecars: new ViewerSidecars(paths),
      stateListeners: new Set(),
    }
    this.sessions.add(session)
    if (state.editOpen) this.publish(state)
    const release = () => {
      if (!this.sessions.delete(session)) return
      session.status = 'disconnected'
      state.open = false
      server.close()
      for (const listener of session.stateListeners) listener()
      void session.sidecars.dispose().catch(() => undefined)
      this.publishClosed(state)
    }
    try {
      const port = await server.listen()
      if (this.disposed) throw new Error('Chip Viewer is shutting down.')
      this.options.onRegistered?.(session)
      return {
        args: ['--ipc-port', String(port), '--theme', session.desiredTheme],
        ready: server.ready,
        token: server.token,
        release,
      }
    } catch (error) {
      release()
      throw error
    }
  }

  hasProcess(
    workspacePath: string,
    step: string,
    expectedStepDirectory?: string,
  ): boolean {
    const expectedDir = expectedStepDirectory?.trim().toLowerCase()
    return [...this.sessions].some(
      (session) =>
        session.workspacePath === workspacePath &&
        chipViewerStepsMatch(
          session.state.step,
          step,
          session.result.workspaceStepDirectory,
        ) &&
        (expectedDir === undefined ||
          basename(session.result.workspaceStepDirectory).trim().toLowerCase() ===
            expectedDir),
    )
  }

  clearWireDirty(workspacePath: string, commandDirectory: string): void {
    const session = this.forWorkspace(workspacePath).find(
      (entry) => entry.launchResult.editCommandDirectory === commandDirectory,
    )
    if (session?.state.dirty) {
      session.state.dirty = false
      if (session.state.open) this.publish(session.state)
    }
  }

  currentEditTarget(
    workspacePath: string,
    editCommandDirectory: string,
  ): { step: string; manifest: string } | undefined {
    const session = this.forWorkspace(workspacePath).find(
      (entry) => entry.launchResult.editCommandDirectory === editCommandDirectory,
    )
    if (!session || session.switchingStep || session.needsSnapshotResolution)
      return undefined
    return { step: session.state.step, manifest: session.result.geometryManifestPath }
  }

  isEditSnapshotCurrent(
    workspacePath: string,
    step: string,
    editCommandDirectory: string,
  ): boolean {
    const session = this.forWorkspace(workspacePath).find(
      (entry) => entry.launchResult.editCommandDirectory === editCommandDirectory,
    )
    return (
      !session ||
      (!session.switchingStep &&
        !session.needsSnapshotResolution &&
        chipViewerStepsMatch(
          session.state.step,
          step,
          session.result.workspaceStepDirectory,
        ) &&
        session.result.geometryManifestPath === session.launchResult.geometryManifestPath)
    )
  }

  hasDirtyProcess(workspacePath: string): boolean {
    return this.forWorkspace(workspacePath).some((session) => session.state.dirty)
  }

  hasEditProcess(workspacePath: string): boolean {
    return [...this.sessions].some(
      (session) =>
        session.workspacePath === workspacePath && session.state.mode === 'edit',
    )
  }

  status(workspacePath: string, step?: string, expectedStepDirectory?: string) {
    const expectedDir = expectedStepDirectory?.trim().toLowerCase()
    const sessions = this.forWorkspace(workspacePath).filter(
      (session) =>
        (step === undefined ||
          chipViewerStepsMatch(
            session.state.step,
            step,
            session.result.workspaceStepDirectory,
          )) &&
        (expectedDir === undefined ||
          basename(session.result.workspaceStepDirectory).trim().toLowerCase() ===
            expectedDir),
    )
    const session =
      sessions.find((session) => session.state.open && session.state.dirty) ??
      sessions.find((session) => session.state.open && session.state.mode === 'edit') ??
      sessions.find((session) => session.state.open) ??
      sessions.find((session) => session.state.mode === 'edit')
    return {
      state:
        session &&
        this.withProtection(
          session.state.open ? session.state : closedState(session.state),
        ),
      selection: session?.switchingStep ? undefined : session?.selection,
    }
  }

  savingChanged(workspacePath: string, step: string): void {
    const editor = this.find(workspacePath, 'edit', step)
    if (editor?.state.open) {
      this.publish(editor.state)
      return
    }
    this.publish({
      workspacePath,
      step,
      mode: 'edit',
      theme: this.theme,
      open: false,
      dirty: false,
      busy: false,
      saving: false,
      editOpen: false,
      snapshotUpdating: false,
      snapshotEpoch: 0,
    })
  }

  forWorkspace(workspacePath: string): ViewerSession[] {
    return [...this.sessions].filter((session) => session.workspacePath === workspacePath)
  }

  findAll(
    workspacePath: string,
    mode: ChipViewerIpcMode,
    step?: string,
    expectedStepDirectory?: string,
  ): ViewerSession[] {
    const expectedDir = expectedStepDirectory?.trim().toLowerCase()
    return this.forWorkspace(workspacePath).filter(
      (session) =>
        session.state.mode === mode &&
        (mode !== 'edit' ||
          session.state.editDomain === 'pdn' ||
          session.state.editDomain === 'routing' ||
          (chipViewerStepsMatch(
            session.launchStep,
            session.state.step,
            session.launchResult.workspaceStepDirectory,
          ) &&
            session.launchResult.geometryManifestPath ===
              session.result.geometryManifestPath)) &&
        (step === undefined ||
          chipViewerStepsMatch(
            session.state.step,
            step,
            session.result.workspaceStepDirectory,
          )) &&
        (expectedDir === undefined ||
          basename(session.result.workspaceStepDirectory).trim().toLowerCase() ===
            expectedDir),
    )
  }

  find(
    workspacePath: string,
    mode: ChipViewerIpcMode,
    step?: string,
    expectedStepDirectory?: string,
  ) {
    return this.findAll(workspacePath, mode, step, expectedStepDirectory)[0]
  }

  async waitForConnection(session: ViewerSession): Promise<void> {
    if (session.status === 'launching') {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          session.server.ready,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, CONNECTION_TIMEOUT_MS)
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
    }
    if (session.status !== 'connected' || !session.server.connected)
      throw new Error(
        'Chip Viewer is open but could not connect to Studio. Close its window before opening it again.',
      )
  }

  publish(state: ChipViewerStateEvent): void {
    this.options.onState(this.withProtection(state))
  }

  publishClosed(state: ChipViewerStateEvent): void {
    this.publish(closedState(state))
  }

  publishSelection(session: ViewerSession): void {
    if (session.selection && !session.switchingStep)
      this.options.onSelection(session.selection)
  }

  private withProtection(state: ChipViewerStateEvent): ChipViewerStateEvent {
    return {
      ...state,
      saving: this.options.isSaving(state.workspacePath),
      editOpen: this.hasEditProcess(state.workspacePath),
    }
  }

  async setTheme(theme: ChipViewerTheme): Promise<void> {
    this.theme = theme
    await Promise.allSettled(
      [...this.sessions].map(async (session) => {
        session.desiredTheme = theme
        if (session.server.connected)
          await session.server.sendCommand(
            { type: 'set_theme', theme },
            CONNECTION_TIMEOUT_MS,
          )
      }),
    )
  }

  close(): void {
    this.disposed = true
    for (const session of this.sessions) session.server.close()
  }

  async disposeSidecars(): Promise<void> {
    await Promise.allSettled(
      [...this.sessions].map((session) => session.sidecars.dispose()),
    )
  }
}
