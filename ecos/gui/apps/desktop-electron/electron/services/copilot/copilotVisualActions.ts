import { randomUUID } from 'node:crypto'
import type { CopilotVisualAction, DesktopApi } from '@ecos-studio/shared'
import {
  visualFocusTargetKinds,
  isCaptureDimension,
  overlayKinds,
} from '../chipViewerVisualIpc'
import { object, type CopilotTurn } from './copilotRuntime'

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
    action.executed = true
    turn.emit({ type: 'visual.action', action })
    return result
  } catch (error) {
    if (object(error).code !== 'VIEWER_NOT_OPEN') throw error
    turn.emit({ type: 'visual.action', action: { ...action, needsViewerOpen: true } })
    return {
      code: 'VIEWER_NOT_OPEN',
      message:
        'The user can open Chip Viewer and apply the action from the Copilot drawer.',
    }
  }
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
