import { isWorkspaceStepDirectory } from '../workspaceStepDirectory'
import type {
  ChipViewerIpcMode,
  ChipViewerOpenRequest,
  ChipViewerOpenResult,
  ChipViewerResumeFlowEvent,
  ChipViewerSelectionEvent,
  ChipViewerStateEvent,
  ChipViewerTheme,
} from '@ecos-studio/shared'
import { eccFlowStepKey } from '@ecos-studio/shared'
import { ChipViewerIpcServer, type ViewerCallbacks } from './chipViewerIpcServer'

export const CONNECTION_TIMEOUT_MS = 10_000
export type ViewerServerFactory = (callbacks: ViewerCallbacks) => ChipViewerIpcServer

export interface ViewerSession {
  server: ChipViewerIpcServer
  workspacePath: string
  status: 'launching' | 'connected' | 'disconnected'
  state: ChipViewerStateEvent
  result: ChipViewerOpenResult
  needsSnapshotResolution?: boolean
  stale?: boolean
  // Native also sets snapshotUpdating locally while closing for Resume Flow.
  // Only a freeze initiated by Studio invalidates the editor on disconnect.
  studioFreeze?: boolean
  multiFile: boolean
  selection?: ChipViewerSelectionEvent
  switchingStep?: { step: string; previousEpoch: number }
  desiredTheme: ChipViewerTheme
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
    multiFile: boolean,
  ) {
    if (this.disposed) throw new Error('Chip Viewer is shutting down.')
    const workspacePath = request.projectPath
    const state: ChipViewerStateEvent = {
      workspacePath,
      step: request.step,
      editDomain: request.editDomain,
      mode,
      open: false,
      theme: request.theme ?? this.theme,
      dirty: false,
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
      if (state.mode === 'edit' && session.studioFreeze) session.stale = true
      state.open = false
      session.selection = undefined
      for (const listener of session.stateListeners) listener()
      this.publishClosed(state)
    }
    let resume = false
    let closing = false
    const server = createServer({
      onHello: (hello) => {
        if (hello.mode !== mode) {
          server.close()
          return
        }
        session.capabilities = hello.capabilities
        session.status = 'connected'
        state.open = true
        state.theme = hello.theme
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
        if (!state.open) return
        if (
          event.mode !== mode ||
          (mode === 'view' &&
            (event.dirty || (event.edit_domain ?? event.editDomain ?? 'none') !== 'none'))
        ) {
          resume = false
          server.close()
          return
        }
        // Only Studio may retarget the command bridge. An edit process
        // must stay bound to its launch snapshot and domain until it exits.
        if (
          mode === 'edit' &&
          (event.step !== request.step ||
            event.manifest_path !== result.geometryManifestPath ||
            (event.edit_domain ?? event.editDomain) !== request.editDomain)
        ) {
          server.close()
          return
        }
        if (event.snapshot_epoch < state.snapshotEpoch) return
        // A read-only viewer can navigate on its own. Track its step for
        // cross-probing, but resolve paths in Studio before reusing the window.
        if (
          mode === 'view' &&
          !session.switchingStep &&
          isWorkspaceStepDirectory(event.step) &&
          eccFlowStepKey(event.step) !== eccFlowStepKey(state.step)
        ) {
          this.publishClosed(state)
          state.step = event.step
          session.needsSnapshotResolution = true
          session.selection = undefined
        }
        if (event.dirty || event.busy || event.snapshot_epoch !== state.snapshotEpoch)
          resume = false
        if (event.snapshot_epoch !== state.snapshotEpoch) session.selection = undefined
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
        if (
          state.open &&
          mode === 'edit' &&
          event.step === request.step &&
          state.snapshotEpoch > 0 &&
          !session.studioFreeze &&
          !state.snapshotUpdating &&
          !state.dirty &&
          !state.busy &&
          !this.options.isSaving(workspacePath)
        )
          resume = true
      },
      onClosing: () => {
        closing = true
        disconnected()
      },
      onDisconnect: disconnected,
    })
    const session: ViewerSession = {
      server,
      status: 'launching',
      state,
      workspacePath,
      result,
      desiredTheme: state.theme,
      multiFile,
      stateListeners: new Set(),
    }
    this.sessions.add(session)
    if (state.editOpen) this.publish(state)
    const release = (success = false) => {
      if (!this.sessions.delete(session)) return
      session.status = 'disconnected'
      state.open = false
      server.close()
      for (const listener of session.stateListeners) listener()
      this.publishClosed(state)
      if (
        success &&
        resume &&
        closing &&
        !session.stale &&
        !state.busy &&
        !state.dirty &&
        !this.disposed &&
        !this.options.isSaving(workspacePath)
      )
        this.options.onResumeFlow?.({ workspacePath, step: request.step })
    }
    try {
      const port = await server.listen()
      if (this.disposed) throw new Error('Chip Viewer is shutting down.')
      this.options.onRegistered?.(session)
      return {
        args: [
          '--ipc-port',
          String(port),
          '--theme',
          session.desiredTheme,
          '--studio-step',
          request.step,
          '--studio-domain',
          request.editDomain ?? 'none',
        ],
        ready: server.ready,
        token: server.token,
        release,
      }
    } catch (error) {
      release()
      throw error
    }
  }

  hasProcess(workspacePath: string, step: string): boolean {
    return [...this.sessions].some(
      (session) =>
        session.workspacePath === workspacePath &&
        eccFlowStepKey(session.state.step) === eccFlowStepKey(step),
    )
  }

  blocksPublication(workspacePath: string, directory: string): boolean {
    return this.forWorkspace(workspacePath).some(
      (session) =>
        session.result.editCommandDirectory === directory &&
        (session.stale || session.studioFreeze),
    )
  }

  blocksRun(workspacePath: string): boolean {
    // Hold the lock through startup or loss of authentication, even if the
    // socket closed while the native process still owns its file bridge.
    return this.forWorkspace(workspacePath).some((session) => {
      const { state, server, capabilities } = session
      return (
        state.mode === 'edit' &&
        (!server.connected ||
          !state.open ||
          state.snapshotEpoch === 0 ||
          state.dirty ||
          state.busy ||
          session.stale ||
          session.multiFile ||
          !capabilities?.includes('notify_snapshot_updating') ||
          !capabilities.includes('reload_snapshot') ||
          !capabilities.includes('clear_snapshot_updating'))
      )
    })
  }

  hasEditProcess(workspacePath: string): boolean {
    return [...this.sessions].some(
      (session) =>
        session.workspacePath === workspacePath && session.state.mode === 'edit',
    )
  }

  status(workspacePath: string, step?: string) {
    const sessions = this.forWorkspace(workspacePath).filter(
      (session) =>
        step === undefined || eccFlowStepKey(session.state.step) === eccFlowStepKey(step),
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

  find(workspacePath: string, mode: ChipViewerIpcMode, step?: string) {
    return this.forWorkspace(workspacePath).find(
      (session) =>
        session.state.mode === mode &&
        (step === undefined ||
          eccFlowStepKey(session.state.step) === eccFlowStepKey(step)),
    )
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
}
