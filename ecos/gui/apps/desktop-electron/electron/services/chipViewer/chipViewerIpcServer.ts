import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type Server } from 'node:net'
import type { Duplex } from 'node:stream'
import type {
  ChipViewerCommand,
  ChipViewerEditEvent,
  ChipViewerHello,
  ChipViewerWireSelection,
  ChipViewerWireState,
} from '@ecos-studio/shared'

export const MAX_IPC_LINE_BYTES = 4 * 1024 * 1024
const AUTH_TIMEOUT_MS = 1500
const utf8 = new TextDecoder('utf-8', { fatal: true })

export interface ViewerCallbacks {
  onEdit?(event: ChipViewerEditEvent): void
  onHello(event: ChipViewerHello): void
  onStateChanged(event: ChipViewerWireState): void
  onSelectionChanged(event: ChipViewerWireSelection): void
  onResumeFlow?(event: { step?: string | null }): void
  onClosing(): void
  onDisconnect(): void
}

function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
}

function safeUnsignedInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function parseWireValue(
  key: string,
  value: unknown,
  context?: { source?: string },
): unknown {
  if (
    (key === 'shape_id' || key === 'snapshot_epoch' || key === 'revision') &&
    typeof value === 'number' &&
    (!safeUnsignedInteger(value) ||
      (context?.source !== undefined && !/^\d+$/.test(context.source)))
  ) {
    // Rust emits decimal unsigned integer tokens. Checking the original token
    // also catches fractional numbers rounded to an integer by JSON.parse.
    throw new Error('Invalid Chip Viewer integer.')
  }
  return value
}

function nullableString(value: unknown): boolean {
  return value === null || typeof value === 'string'
}

function validState(
  value: Record<string, unknown>,
): value is Record<string, unknown> & ChipViewerWireState {
  return (
    (value.mode === 'view' || value.mode === 'edit') &&
    [value.edit_domain, value.editDomain].every(
      (domain) =>
        domain === undefined ||
        domain === 'none' ||
        domain === 'macro' ||
        domain === 'pdn' ||
        domain === 'routing',
    ) &&
    (value.theme === 'dark' || value.theme === 'light') &&
    [value.step, value.manifest_path].every(
      (v) => v === undefined || nullableString(v),
    ) &&
    typeof value.dirty === 'boolean' &&
    typeof value.busy === 'boolean' &&
    typeof value.snapshot_updating === 'boolean' &&
    safeUnsignedInteger(value.snapshot_epoch) &&
    (value.revision === undefined || safeUnsignedInteger(value.revision))
  )
}

function validBounds(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length === 4 &&
    Array.from(value).every(
      (part) => integer(part) && part >= -2147483648 && part <= 2147483647,
    )
  )
}

function validMutation(command: ChipViewerCommand): boolean {
  if (command.type !== 'move_shape' && command.type !== 'discard_edits') return true
  return (
    safeUnsignedInteger(command.expected_epoch) &&
    safeUnsignedInteger(command.expected_version) &&
    (command.type === 'discard_edits' ||
      (safeUnsignedInteger(command.shape_id) &&
        typeof command.instance_name === 'string' &&
        command.instance_name.length > 0 &&
        validBounds(command.requested_bbox)))
  )
}

function validSelection(
  value: Record<string, unknown>,
): value is Record<string, unknown> & ChipViewerWireSelection {
  return (
    [value.master_name, value.cell_kind, value.owner_type].every(
      (v) => v === undefined || nullableString(v),
    ) &&
    (value.shape_id === null || safeUnsignedInteger(value.shape_id)) &&
    (value.layer_id === null ||
      (integer(value.layer_id) && value.layer_id >= 0 && value.layer_id <= 65535)) &&
    (value.mask === undefined ||
      (integer(value.mask) && value.mask >= -2147483648 && value.mask <= 2147483647)) &&
    [value.layer_name, value.instance_name, value.net_name, value.pin_name].every(
      nullableString,
    ) &&
    (value.bbox === null || validBounds(value.bbox))
  )
}

interface PendingCommand {
  finish(error?: Error): void
}

export class ChipViewerIpcServer {
  readonly token = randomBytes(24).toString('hex')
  readonly ready: Promise<boolean>
  private settleReady!: (ready: boolean) => void
  private readonly sockets = new Set<Duplex>()
  private readonly pending = new Map<string, PendingCommand>()
  private active?: Duplex
  private authenticated = false
  private closed = false
  private closingReported = false

  constructor(
    private readonly callbacks: ViewerCallbacks,
    private readonly server: Server = createServer(),
  ) {
    this.ready = new Promise((resolve) => {
      this.settleReady = resolve
    })
    server.on('connection', (socket: Duplex) => this.accept(socket))
    server.on('error', () => this.close())
  }

  get connected(): boolean {
    return this.active !== undefined && !this.active.destroyed && !this.closingReported
  }

  listen(): Promise<number> {
    return new Promise((resolve, reject) => {
      if (this.closed) {
        reject(new Error('Chip Viewer IPC is closed.'))
        return
      }
      const cleanup = () => {
        this.server.off('error', failed)
        this.server.off('close', closed)
        this.server.off('listening', listening)
      }
      const failed = (error: Error) => {
        cleanup()
        reject(error)
      }
      const closed = () => failed(new Error('Chip Viewer IPC closed before listening.'))
      const listening = () => {
        cleanup()
        const address = this.server.address()
        if (!address || typeof address === 'string') {
          this.close()
          reject(new Error('Chip Viewer IPC has no TCP address.'))
          return
        }
        this.server.unref()
        resolve(address.port)
      }
      this.server.once('error', failed)
      this.server.once('close', closed)
      this.server.once('listening', listening)
      this.server.listen(0, '127.0.0.1')
    })
  }

  sendCommand(command: ChipViewerCommand, timeoutMs = 5000): Promise<void> {
    const socket = this.active
    if (!socket || !this.connected)
      return Promise.reject(new Error('Chip Viewer IPC is disconnected.'))
    if (!validMutation(command))
      return Promise.reject(new Error('Invalid native edit command.'))
    return new Promise((resolve, reject) => {
      const requestId = randomUUID()
      const payload = JSON.stringify({ ...command, request_id: requestId })
      if (Buffer.byteLength(payload) > MAX_IPC_LINE_BYTES) {
        reject(new Error('Chip Viewer command exceeds the IPC line limit.'))
        return
      }
      const finish = (error?: Error) => {
        if (!this.pending.delete(requestId)) return
        clearTimeout(timer)
        if (error) reject(error)
        else resolve()
      }
      const timer = setTimeout(
        () => finish(new Error(`Chip Viewer command timed out: ${command.type}`)),
        timeoutMs,
      )
      this.pending.set(requestId, { finish })
      try {
        socket.write(payload + '\n', (error) => {
          if (error) finish(error)
        })
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.settleReady(false)
    this.server.close()
    for (const socket of this.sockets) socket.destroy()
    if (this.active) this.disconnect(this.active)
  }

  private accept(socket: Duplex): void {
    if (this.closed || this.authenticated) {
      socket.destroy()
      return
    }
    // Once accepted, the viewer may outlive the Electron window that started it.
    if ('unref' in socket && typeof socket.unref === 'function') socket.unref()
    this.sockets.add(socket)
    const authTimer = setTimeout(() => socket.destroy(), AUTH_TIMEOUT_MS)
    authTimer.unref()
    let buffer = Buffer.alloc(0)
    let size = 0
    socket.on('error', () => socket.destroy())
    socket.on('end', () => socket.destroy())
    socket.once('close', () => {
      clearTimeout(authTimer)
      this.sockets.delete(socket)
      this.disconnect(socket)
    })
    socket.on('data', (chunk: Buffer) => {
      let offset = 0
      while (offset < chunk.length && !socket.destroyed) {
        const newline = chunk.indexOf(10, offset)
        const end = newline < 0 ? chunk.length : newline
        const needed = size + end - offset
        const lastByte = end > offset ? chunk[end - 1] : buffer[size - 1]
        // CR belongs to the delimiter when the peer uses CRLF.
        if (needed > MAX_IPC_LINE_BYTES + (lastByte === 13 ? 1 : 0)) {
          socket.destroy()
          return
        }
        const complete = newline >= 0
        let frame = chunk.subarray(offset, end)
        if (size > 0 || !complete) {
          if (needed > buffer.length) {
            const enlarged = Buffer.allocUnsafe(
              Math.min(MAX_IPC_LINE_BYTES + 1, Math.max(needed, buffer.length * 2, 256)),
            )
            buffer.copy(enlarged, 0, 0, size)
            buffer = enlarged
          }
          chunk.copy(buffer, size, offset, end)
          size = needed
          if (!complete) return
          frame = buffer.subarray(0, size)
          size = 0
          if (buffer.length > 64 * 1024) buffer = Buffer.alloc(0)
        }
        if (
          !this.receive(
            socket,
            frame[frame.length - 1] === 13 ? frame.subarray(0, -1) : frame,
          )
        ) {
          socket.destroy()
          return
        }
        if (this.active === socket) clearTimeout(authTimer)
        offset = newline + 1
      }
    })
  }

  private receive(socket: Duplex, frame: Buffer): boolean {
    let parsed: unknown
    try {
      parsed = JSON.parse(utf8.decode(frame), parseWireValue)
    } catch {
      return false
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
    const event = parsed as Record<string, unknown>
    if (this.active !== socket) {
      if (this.authenticated || !this.isHello(event)) return false
      this.authenticated = true
      this.active = socket
      for (const other of this.sockets) if (other !== socket) other.destroy()
      this.callbacks.onHello(event)
      if (this.connected) this.settleReady(true)
      return true
    }
    switch (event.type) {
      case 'edit_command':
      case 'edit_control': {
        const payload = event.type === 'edit_command' ? event.command : event.request
        if (
          !payload ||
          typeof payload !== 'object' ||
          Array.isArray(payload) ||
          !this.callbacks.onEdit
        )
          return false
        const record = payload as Record<string, unknown>
        const wireControl = event.type === 'edit_control' && record.edit_kind === 'wire'
        if (
          !safeUnsignedInteger(record.command_id) &&
          !(
            wireControl &&
            typeof record.command_id === 'string' &&
            /^[a-zA-Z0-9_-]{1,128}$/.test(record.command_id)
          )
        )
          return false
        if (
          event.type === 'edit_control' &&
          record.action !== 'save' &&
          record.action !== 'discard' &&
          !(wireControl && record.action === 'verify')
        )
          return false
        this.callbacks.onEdit(
          event.type === 'edit_command'
            ? { type: event.type, command: record }
            : { type: event.type, request: record },
        )
        return true
      }
      case 'state_changed':
        if (!validState(event)) return false
        this.callbacks.onStateChanged(event)
        return true
      case 'selection_changed':
        if (!validSelection(event)) return false
        this.callbacks.onSelectionChanged(event)
        return true
      case 'command_ack':
        if (
          typeof event.request_id !== 'string' ||
          typeof event.ok !== 'boolean' ||
          !nullableString(event.error)
        )
          return false
        this.pending
          .get(event.request_id)
          ?.finish(
            event.ok && event.error === null
              ? undefined
              : new Error(
                  typeof event.error === 'string'
                    ? event.error
                    : 'Chip Viewer rejected the command.',
                ),
          )
        return true
      case 'resume_flow':
        if (event.step !== undefined && !nullableString(event.step)) return false
        this.callbacks.onResumeFlow?.({
          step: (event.step as string | null | undefined) ?? null,
        })
        return true
      case 'closing':
        this.closingReported = true
        this.callbacks.onClosing()
        return false
      default:
        return false
    }
  }

  private isHello(
    event: Record<string, unknown>,
  ): event is Record<string, unknown> & ChipViewerHello {
    if (
      event.type !== 'hello' ||
      event.protocol_version !== 1 ||
      typeof event.token !== 'string' ||
      !integer(event.pid) ||
      event.pid < 0 ||
      event.pid > 0xffff_ffff ||
      (event.mode !== 'view' && event.mode !== 'edit') ||
      (event.theme !== 'dark' && event.theme !== 'light') ||
      !Array.isArray(event.capabilities) ||
      !event.capabilities.every((capability) => typeof capability === 'string')
    )
      return false
    const expected = Buffer.from(this.token, 'utf8')
    const received = Buffer.from(event.token, 'utf8')
    return received.length === expected.length && timingSafeEqual(expected, received)
  }

  private disconnect(socket: Duplex): void {
    if (socket !== this.active) return
    this.active = undefined
    for (const command of this.pending.values())
      command.finish(new Error('Chip Viewer IPC disconnected.'))
    this.close()
    this.callbacks.onDisconnect()
  }
}
