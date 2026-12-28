import { activePlanStep } from './flowSteps.js'
import { retiredParameter } from './tuningSupport.js'
import {
  AI_CONTRACT_VERSION,
  type AiActionSuggestion,
  type AiEventEnvelope,
  type LayoutTarget,
} from './contracts.js'

interface CandidatePreview {
  candidateId: string
  sourceWorkspaceId: string
  sets?: string[]
  unsets?: string[]
  excludedDisplayKeys?: string[]
  expectedRevision?: number
  requiresConfirmation: boolean
  adopted: boolean
  keys?: string[]
  summary?: string
  diffPreview?: unknown
}

type WebAction =
  | AiActionSuggestion
  | ({
      id: string
      label: string
      description: string
    } & (
      | {
          kind: 'jump_layout'
          stepId?: string
          xUm?: number
          yUm?: number
          rule?: string
        }
      | { kind: 'jump_source'; file: string; line?: number }
      | { kind: 'open_analysis'; analysisTab: string }
      | { kind: 'sandbox_params'; fromStep: string; sets: string[] }
    ))

interface VisualAction {
  id: string
  label: string
  step: string
  kind: 'focusTarget' | 'setOverlay' | 'captureViewport'
  args: unknown
  executed?: boolean
  needsViewerOpen?: boolean
  capturedPath?: string
}

interface ProposalCard {
  id: string
  summary?: string
  status?: 'pending' | 'applied' | 'conflict' | 'dismissed'
}

interface CommonEvents {
  status: { phase: 'thinking' | 'tooling'; turn: number; message?: string }
  text_delta: { text: string }
  tool_start: { callId: string; name: string; args?: unknown }
  tool_result: {
    callId: string
    name?: string
    ok: boolean
    durationMs: number
    result?: unknown
    summary?: string
    error?: string
  }
  rtl_diff_proposal: {
    proposal: ProposalCard & {
      path: string
      baseSha256: string
      nextSha256?: string
      unifiedDiff?: string
      proposedContent?: string
      fastcheck?: unknown
    }
  }
  macro_placement_proposal: {
    proposal: ProposalCard & {
      workspaceId: string
      expectedRevision: number | null
      placements?: readonly unknown[]
      validation?: unknown
      tclContent?: string
    }
  }
  project_config_proposal: {
    proposal: ProposalCard & {
      projectId?: string
      proposedConfig?: Record<string, unknown>
    }
  }
  tuning_launch_proposal: {
    proposal: ProposalCard & { workspaceId?: string; budget?: unknown }
  }
  tuning_session: { session: { id: string } }
  job_tracker: { jobs: readonly { jobId: string }[] }
  thread: { threadId: string; title: string }
  done: { stopReason?: string; turns?: number; toolCalls?: number }
  error: { message: string; code?: string }
}
type Tagged<Events> = { [K in keyof Events]: { type: K } & Events[K] }[keyof Events]
interface WebEvents extends CommonEvents {
  action_suggestions: { actions: readonly WebAction[] }
  candidate_preview: Omit<CandidatePreview, 'requiresConfirmation' | 'adopted'>
}
type WebFrame = {
  [K in keyof WebEvents]: { event: K; data: WebEvents[K] }
}[keyof WebEvents]

interface StudioEvents {
  'turn.started': { context: unknown; prompt?: string }
  'text.delta': { text: string }
  'tool.call': { id: string; name: string; source: string; args: unknown }
  'tool.result': { id: string; ok: boolean; durationMs: number; result: unknown }
  'visual.action': { action: VisualAction }
  'visual.capture': { capture: { id: string; step: string; dataUrl: string } }
  'rtl.proposal': {
    proposal: CommonEvents['rtl_diff_proposal']['proposal'] & { projectRoot?: string }
  }
  'macro.proposal': CommonEvents['macro_placement_proposal']
  'candidate.summary': {
    candidate: Omit<CandidatePreview, 'sourceWorkspaceId' | 'adopted'> & {
      workspaceId: string
      adopted?: boolean
    }
  }
  'turn.completed': object
  'turn.aborted': object
  'turn.error': CommonEvents['error']
}

export type AiEventInput =
  | WebFrame
  | Tagged<WebEvents>
  | (Tagged<StudioEvents> & { runId?: string })
export type NormalizedAiEvent = Tagged<
  CommonEvents & {
    started: { prompt?: string }
    action_suggestions: { actions: readonly AiActionSuggestion[] }
    visual_action: StudioEvents['visual.action']
    visual_capture: StudioEvents['visual.capture']
    candidate_preview: CandidatePreview
  }
>

function normalizeAction(action: WebAction): AiActionSuggestion {
  if (!('description' in action)) return action
  const { id, label, description: detail } = action
  const base = { id, label, detail }
  switch (action.kind) {
    case 'jump_source':
      return { ...base, kind: 'open_file', filePath: action.file, line: action.line }
    case 'open_analysis':
      return { ...base, kind: 'jump_step', stepId: action.analysisTab }
    case 'sandbox_params':
      return {
        ...base,
        kind: 'fork_and_run',
        stepId: action.fromStep,
        sets: action.sets,
        requiresConfirmation: true,
      }
    case 'jump_layout': {
      const { xUm, yUm, stepId, rule } = action
      const layoutTarget: LayoutTarget | undefined =
        xUm !== undefined && yUm !== undefined
          ? { kind: 'point', xUm, yUm, stepId, rule }
          : rule
            ? { kind: 'drc', stepId, rule }
            : undefined
      return { ...base, kind: 'jump_layout', stepId, layoutTarget }
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function focusTarget({
  kind,
  args,
  step: stepId,
}: VisualAction): LayoutTarget | undefined {
  if (kind !== 'focusTarget' || !isRecord(args) || typeof args.target !== 'string') return
  const target = args.target
  switch (args.kind) {
    case 'instance':
    case 'net':
      return { kind: args.kind, stepId, name: target }
    case 'drc':
      return { kind: 'drc', stepId, rule: target }
    case 'bbox': {
      const values = target
        .trim()
        .split(/[,\s]+/)
        .map(Number)
      if (values.length !== 4 || !values.every(Number.isFinite)) return
      const [x1, y1, x2, y2] = values
      return { kind: 'bbox', stepId, x1, y1, x2, y2 }
    }
  }
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? value
    : undefined
}

// MCP can return the same value as structured data or as a JSON text block.
// Keep native CLI output and mixed-media results intact.
function toolResult(result: unknown): unknown {
  if (!isRecord(result)) return result
  if (
    isRecord(result.structuredContent) &&
    Object.keys(result.structuredContent).length
  ) {
    return result.structuredContent
  }
  if (!Array.isArray(result.content) || result.content.length !== 1) return result
  const block: unknown = result.content[0]
  if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string')
    return result
  try {
    return JSON.parse(block.text)
  } catch {
    return result
  }
}

// The host retains absolute filesystem paths. Pending is the implicit Web state.
function proposalCard<T extends ProposalCard>(input: T & { projectRoot?: string }): T {
  const card = { ...input }
  delete card.projectRoot
  if (card.status === 'pending') delete card.status
  return card
}

function normalizePayload(
  event: Tagged<WebEvents> | Tagged<StudioEvents>,
): NormalizedAiEvent {
  switch (event.type) {
    case 'turn.started':
      return { type: 'started', prompt: event.prompt }
    case 'text.delta':
      return { type: 'text_delta', text: event.text }
    case 'tool.call':
      return { type: 'tool_start', callId: event.id, name: event.name, args: event.args }
    case 'tool.result':
      return {
        type: 'tool_result',
        callId: event.id,
        ok: event.ok,
        durationMs: event.durationMs,
        result: toolResult(event.result),
      }
    case 'visual.action': {
      const action = event.action
      const layoutTarget = focusTarget(action)
      // Never offer an already executed native viewer operation for replay.
      if (!layoutTarget || action.executed) return { type: 'visual_action', action }
      return {
        type: 'action_suggestions',
        actions: [
          {
            id: action.id,
            label: action.label,
            kind: 'jump_layout',
            stepId: action.step,
            layoutTarget,
          },
        ],
      }
    }
    case 'visual.capture':
      return { type: 'visual_capture', capture: event.capture }
    case 'action_suggestions':
      return {
        type: 'action_suggestions',
        actions: event.actions.map(normalizeAction).flatMap((action) => {
          if (action.kind !== 'fork_and_run') return [action]
          // A retired setting invalidates the whole proposal. Never run a
          // partial patch or rewrite historical jump-to-step actions.
          if (action.sets?.some((entry) => retiredParameter(entry.split('=', 1)[0])))
            return []
          return [
            action.stepId ? { ...action, stepId: activePlanStep(action.stepId) } : action,
          ]
        }),
      }
    case 'rtl.proposal':
      return { type: 'rtl_diff_proposal', proposal: proposalCard(event.proposal) }
    case 'macro.proposal':
      return { type: 'macro_placement_proposal', proposal: proposalCard(event.proposal) }
    case 'candidate.summary': {
      const { workspaceId, adopted = false, diffPreview, ...card } = event.candidate
      const diff = isRecord(diffPreview) ? diffPreview : {}
      const sets = stringList(diff.sets) ?? card.sets
      const unsets = stringList(diff.unsets) ?? card.unsets
      return {
        type: 'candidate_preview',
        ...card,
        sourceWorkspaceId: workspaceId,
        adopted,
        sets,
        unsets,
        ...(!sets && !unsets && { diffPreview }),
      }
    }
    case 'candidate_preview':
      return { ...event, requiresConfirmation: true, adopted: false }
    case 'turn.completed':
      return { type: 'done' }
    case 'turn.aborted':
      return { type: 'done', stopReason: 'aborted' }
    case 'turn.error':
      return { type: 'error', message: event.message, code: event.code }
    default:
      return event
  }
}

// The caller supplies the clock and sequence so replay never depends on wall time.
export function normalizeAiEvent(
  input: AiEventInput,
  meta: Omit<AiEventEnvelope, 'schemaVersion' | 'payload'>,
): AiEventEnvelope<NormalizedAiEvent> {
  // Web's mapped event/data union guarantees that each discriminant matches its data.
  const event =
    'event' in input ? ({ ...input.data, type: input.event } as Tagged<WebEvents>) : input
  const runId = 'runId' in event ? (event.runId ?? meta.runId) : meta.runId
  return {
    ...meta,
    runId,
    schemaVersion: AI_CONTRACT_VERSION,
    payload: normalizePayload(event),
  }
}
