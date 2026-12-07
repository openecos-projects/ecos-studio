import type { FSWatcher } from 'node:fs'
import { lstat, rm } from 'node:fs/promises'
import { dirname, extname, join, resolve } from 'node:path'
import type {
  ChipViewerCaptureViewportResult,
  ChipViewerVisualFocusTargetKind,
  ChipViewerVisualFocusTargetResult,
  ChipViewerOverlayKind,
  ChipViewerSetOverlayResult,
} from '@ecos-studio/shared'

export const overlayKinds = [
  'congestion',
  'rudy',
  'density',
  'power',
  'ir_drop',
  'none',
] satisfies ChipViewerOverlayKind[]

export const visualFocusTargetKinds = [
  'net',
  'instance',
  'pin',
  'shape',
  'bbox',
  'drc',
  'antenna',
  'timing',
  'lvs',
  'clock_tree',
] satisfies ChipViewerVisualFocusTargetKind[]

export function isCaptureDimension(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value >= 64 && value <= 8192
  )
}

export class ChipViewerVisualIpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ChipViewerVisualIpcError'
  }
}

export interface VisualIpcSession {
  sessionId: string
  commandDir: string
  resultDir: string
  captureDir: string
  nextSeq: number
  closed: AbortController
}

interface VisualIpcIo {
  readTextFile(path: string): Promise<string>
  writeTextFile(path: string, content: string): Promise<void>
  renameFile(from: string, to: string): Promise<void>
  watchDirectory(
    path: string,
    listener: (filename: string) => void,
  ): Pick<FSWatcher, 'close'> & Partial<Pick<FSWatcher, 'on'>>
}

type VisualCommand =
  | {
      cmd: 'set_overlay'
      kind: ChipViewerOverlayKind
      layer?: string
      focus_peak: boolean
    }
  | {
      cmd: 'focus_target'
      kind: ChipViewerVisualFocusTargetKind
      target: string
      zoom_padding?: number
    }
  | {
      cmd: 'capture_viewport'
      output_path: string
      width?: number
      height?: number
      canvas_only?: boolean
    }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalidResult(message = 'Chip Viewer returned an invalid visual IPC result.') {
  return new ChipViewerVisualIpcError('INVALID_RESULT', message)
}

function readReply(content: string, id: string): Record<string, unknown> {
  let reply: unknown
  try {
    reply = JSON.parse(content)
  } catch {
    throw invalidResult()
  }
  if (!isRecord(reply) || reply.id !== id || typeof reply.ok !== 'boolean') {
    throw invalidResult()
  }
  if (!reply.ok) {
    const { error } = reply
    if (
      isRecord(error) &&
      typeof error.code === 'string' &&
      typeof error.message === 'string'
    ) {
      throw new ChipViewerVisualIpcError(error.code, error.message)
    }
    throw invalidResult()
  }
  if (!isRecord(reply.data)) throw invalidResult()
  return reply.data
}

function waitForReply(
  io: VisualIpcIo,
  resultPath: string,
  resultName: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<string> {
  return new Promise((done, fail) => {
    let reading = false
    let finished = false
    let watcher: ReturnType<VisualIpcIo['watchDirectory']> | undefined
    const finish = (error: unknown, content?: string) => {
      if (finished) return
      finished = true
      clearInterval(poll)
      clearTimeout(timeout)
      watcher?.close()
      signal.removeEventListener('abort', onClose)
      if (content !== undefined) done(content)
      else fail(error)
    }
    const onClose = () => finish(signal.reason)
    const check = async () => {
      if (finished || reading) return
      reading = true
      try {
        finish(undefined, await io.readTextFile(resultPath))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') finish(error)
      } finally {
        reading = false
      }
    }
    const poll = setInterval(() => void check(), 100)
    const timeout = setTimeout(
      () =>
        finish(
          new ChipViewerVisualIpcError('TIMEOUT', 'Chip Viewer did not reply in time.'),
        ),
      timeoutMs,
    )
    signal.addEventListener('abort', onClose, { once: true })
    if (signal.aborted) {
      onClose()
      return
    }
    try {
      watcher = io.watchDirectory(dirname(resultPath), (filename) => {
        if (!filename || filename === resultName) void check()
      })
      watcher.on?.('error', () => {
        watcher?.close()
        watcher = undefined
      })
    } catch {
      // Polling also covers filesystems without reliable directory notifications.
    }
    void check()
  })
}

export async function sendVisualCommand(
  io: VisualIpcIo,
  session: VisualIpcSession,
  command: VisualCommand,
): Promise<Record<string, unknown>> {
  const signal = session.closed.signal
  signal.throwIfAborted()
  const id = `${session.sessionId}-${session.nextSeq++}`
  const commandPath = join(session.commandDir, `cmd-${id}.json`)
  const temporaryPath = `${commandPath}.tmp`
  const resultName = `res-${id}.json`
  const resultPath = join(session.resultDir, resultName)
  try {
    await io.writeTextFile(temporaryPath, JSON.stringify({ id, command }))
    signal.throwIfAborted()
    await io.renameFile(temporaryPath, commandPath)
    const content = await waitForReply(
      io,
      resultPath,
      resultName,
      signal,
      command.cmd === 'capture_viewport' ? 15_000 : 10_000,
    )
    await rm(resultPath, { force: true })
    return readReply(content, id)
  } catch (error) {
    await Promise.allSettled([
      rm(temporaryPath, { force: true }),
      rm(commandPath, { force: true }),
    ])
    throw error
  }
}

export async function resolveCapturePath(
  captureDir: string,
  outputPath: string,
  assertContained: (path: string) => Promise<void>,
): Promise<string> {
  if (
    !outputPath.trim() ||
    outputPath.includes('\0') ||
    outputPath.split(/[\\/]/).includes('..') ||
    extname(outputPath).toLowerCase() !== '.png'
  ) {
    throw new Error('Chip Viewer capture requires a PNG path without parent traversal.')
  }
  const path = resolve(captureDir, outputPath)
  await assertContained(path)
  const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (entry && !entry.isFile()) {
    throw new Error('Chip Viewer capture target must be a regular file.')
  }
  return path
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function tuple(value: unknown, length: number): boolean {
  return Array.isArray(value) && value.length === length && value.every(finite)
}

export function readOverlayResult(
  data: Record<string, unknown>,
  kind: ChipViewerOverlayKind,
): ChipViewerSetOverlayResult {
  if (typeof data.active !== 'boolean' || data.kind !== kind) throw invalidResult()
  return {
    active: data.active,
    kind,
    ...(typeof data.label === 'string' ? { label: data.label } : {}),
    ...(tuple(data.peak_cell, 2) ? { peakCell: data.peak_cell as [number, number] } : {}),
    ...(finite(data.peak_value) ? { peakValue: data.peak_value } : {}),
    ...(tuple(data.peak_bbox, 4)
      ? { peakBbox: data.peak_bbox as [number, number, number, number] }
      : {}),
  }
}

export function readFocusResult(
  data: Record<string, unknown>,
  kind: ChipViewerVisualFocusTargetKind,
): ChipViewerVisualFocusTargetResult {
  if (typeof data.focused !== 'boolean' || data.kind !== kind) throw invalidResult()
  return {
    focused: data.focused,
    kind,
    ...(typeof data.target === 'string' ? { target: data.target } : {}),
    ...(typeof data.reason === 'string' ? { reason: data.reason } : {}),
    ...(typeof data.message === 'string' ? { message: data.message } : {}),
    ...(finite(data.group_count) ? { groupCount: data.group_count } : {}),
    ...(tuple(data.bbox, 4)
      ? { bbox: data.bbox as [number, number, number, number] }
      : {}),
  }
}

export function readCaptureResult(
  data: Record<string, unknown>,
): ChipViewerCaptureViewportResult {
  const { path, width, height } = data
  if (
    typeof path !== 'string' ||
    !path ||
    !finite(width) ||
    !Number.isInteger(width) ||
    width < 1 ||
    !finite(height) ||
    !Number.isInteger(height) ||
    height < 1
  )
    throw invalidResult()
  return { path, width, height }
}
