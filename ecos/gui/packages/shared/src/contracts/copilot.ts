import type { EcosError } from '@ecos/error-core'
import type {
  AiEgressPolicy,
  AiExperienceMode,
  AiProviderCapabilities,
  LayoutTarget,
  ResolvedAgentPriors,
} from '@ecos/ai-core'
import type {
  MacroProposalGeometry,
  validateMacroPlacementsProposal,
} from '../utils/macroValidation.ts'

export type FastcheckEngine = 'slang' | 'verilator'
export interface FastcheckDiagnostic {
  engine: FastcheckEngine
  severity: 'warning' | 'error' | 'note'
  message: string
  path?: string
  line?: number
  column?: number
}
export interface FastcheckEngineStatus {
  engine: FastcheckEngine
  available: boolean
  passed: boolean
}
export interface FastcheckResult {
  available: boolean
  fallbackUsed: boolean
  passed: boolean
  engines: FastcheckEngineStatus[]
  diagnostics: FastcheckDiagnostic[]
}
export interface CopilotRtlDiffProposal {
  id: string
  projectRoot: string
  path: string
  baseSha256: string
  nextSha256: string
  unifiedDiff: string
  proposedContent: string
  addedLines: number
  removedLines: number
  summary: string
  fastcheck: FastcheckResult | null
  status: 'pending' | 'applied' | 'conflict' | 'dismissed'
  conflictMessage?: string
}
export interface CopilotMacroPlacementProposal extends Omit<
  MacroProposalGeometry,
  'mpcManifest'
> {
  step?: string
  mpcManifestChecked?: boolean
  dbuPerMicron: number
  id: string
  workspaceId: string
  expectedRevision: number
  summary: string
  validation: ReturnType<typeof validateMacroPlacementsProposal>
  tclContent: string
  status: 'pending' | 'applied' | 'dismissed'
}
export interface WorkspaceRtlPatch {
  projectRoot: string
  relativePath: string
  content: string
  baseSha256: string
}
export interface WorkspaceFastcheckRequest {
  projectRoot: string
  overrides: { path: string; content: string }[]
  files?: string[]
  top?: string
}
export type ApplyRtlResult =
  | { ok: true; nextSha256: string }
  | { ok: false; code: 'FILE_CONTENT_CHANGED'; currentSha256: string; message: string }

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

export type CopilotSourceKind =
  | 'local-discovered'
  | 'intranet-server'
  | 'local-cli'
  | 'cloud-byok'
  | 'offline'
export type CopilotCredentialMode = 'none' | 'keyring' | 'env' | 'file' | 'session_memory'
export interface CopilotProbeResult {
  ok: boolean
  capabilities: AiProviderCapabilities
  hints: string[]
  latencyMs: number
  error?: string
}
export type CopilotPriorsStatus = Pick<
  ResolvedAgentPriors,
  'active' | 'matchLevel' | 'sourceReleaseId' | 'generatedAt' | 'warnings' | 'fingerprint'
> & {
  experienceMode?: AiExperienceMode
  diagnosis?: {
    stdUtGuard: number
    sampleCount: number
    hints: Omit<ResolvedAgentPriors['playbookHints'], 'summaryBullets'>
  }
}
export interface CopilotThread {
  id: string
  title: string
}
export interface CopilotEccProposal {
  id: string
  tool: 'ecc_project_configure' | 'ecc_tune_session'
  args: Record<string, unknown>
  summary: string
  status: 'pending' | 'applied' | 'dismissed'
  expectedRevision?: number
}
export interface CopilotFocusOptions {
  step?: string
  dbuPerMicron?: number
}
export interface CopilotPublicConfig {
  sourceKind?: CopilotSourceKind
  egressPolicy?: AiEgressPolicy
  credentialMode?: CopilotCredentialMode
  credentialEnvVar?: string
  credentialFilePath?: string
  allowPlaintextHttp?: boolean
  customCaCertPath?: string
  proxyUrl?: string
  agentPriorsPath?: string
  roleBindings?: { chat?: string; coding_repair?: string }
  experienceMode?: AiExperienceMode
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

export interface DiscoveredLocalModel {
  providerLabel: string
  baseUrl: string
  model: string
  transport: 'openai-compatible'
  requiresApiKey: boolean
  networkScope: 'loopback'
  status: 'ready' | 'auth_required' | 'daemon_stopped' | 'no_models'
}

export interface DiscoveredLocalConfig {
  id: string
  label: string
  sourceType: 'managed-env' | 'claude-settings' | 'codex-config' | 'custom-file'
  sourcePath: string
  provider: CopilotByokProviderKind
  baseUrl: string
  model: string
  hasApiKey: boolean
  networkScope: 'loopback' | 'intranet' | 'external'
}

export interface ImportLocalConfigInput {
  sourcePath: string
  allowExternal?: boolean
  model?: string
}

export interface CopilotStatus {
  capabilities?: AiProviderCapabilities
  hints?: string[]
  priorsStatus?: CopilotPriorsStatus
  selectedThreadId?: string
  localModels?: DiscoveredLocalModel[]
  localConfigs?: DiscoveredLocalConfig[]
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
  role?: 'chat' | 'coding_repair'
  history?: Array<{ role: 'user' | 'assistant'; content: string }>
  activeStep?: string | null
  previewCandidateAdopt?: Pick<CopilotCandidateAdopt, 'workspaceId' | 'candidateId'>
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
  | { type: 'ppa.estimate'; estimate: import('./timingEstimate.ts').PpaSummary }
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
  | {
      type: 'project_config.proposal' | 'tuning_launch.proposal'
      proposal: CopilotEccProposal
    }
  | { type: 'rtl.proposal'; proposal: CopilotRtlDiffProposal }
  | { type: 'macro.proposal'; proposal: CopilotMacroPlacementProposal }
  | { type: 'candidate.summary'; candidate: CopilotCandidateCard }
  | { type: 'turn.completed' }
  | { type: 'turn.aborted' }
  | {
      type: 'turn.error'
      message: string
      ecos_error?: EcosError
      missingPrerequisites?: string[]
    }

export type CopilotStreamEvent = CopilotStreamPayload & { runId: string }

export interface CopilotToolTrace {
  call: Extract<CopilotStreamEvent, { type: 'tool.call' }>
  result?: Extract<CopilotStreamEvent, { type: 'tool.result' }>
}

export interface CopilotSweepMetrics {
  wnsNs: number | null
  tnsNs: number | null
  coreAreaUm2: number | null
  utilization: number | null
  drcCount: number | null
  lvsClean: boolean | null
  wirelengthUm: number | null
}

export interface CopilotSweepParamDiff {
  param: string
  baseline: string | null
  candidate: string | null
}

export interface CopilotSweepCandidate {
  workspaceId: string
  label?: string | null
  status: string
  failedStep?: string | null
  metrics: CopilotSweepMetrics
  deltas?: Record<string, number | null>
  paramDiffs?: CopilotSweepParamDiff[]
  paretoOptimal: boolean
  dominatedBy: string[]
  rank?: number
}

export interface CopilotSweepComparison {
  baselineWorkspaceId: string
  objectives: string[]
  baseline: Pick<
    CopilotSweepCandidate,
    'workspaceId' | 'status' | 'failedStep' | 'metrics'
  >
  candidates: CopilotSweepCandidate[]
  paretoFrontier: string[]
  recommendedCandidateId: string | null
  rationale: string
  adoptRequiresConfirmation: boolean
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const isString = (value: unknown): value is string => typeof value === 'string'
const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean'

function arrayOf<T>(value: unknown, check: (item: unknown) => item is T): value is T[] {
  return Array.isArray(value) && value.every(check)
}

function nullable<T>(
  value: unknown,
  check: (item: unknown) => item is T,
): value is T | null {
  return value === null || check(value)
}

function parseMetrics(value: unknown): CopilotSweepMetrics | null {
  if (!record(value)) return null
  const { wnsNs, tnsNs, coreAreaUm2, utilization, drcCount, lvsClean, wirelengthUm } =
    value
  if (
    !nullable(wnsNs, isNumber) ||
    !nullable(tnsNs, isNumber) ||
    !nullable(coreAreaUm2, isNumber) ||
    !nullable(utilization, isNumber) ||
    !nullable(drcCount, isNumber) ||
    !nullable(lvsClean, isBoolean) ||
    !nullable(wirelengthUm, isNumber)
  )
    return null
  return { wnsNs, tnsNs, coreAreaUm2, utilization, drcCount, lvsClean, wirelengthUm }
}

function parseSweepEntry(value: unknown): CopilotSweepComparison['baseline'] | null {
  if (!record(value)) return null
  const { workspaceId, status, failedStep } = value
  const metrics = parseMetrics(value.metrics)
  if (
    !isString(workspaceId) ||
    !workspaceId ||
    !isString(status) ||
    !status ||
    (failedStep !== undefined && !nullable(failedStep, isString)) ||
    !metrics
  )
    return null
  return { workspaceId, status, failedStep, metrics }
}

function isParamDiff(value: unknown): value is CopilotSweepParamDiff {
  return (
    record(value) &&
    isString(value.param) &&
    nullable(value.baseline, isString) &&
    nullable(value.candidate, isString)
  )
}

function isDeltas(value: unknown): value is Record<string, number | null> {
  return record(value) && Object.values(value).every((delta) => nullable(delta, isNumber))
}

function parseSweepCandidate(value: unknown): CopilotSweepCandidate | null {
  if (!record(value)) return null
  const entry = parseSweepEntry(value)
  const { label, deltas, paramDiffs, paretoOptimal, dominatedBy, rank } = value
  if (
    !entry ||
    (label !== undefined && !nullable(label, isString)) ||
    (deltas !== undefined && !isDeltas(deltas)) ||
    (paramDiffs !== undefined && !arrayOf(paramDiffs, isParamDiff)) ||
    !isBoolean(paretoOptimal) ||
    !arrayOf(dominatedBy, isString) ||
    (rank !== undefined && (!isNumber(rank) || !Number.isSafeInteger(rank) || rank < 1))
  )
    return null
  return {
    ...entry,
    label,
    deltas,
    paretoOptimal,
    dominatedBy,
    rank,
    paramDiffs: paramDiffs?.map(({ param, baseline, candidate }) => ({
      param,
      baseline,
      candidate,
    })),
  }
}

const objectiveMetrics = new Map<string, keyof CopilotSweepMetrics>([
  ['wns', 'wnsNs'],
  ['tns', 'tnsNs'],
  ['area', 'coreAreaUm2'],
  ['drc', 'drcCount'],
  ['wirelength', 'wirelengthUm'],
  ['utilization', 'utilization'],
])

export function measuredComparison(
  input: CopilotSweepComparison,
): CopilotSweepComparison {
  const keys = input.objectives.flatMap((name) => objectiveMetrics.get(name) ?? [])
  const measured = input.candidates.filter((c) =>
    keys.some((key) => Number.isFinite(c.metrics[key])),
  )
  const comparable = keys.some(
    (key) =>
      (measured.length > 1 || Number.isFinite(input.baseline.metrics[key])) &&
      measured.every((c) => Number.isFinite(c.metrics[key])),
  )
  const eligible = new Set(comparable ? measured.map((c) => c.workspaceId) : [])
  const recommended = input.candidates.find(
    (c) =>
      c.workspaceId === input.recommendedCandidateId &&
      eligible.has(c.workspaceId) &&
      sweepCandidateSucceeded(c),
  )
  return {
    ...input,
    candidates: input.candidates.map((c) =>
      eligible.has(c.workspaceId) ? c : { ...c, paretoOptimal: false, rank: undefined },
    ),
    paretoFrontier: input.paretoFrontier.filter((id) => eligible.has(id)),
    recommendedCandidateId: recommended?.workspaceId ?? null,
    rationale:
      input.recommendedCandidateId && !recommended
        ? '可比较的实测指标不足，暂无推荐。'
        : input.rationale,
  }
}

function parseComparison(value: Record<string, unknown>): CopilotSweepComparison | null {
  const {
    baselineWorkspaceId,
    objectives,
    paretoFrontier,
    recommendedCandidateId,
    rationale,
    adoptRequiresConfirmation,
  } = value
  const baseline = parseSweepEntry(value.baseline)
  if (
    !baseline ||
    baselineWorkspaceId !== baseline.workspaceId ||
    !arrayOf(objectives, isString) ||
    !Array.isArray(value.candidates) ||
    !arrayOf(paretoFrontier, isString) ||
    !nullable(recommendedCandidateId, isString) ||
    !isString(rationale) ||
    !isBoolean(adoptRequiresConfirmation)
  )
    return null
  const ids = new Set<string>()
  const candidates: CopilotSweepCandidate[] = []
  for (const item of value.candidates) {
    const candidate = parseSweepCandidate(item)
    if (!candidate || ids.has(candidate.workspaceId)) return null
    ids.add(candidate.workspaceId)
    candidates.push(candidate)
  }
  if (
    !paretoFrontier.every((id) => ids.has(id)) ||
    (recommendedCandidateId !== null && !ids.has(recommendedCandidateId))
  )
    return null
  return measuredComparison({
    baselineWorkspaceId,
    objectives,
    baseline,
    candidates,
    paretoFrontier,
    recommendedCandidateId,
    rationale,
    adoptRequiresConfirmation,
  })
}

export function parseSweepComparison(payload: unknown): CopilotSweepComparison | null {
  if (typeof payload === 'string') {
    try {
      const parsed: unknown = JSON.parse(payload)
      return record(parsed) ? parseComparison(parsed) : null
    } catch {
      return null
    }
  }
  if (Array.isArray(payload)) {
    for (const part of payload) {
      if (!record(part) || part.type !== 'text' || typeof part.text !== 'string') continue
      const parsed = parseSweepComparison(part.text)
      if (parsed) return parsed
    }
    return null
  }
  if (!record(payload) || payload.isError === true || payload.is_error === true)
    return null
  const structured = payload.structuredContent ?? payload.structured_content
  return (
    (record(structured) ? parseComparison(structured) : null) ??
    (Array.isArray(payload.content)
      ? parseSweepComparison(payload.content)
      : parseComparison(payload))
  )
}

export function sweepComparisonFromTrace({
  call,
  result,
}: CopilotToolTrace): CopilotSweepComparison | null {
  return result?.ok &&
    call.source === 'ecc-mcp' &&
    (call.name === 'ecc_sweep_compare' || call.name === 'mcp__ecc__ecc_sweep_compare')
    ? parseSweepComparison(result.result)
    : null
}

export function sweepCandidateSucceeded(
  candidate: Pick<CopilotSweepCandidate, 'status'>,
): boolean {
  return candidate.status === 'succeeded' || candidate.status === 'warning'
}

export interface CopilotStoredTurn {
  ppa?: import('./timingEstimate.ts').PpaSummary
  proposalSummaries?: {
    id: string
    type:
      | 'rtl.proposal'
      | 'macro.proposal'
      | 'project_config.proposal'
      | 'tuning_launch.proposal'
    summary: string
  }[]
  runId: string
  prompt: string
  text: string
  context: CopilotWindowContext
  traces: CopilotToolTrace[]
  actions: CopilotVisualAction[]
  candidates: CopilotCandidateCard[]
  sweepComparisons?: CopilotSweepComparison[]
  captures: Omit<CopilotVisualCapture, 'dataUrl'>[]
  state: 'completed' | 'error'
  error?: string
}

export interface DesktopCopilotApi {
  discoverLocalModels(): Promise<DiscoveredLocalModel[]>
  discoverLocalConfigs(): Promise<DiscoveredLocalConfig[]>
  pickLocalConfigFile(): Promise<{ canceled: boolean; config?: DiscoveredLocalConfig }>
  importLocalConfig(input: ImportLocalConfigInput): Promise<CopilotPublicConfig>
  fetchModels(input?: CopilotConfigSaveInput): Promise<{ models: string[] }>
  diagnoseAiProvider(input?: CopilotConfigSaveInput): Promise<AiProviderDiagnostic>
  probeCapabilities(input?: CopilotConfigSaveInput): Promise<CopilotProbeResult>
  setSessionApiKey(key: string, endpoint?: string): Promise<CopilotPublicConfig>
  clearSessionApiKey(): Promise<CopilotPublicConfig>
  listThreads(): Promise<CopilotThread[]>
  createThread(title?: string): Promise<CopilotThread>
  selectThread(threadId: string): Promise<void>
  deleteThread(threadId: string): Promise<void>
  confirmProposal(proposalId: string): Promise<void>
  confirmProjectConfigProposal(proposalId: string): Promise<void>
  confirmTuningLaunchProposal(proposalId: string): Promise<string | void>
  dismissProposal(proposalId: string): Promise<void>
  focusLayoutTarget(target: LayoutTarget, options?: CopilotFocusOptions): Promise<void>
  getPriorsStatus(): Promise<CopilotPriorsStatus>
  applyRtlProposal(id: string): Promise<ApplyRtlResult>
  applyMacroProposal(id: string): Promise<void>
  runFastcheck(id: string): Promise<FastcheckResult>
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
    id: 'qwen',
    label: 'Qwen',
    provider: 'openai-compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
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
    id: 'local-qwen',
    label: 'Local / Intranet Qwen (OpenAI-compatible)',
    provider: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:9931/v1',
    model: 'Qwen4-35B-A3B',
  },
  {
    id: 'custom',
    label: 'Custom',
    provider: 'openai-compatible',
    baseUrl: '',
    model: '',
  },
] as const

export interface AiProviderDiagnostic {
  ecos_error?: EcosError
  reachable: boolean
  latencyMs: number
  proxyBypassed: boolean
  detectedProxyUrl: string | null
  httpStatus: number | null
  discoveredModels: string[]
  errorCode: string | null
  fixHints: string[]
}
