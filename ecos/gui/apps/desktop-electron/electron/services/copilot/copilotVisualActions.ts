import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { CopilotVisualAction, DesktopApi } from '@ecos-studio/shared'
import {
  visualFocusTargetKinds,
  isCaptureDimension,
  overlayKinds,
} from '../chipViewerVisualIpc'
import { abortable, object, type CopilotTurn } from './copilotRuntime'

export const visualToolNames = [
  'chip_viewer_set_overlay',
  'chip_viewer_focus_target',
  'chip_viewer_capture_viewport',
] as const

export const visualTools = [
  {
    name: visualToolNames[0],
    description: 'Show a physical design overlay in Chip Viewer.',
    inputSchema: {
      type: 'object',
      properties: {
        step: { type: 'string' },
        kind: { enum: overlayKinds },
        layer: { type: 'string' },
        focusPeak: { type: 'boolean' },
      },
      required: ['kind'],
      additionalProperties: false,
    },
  },
  {
    name: visualToolNames[1],
    description: 'Focus a physical design object or violation in Chip Viewer.',
    inputSchema: {
      type: 'object',
      properties: {
        step: { type: 'string' },
        kind: { enum: visualFocusTargetKinds },
        target: { type: 'string' },
        zoomPadding: { type: 'number' },
      },
      required: ['kind', 'target'],
      additionalProperties: false,
    },
  },
  {
    name: visualToolNames[2],
    description: 'Save a PNG of the current Chip Viewer viewport.',
    inputSchema: {
      type: 'object',
      properties: {
        step: { type: 'string' },
        width: { type: 'integer', minimum: 64, maximum: 8192 },
        height: { type: 'integer', minimum: 64, maximum: 8192 },
      },
      additionalProperties: false,
    },
  },
]

function nonempty(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length < 1024 &&
    Boolean(value.trim()) &&
    !/\p{Cc}/u.test(value)
  )
}

export function visualAction(
  name: string,
  value: unknown,
  activeStep?: string | null,
): CopilotVisualAction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Tool arguments must be a JSON object.')
  }
  const {
    step = activeStep,
    kind,
    layer,
    focusPeak,
    target,
    zoomPadding,
    width,
    height,
  } = object(value)
  if (typeof step !== 'string' || !/^[\w-]{1,64}$/.test(step)) {
    throw new Error('A valid Chip Viewer flow step is required.')
  }
  const id = randomUUID()
  if (name === visualToolNames[0]) {
    const overlay = overlayKinds.find((option) => option === kind)
    if (
      !overlay ||
      (layer !== undefined && !nonempty(layer)) ||
      (focusPeak !== undefined && typeof focusPeak !== 'boolean')
    ) {
      throw new Error('Invalid overlay arguments.')
    }
    return {
      id,
      step,
      kind: 'setOverlay',
      label: `Overlay · ${overlay}`,
      args: { kind: overlay, layer, focusPeak },
    }
  }
  if (name === visualToolNames[1]) {
    const focus = visualFocusTargetKinds.find((option) => option === kind)
    if (
      !focus ||
      !nonempty(target) ||
      (zoomPadding !== undefined &&
        (typeof zoomPadding !== 'number' || !Number.isFinite(zoomPadding)))
    ) {
      throw new Error('Invalid focus arguments.')
    }
    return {
      id,
      step,
      kind: 'focusTarget',
      label: `Focus · ${focus}`,
      args: { kind: focus, target, zoomPadding },
    }
  }
  if (
    name !== visualToolNames[2] ||
    (width !== undefined && !isCaptureDimension(width)) ||
    (height !== undefined && !isCaptureDimension(height))
  ) {
    throw new Error('Invalid capture arguments.')
  }
  return {
    id,
    step,
    kind: 'captureViewport',
    label: 'Capture viewport',
    args: { outputPath: `copilot-${Date.now()}-${step}-${id}.png`, width, height },
  }
}

export type CopilotViewer = Pick<
  DesktopApi['chipViewer'],
  'setOverlay' | 'visualFocusTarget' | 'captureViewport'
>

export async function executeVisualAction(
  viewer: CopilotViewer,
  action: CopilotVisualAction,
  turn: CopilotTurn,
): Promise<unknown> {
  turn.signal.throwIfAborted()
  const target = {
    projectPath: turn.context.workspacePath,
    step: action.step,
    mode: 'view' as const,
  }
  try {
    let result: unknown
    switch (action.kind) {
      case 'setOverlay':
        result = await viewer.setOverlay({ ...target, ...action.args })
        break
      case 'focusTarget':
        result = await viewer.visualFocusTarget({ ...target, ...action.args })
        break
      case 'captureViewport': {
        const capture = await viewer.captureViewport({ ...target, ...action.args })
        action.capturedPath = capture.path
        result = capture
      }
    }
    turn.signal.throwIfAborted()
    action.executed = true
    turn.emit({ type: 'visual.action', action })
    return result
  } catch (error) {
    turn.signal.throwIfAborted()
    if (object(error).code !== 'VIEWER_NOT_OPEN') throw error
    turn.emit({ type: 'visual.action', action: { ...action, needsViewerOpen: true } })
    return {
      code: 'VIEWER_NOT_OPEN',
      message:
        'The user can open Chip Viewer and apply the action from the Copilot drawer.',
    }
  }
}

const MAX_CAPTURE_BYTES = 4 * 1024 * 1024
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function isInside(root: string, path: string): boolean {
  const inner = relative(root, path)
  return (
    Boolean(inner) &&
    inner !== '..' &&
    !inner.startsWith(`..${sep}`) &&
    !isAbsolute(inner)
  )
}

export async function readCapturedViewportImage(
  workspacePath: string,
  path: string,
  expectedName?: string,
) {
  if (path.split(/[\\/]/).includes('..')) return null
  if (expectedName && basename(path) !== expectedName) return null
  try {
    const root = await realpath(workspacePath)
    const outputPath = await realpath(resolve(root, path))
    if (!isInside(root, outputPath)) return null
    // Reject special files and avoid following a replaced final symlink.
    const file = await open(
      outputPath,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    )
    try {
      if (
        process.platform === 'linux' &&
        !isInside(root, await realpath(`/proc/self/fd/${file.fd}`))
      )
        return null
      const stat = await file.stat()
      if (
        !stat.isFile() ||
        stat.size < PNG_SIGNATURE.length ||
        stat.size > MAX_CAPTURE_BYTES
      )
        return null
      const data = Buffer.alloc(stat.size + 1)
      let bytesRead = 0
      while (bytesRead < data.length) {
        const read = await file.read(data, bytesRead, data.length - bytesRead, bytesRead)
        if (!read.bytesRead) break
        bytesRead += read.bytesRead
      }
      if (
        bytesRead !== stat.size ||
        !data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
      )
        return null
      const base64 = data.subarray(0, bytesRead).toString('base64')
      return {
        base64,
        dataUrl: `data:image/png;base64,${base64}`,
        byteLength: bytesRead,
        outputPath,
      }
    } finally {
      await file.close()
    }
  } catch {
    return null
  }
}

export async function runVisualTool(
  viewer: CopilotViewer,
  name: string,
  args: unknown,
  turn: CopilotTurn,
) {
  const id = randomUUID()
  const started = Date.now()
  const signal = AbortSignal.any([turn.signal, AbortSignal.timeout(30_000)])
  turn.emit({ type: 'tool.call', id, name, args, source: 'chip-viewer' })
  let value: unknown
  let image: Awaited<ReturnType<typeof readCapturedViewportImage>> = null
  let isError = false
  try {
    if (
      (await abortable(
        turn.workspaceStillActive?.() ?? Promise.resolve(false),
        signal,
      )) === false
    )
      throw new Error('The active workspace changed before the tool call.')
    const action = visualAction(name, args, turn.request.activeStep)
    value = await abortable(
      executeVisualAction(viewer, action, { ...turn, signal }),
      signal,
    )
    if (action.kind === 'captureViewport' && action.capturedPath) {
      image = await abortable(
        readCapturedViewportImage(
          turn.context.workspacePath,
          action.capturedPath,
          action.args.outputPath,
        ),
        signal,
      )
      if (image) {
        const { width, height } = object(value)
        turn.emit({
          type: 'visual.capture',
          capture: {
            id: action.id,
            step: action.step,
            outputPath: image.outputPath,
            byteLength: image.byteLength,
            dataUrl: image.dataUrl,
            width: typeof width === 'number' ? width : undefined,
            height: typeof height === 'number' ? height : undefined,
          },
        })
      }
    }
    isError = object(value).code === 'VIEWER_NOT_OPEN'
  } catch (error) {
    turn.signal.throwIfAborted()
    isError = true
    value = {
      message: error instanceof Error ? error.message : 'Chip Viewer tool failed.',
    }
  }
  turn.emit({
    type: 'tool.result',
    id,
    ok: !isError,
    result: value,
    durationMs: Date.now() - started,
  })
  return { isError, value, image }
}

export function emitVisualHints(result: unknown, turn: CopilotTurn, depth = 0): void {
  if (depth > 2) return
  const data = object(result)
  const content = Array.isArray(result) ? result : data.content
  if (Array.isArray(content)) {
    for (const item of content.slice(0, 20)) {
      const text = object(item).text
      if (typeof text !== 'string') continue
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        continue
      }
      emitVisualHints(parsed, turn, depth + 1)
    }
  }
  const structured = object(data.structuredContent)
  const hints =
    structured['ecos-visual'] ??
    data['ecos-visual'] ??
    data.visualActions ??
    object(data._meta)['ecos-visual']
  const findings = structured.findings ?? data.findings
  const suggestions: unknown[] = Array.isArray(hints)
    ? hints.slice(0, 12)
    : hints
      ? [hints]
      : []
  if (Array.isArray(findings)) {
    for (const finding of findings.slice(0, 12)) {
      const { kind, category, step, stepId, target, overlay, groupId, net } =
        object(finding)
      const focusKind =
        typeof (kind ?? category) === 'string'
          ? String(kind ?? category).toLowerCase()
          : undefined
      const requestedOverlay =
        overlay ?? overlayKinds.find((value) => value === focusKind && value !== 'none')
      if (requestedOverlay) {
        suggestions.push({
          name: visualToolNames[0],
          kind: requestedOverlay,
          step: step ?? stepId,
          focusPeak: true,
        })
      }
      const focus = target ?? groupId ?? net
      if (focus && focusKind) {
        suggestions.push({
          name: visualToolNames[1],
          kind: visualFocusTargetKinds.some((value) => value === focusKind)
            ? focusKind
            : net
              ? 'net'
              : focusKind,
          target: String(focus),
          step: step ?? stepId,
        })
      }
    }
  }
  for (const [entries, kind, fallbackStep] of [
    [structured.drcHotspots ?? data.drcHotspots, 'drc', 'drc'],
    [structured.criticalPaths ?? data.criticalPaths, 'timing', 'sta'],
  ] as const) {
    if (!Array.isArray(entries)) continue
    for (const entry of entries.slice(0, 4)) {
      const { step, stepId, target, groupId, id, endpoint } = object(entry)
      const focus = target ?? groupId ?? id ?? endpoint
      if (typeof focus === 'string' || typeof focus === 'number') {
        suggestions.push({
          name: visualToolNames[1],
          kind,
          target: String(focus),
          step: step ?? stepId ?? fallbackStep,
        })
      }
    }
  }
  const aliases: Record<string, string> = {
    setOverlay: visualToolNames[0],
    focusTarget: visualToolNames[1],
    captureViewport: visualToolNames[2],
  }
  for (const hint of suggestions) {
    const { name, action, kind, args, step } = object(hint)
    const tool = String(name ?? action ?? kind ?? '')
    try {
      turn.emit({
        type: 'visual.action',
        action: visualAction(
          aliases[tool] ?? tool,
          args ?? hint,
          typeof step === 'string' ? step : turn.request.activeStep,
        ),
      })
    } catch {
      // Diagnostic hints may use formats older than the desktop tool schema.
    }
  }
}

export function focusLayoutTarget(
  target: import('@ecos/ai-core').LayoutTarget,
  options: import('@ecos-studio/shared').CopilotFocusOptions = {},
) {
  const step = options.step ?? target.stepId ?? 'route'
  const dbu = options.dbuPerMicron ?? 1000
  if (
    typeof step !== 'string' ||
    !/^[-\w]{1,64}$/.test(step) ||
    !Number.isSafeInteger(dbu) ||
    dbu < 1 ||
    dbu > 1e6
  )
    throw Error('Invalid Chip Viewer step or DBU scale.')
  const ref = { step, mode: 'view' as const }
  switch (target.kind) {
    case 'instance':
    case 'net':
      if (nonempty(target.name)) return { ...ref, kind: target.kind, target: target.name }
      break
    case 'drc':
      if (
        nonempty(target.rule) &&
        (target.index === undefined ||
          (Number.isSafeInteger(target.index) && target.index >= 0))
      )
        return {
          ...ref,
          kind: target.kind,
          target: target.index === undefined ? target.rule : '#' + target.index,
        }
      break
    case 'point':
    case 'bbox': {
      if (
        target.kind === 'point' &&
        (!Number.isFinite(target.xUm) || !Number.isFinite(target.yUm))
      )
        break
      const coords =
        target.kind === 'point'
          ? [target.xUm - 1, target.yUm - 1, target.xUm + 1, target.yUm + 1]
          : [target.x1, target.y1, target.x2, target.y2]
      // The kit normalizer passes viewer bbox coordinates through in DBUs.
      const scale = target.kind === 'point' ? dbu : 1
      if (!coords.every((n) => Number.isFinite(n) && Math.abs(n * scale) <= 2147483647))
        break
      const box = coords.map((n) => Math.round(n * scale))
      if (box[0]! >= box[2]! || box[1]! >= box[3]!) break
      return { ...ref, kind: 'bbox' as const, target: box.join(' ') }
    }
  }
  throw Error('Invalid Chip Viewer layout target.')
}
