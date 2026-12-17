import type { NormalizedAiEvent } from './eventNormalizer.js'

export const AI_KIT_VERSION = '0.2.0'
export const AI_CONTRACT_VERSION = 1

export type AiExperienceMode = 'beginner' | 'expert'
export function normalizeExperienceMode(
  mode: 'tapeout' | AiExperienceMode,
): AiExperienceMode {
  return mode === 'tapeout' ? 'beginner' : mode
}
export type AiExecutionMode = 'manual' | 'autopilot'
export type AiToolPolicy = 'read-only' | 'candidate' | 'workspace-write'
export type AiRtlPolicy = 'never_edit' | 'confirm_before_edit' | 'auto_fix_with_fastcheck'

export interface AiScope {
  projectId: string
  workspaceId?: string
  workspaceRevision?: number
  stepId?: string
  sessionId?: string
  contextGeneration: number
}
export type LayoutTarget = { stepId?: string } & (
  | { kind: 'point'; xUm: number; yUm: number; rule?: string }
  | { kind: 'bbox'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'instance'; name: string }
  | { kind: 'net'; name: string }
  | { kind: 'drc'; rule: string; index?: number }
)

export interface AiEventEnvelope<T = unknown> {
  schemaVersion: typeof AI_CONTRACT_VERSION
  scope: AiScope
  runId: string
  seq: number
  timestamp: string
  payload: T
}

export interface AiActionSuggestion {
  id: string
  kind:
    | 'jump_step'
    | 'jump_layout'
    | 'open_file'
    | 'fork_and_run'
    | 'open_tuning'
    | 'open_autopilot'
    | 'prompt'
  label: string
  detail?: string
  stepId?: string
  layoutTarget?: LayoutTarget
  filePath?: string
  line?: number
  sets?: string[]
  prompt?: string
  requiresConfirmation?: boolean
}

export type AiEgressPolicy = 'local_only' | 'intranet_only' | 'external_allowed'
// Only opaque references cross the host boundary. The host resolves the secret.
export type AiCredentialRef =
  | { kind: 'none' }
  | { kind: 'keyring'; id: string }
  | { kind: 'env'; name: string }
  | { kind: 'file'; path: string }
  | { kind: 'session_memory'; id: string }

export interface AiProviderCapabilities {
  streaming: boolean
  toolCalling: boolean
  structuredOutput: boolean
  vision: boolean
  unattended: boolean
  lastVerifiedAt?: string
}
export interface AiProviderProfile {
  id: string
  transport: 'openai-compatible' | 'anthropic' | 'local-cli'
  networkScope: 'loopback' | 'intranet' | 'external'
  endpoint?: string
  model: string
  roleBindings?: Record<string, string>
  credentialRef: AiCredentialRef
  networkOptions?: { proxyUrl?: string; caFile?: string; timeoutMs?: number }
  capabilities: AiProviderCapabilities
}
export interface AiHostCapabilities {
  supportsNativeViewer: boolean
  supportsLocalFiles: boolean
  supportsLocalCli: boolean
  supportsLocalModelDiscovery: boolean
  supportsManagedQuota: boolean
  supportsHeadlessRunner: boolean
  persistenceMode?: 'cloud' | 'systemd_user' | 'detached_daemon' | 'window_bound'
}

export interface AiSessionPort {
  start(scope: AiScope, options: Record<string, unknown>): Promise<string>
  cancel(scope: AiScope): Promise<void>
}

export interface AiHostAdapter {
  capabilities: AiHostCapabilities
  context: {
    current(): AiScope
    subscribe(listener: (scope: AiScope) => void): () => void
  }
  chat: {
    send(
      scope: AiScope,
      prompt: string,
      policy: AiToolPolicy,
    ): AsyncIterable<AiEventEnvelope<NormalizedAiEvent>>
    abort(runId: string): Promise<void>
  }
  proposals: {
    confirm(scope: AiScope, proposalId: string): Promise<void>
    dismiss(scope: AiScope, proposalId: string): Promise<void>
  }
  autopilot: AiSessionPort
  tuning: AiSessionPort
  rtlStudio: {
    read(scope: AiScope, path: string): Promise<string>
    fastcheck(scope: AiScope, overrides: Record<string, string>): Promise<unknown>
  }
  diagnosis: { inspect(scope: AiScope): Promise<unknown> }
  providers: {
    list(): Promise<readonly AiProviderProfile[]>
    verify(
      profile: AiProviderProfile,
      policy: AiEgressPolicy,
    ): Promise<AiProviderCapabilities>
  }
  actions: { dispatch(action: AiActionSuggestion): void | Promise<void> }
}

export interface AiQuickChip {
  id: string
  label: string
  prompt: string
  autoSend: boolean
  tone?: 'default' | 'rescue' | 'optimize'
}

export interface AiWorkspaceHealthStatus {
  hasFailure?: boolean
  failedStep?: string | null
  hasTimingGap?: boolean
  hasDrc?: boolean
  hasLayout?: boolean
  readyForTapeout?: boolean
  activeTab?: string
}

export interface AiProjectConfigProposalCardData {
  id: string
  topModule?: string | null
  clockPort?: string | null
  frequencyMhz?: number | null
  noClock?: boolean
  mpcContract?: string | null
  fileCount?: number
  summary: string
  changes?: { key: string; before?: string | null; after: string }[]
  status: 'pending' | 'applying' | 'applied' | 'dismissed' | 'error'
  error?: string
}

export interface AiTuningLaunchProposalCardData {
  id: string
  goalLabel: string
  searchMode?: string
  targetSummary?: string
  maxRounds?: number
  maxCandidates?: number
  sets?: string[]
  rationale?: string
  status: 'pending' | 'launching' | 'launched' | 'dismissed' | 'error'
  sessionId?: string
  error?: string
}

export interface AiJobTrackerItemData {
  jobId: string
  title?: string
  status:
    | 'queued'
    | 'running'
    | 'succeeded'
    | 'failed'
    | 'cancelled'
    | 'oom_killed'
    | 'timeout'
  currentStep?: string | null
  completedSteps?: number
  totalSteps?: number
  elapsedSec?: number | null
  errorSummary?: string | null
  canCancel?: boolean
}

export interface AiThreadSummary {
  id: string
  title: string
  updatedAt: string
  messageCount?: number
  workspaceId?: string | null
}

export interface AiModelCapabilityBadgeState {
  label: string
  networkScope: AiProviderProfile['networkScope'] | 'offline'
  transport?: AiProviderProfile['transport'] | 'offline'
  capabilities: Pick<
    AiProviderCapabilities,
    'streaming' | 'toolCalling' | 'structuredOutput' | 'vision'
  >
  warning?: string | null
}

export interface AiRepairFieldSpec {
  key: string
  label: string
  valueType: 'number' | 'boolean' | 'string'
  currentValue: number | boolean | string | null
  recommendedValue: number | boolean | string
  min?: number
  max?: number | null
  step?: number
  unit?: string
  choices?: string[]
  rationale: string
}

export interface AiKnownCaseMatch {
  caseId: string
  title: string
  advice: string
  calibrated?: boolean
}

export interface AiFailureTriageSummary {
  plainConclusion: string
  rootCauseLabel: string
  category: string
  knownCase: AiKnownCaseMatch | null
  recommendedNextStep: string
  fallbackStep?: string | null
  quickPrompt: string
  actions: AiActionSuggestion[]
  repairFields?: AiRepairFieldSpec[]
  rerunFromStep?: string | null
}

export interface AiStepDiagnosticData {
  stepId: string
  stepLabel: string
  state: 'failed' | 'blocked' | 'warning' | 'succeeded'
  summary: string
  inspectionKind?:
    | 'sources'
    | 'macros'
    | 'power'
    | 'timing'
    | 'congestion'
    | 'antenna'
    | 'general'
  knownCase?: AiKnownCaseMatch | null
  inflationCallout?: string | null
  sourceLocation?: { path: string; line?: number } | null
  repairFields?: AiRepairFieldSpec[]
  rerunFromStep?: string | null
  preferFork?: boolean
  actions: AiActionSuggestion[]
}
