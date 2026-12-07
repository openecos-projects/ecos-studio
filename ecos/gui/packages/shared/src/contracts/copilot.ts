import type { DesktopEccMcpPolicy, DesktopEccMcpStatus } from './eccMcp.ts'
import type {
  ChipViewerCaptureViewportRequest,
  ChipViewerVisualFocusTargetRequest,
  ChipViewerSetOverlayRequest,
} from './chipViewerVisualIpc.ts'

export type CopilotMode = 'local-cli' | 'byok'
export type CopilotLocalCliTool = 'claude' | 'codex'
export type CopilotByokProviderKind = 'openai-compatible' | 'anthropic'
export type CopilotPolicy = DesktopEccMcpPolicy

export interface CopilotLocalCliAvailability {
  tool: CopilotLocalCliTool
  availability: 'ready' | 'missing' | 'error'
  command: string | null
  version: string | null
  detail: string | null
}

export interface CopilotPublicConfig {
  mode: CopilotMode
  localCliTool: CopilotLocalCliTool
  policy: CopilotPolicy
  byokProvider: CopilotByokProviderKind
  baseUrl: string
  model: string
  hasApiKey: boolean
  encryptionAvailable: boolean
}

export type CopilotConfigSaveInput = Partial<
  Omit<CopilotPublicConfig, 'hasApiKey' | 'encryptionAvailable'>
> & { apiKey?: string }

export interface CopilotWindowContext {
  projectRoot: string | null
  projectId: string | null
  workspacePath: string | null
  workspaceId: string | null
}

export interface CopilotStatus {
  config: CopilotPublicConfig
  eccMcp: DesktopEccMcpStatus
  localClis: Record<CopilotLocalCliTool, CopilotLocalCliAvailability>
  activeContext: CopilotWindowContext
  activeRunId: string | null
}

export interface CopilotCandidateAdopt {
  workspaceId: string
  candidateId: string
  keys?: string[]
  expectedRevision?: number
  reason?: string
}

export interface CopilotSendMessageRequest {
  prompt: string
  history?: Array<{ role: 'user' | 'assistant'; content: string }>
  activeStep?: string | null
  confirmedCandidateAdopt?: CopilotCandidateAdopt
}

type VisualArgs<T> = Omit<T, 'projectPath' | 'step' | 'mode'>
export type CopilotVisualAction = {
  id: string
  label: string
  step: string
  capturedPath?: string
  executed?: boolean
  needsViewerOpen?: boolean
} & (
  | { kind: 'setOverlay'; args: VisualArgs<ChipViewerSetOverlayRequest> }
  | { kind: 'focusTarget'; args: VisualArgs<ChipViewerVisualFocusTargetRequest> }
  | { kind: 'captureViewport'; args: VisualArgs<ChipViewerCaptureViewportRequest> }
)

export interface CopilotCandidateCard extends Omit<CopilotCandidateAdopt, 'reason'> {
  summary: string
  diffPreview: unknown
  requiresConfirmation: boolean
  adopted?: boolean
}

export interface CopilotVisualCapture {
  id: string
  step: string
  outputPath: string
  width?: number
  height?: number
  dataUrl: string
  byteLength: number
}

type CopilotToolSource = 'ecc-mcp' | 'chip-viewer' | 'local-cli'
export type CopilotStreamPayload =
  | { type: 'turn.started'; context: CopilotWindowContext; prompt?: string }
  | { type: 'text.delta'; text: string }
  | {
      type: 'tool.call'
      id: string
      name: string
      source: CopilotToolSource
      args: unknown
    }
  | { type: 'tool.result'; id: string; ok: boolean; durationMs: number; result: unknown }
  | { type: 'visual.action'; action: CopilotVisualAction }
  | { type: 'visual.capture'; capture: CopilotVisualCapture }
  | { type: 'candidate.summary'; candidate: CopilotCandidateCard }
  | { type: 'turn.completed' }
  | { type: 'turn.aborted' }
  | { type: 'turn.error'; message: string }

export type CopilotStreamEvent = CopilotStreamPayload & { runId: string }

export interface CopilotToolTrace {
  call: Extract<CopilotStreamEvent, { type: 'tool.call' }>
  result?: Extract<CopilotStreamEvent, { type: 'tool.result' }>
}

export interface CopilotStoredTurn {
  runId: string
  prompt: string
  text: string
  context: CopilotWindowContext
  traces: CopilotToolTrace[]
  actions: CopilotVisualAction[]
  candidates: CopilotCandidateCard[]
  captures: Omit<CopilotVisualCapture, 'dataUrl'>[]
  state: 'completed' | 'error'
  error?: string
}

export interface DesktopCopilotApi {
  getStatus(): Promise<CopilotStatus>
  saveConfig(input: CopilotConfigSaveInput): Promise<CopilotPublicConfig>
  clearApiKey(): Promise<CopilotPublicConfig>
  sendMessage(request: CopilotSendMessageRequest): Promise<{ runId: string }>
  abort(runId?: string): Promise<void>
  getHistory(workspacePath?: string): Promise<CopilotStoredTurn[]>
  clearHistory(workspacePath?: string): Promise<void>
  onEvent(listener: (event: CopilotStreamEvent) => void): () => void
}

export const COPILOT_BYOK_PRESETS = [
  {
    id: 'openai',
    label: 'OpenAI',
    provider: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4.1',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    provider: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    provider: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: '',
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    provider: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    model: '',
  },
  {
    id: 'ollama',
    label: 'Local Ollama',
    provider: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: '',
  },
  {
    id: 'custom',
    label: 'Custom',
    provider: 'openai-compatible',
    baseUrl: '',
    model: '',
  },
] as const
