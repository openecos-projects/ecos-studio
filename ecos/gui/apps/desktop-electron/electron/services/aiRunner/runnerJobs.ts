import { randomUUID } from 'node:crypto'
import type {
  AutopilotSessionSnapshot,
  AutopilotStartRequest,
  AutopilotTimelineEntry,
  TuningStartRequest,
  TuningSessionSnapshot,
  CopilotPublicConfig,
  AutopilotRtlPatchProposal,
} from '@ecos-studio/shared'
import { LOCAL_SERVER_AUTOPILOT_BUDGET } from '@ecos/ai-core/autopilot'
import { buildLocalServerTuningBudget } from '@ecos/ai-core/tuning'
import type { ResolvedAgentPriors } from '@ecos/ai-core'
import type { RunnerSession, SessionIntent } from './runnerProtocol'
import type { EccStep, EccOutcome } from './eccExecutionAdapter'

export type RunnerProfile = Pick<
  CopilotPublicConfig,
  | 'sourceKind'
  | 'model'
  | 'egressPolicy'
  | 'localCliTool'
  | 'byokProvider'
  | 'baseUrl'
  | 'allowPlaintextHttp'
  | 'customCaCertPath'
  | 'proxyUrl'
  | 'agentPriorsPath'
> & { credentialKind: CopilotPublicConfig['credentialMode'] }
export interface RunnerJob {
  autopilot?: AutopilotSessionSnapshot
  tuning?: TuningSessionSnapshot
  priors?: ResolvedAgentPriors
  step?: EccStep
  outcomes: Record<string, EccOutcome>
  attachRunId?: string
  patchedRound?: number
  patch?: AutopilotRtlPatchProposal
  decision?: string
  offline?: boolean
  harden?: string
  cancelRequested?: boolean
  deadline: number
}
export function createJob(
  intent: SessionIntent,
  mode: RunnerSession['persistenceMode'],
  now: number,
): RunnerJob | undefined {
  const { sessionId: id, projectRoot, workspaceId } = intent
  const stamp = new Date(now).toISOString()
  const base = {
    sessionId: id,
    id,
    projectRoot,
    projectId: projectRoot,
    ownerId: 'local',
    createdAt: stamp,
    updatedAt: stamp,
    finishedAt: null,
    persistenceMode: mode,
    priorsVersion: 'pending',
    eccRunId: null,
    status: 'queued',
    errorMessage: null,
    stopReason: null,
    rtlRecommendations: [],
    inflationEstimate: null,
  } as const
  if (intent.autopilot) {
    const a: AutopilotStartRequest = intent.autopilot
    const budget = { ...LOCAL_SERVER_AUTOPILOT_BUDGET, ...a.budget }
    const startMode = a.startMode ?? 'fresh'
    const timeline: AutopilotTimelineEntry[] = []
    if (startMode === 'attach_active') {
      timeline.push({
        id: randomUUID(),
        timestamp: stamp,
        stage: 'first_pass',
        level: 'action',
        title: '已接管当前运行中的 ECC 任务',
        detail: 'AI 将持续观察当前任务直至完成，结束后自动进入诊断、修复与签核流程。',
      })
    } else if (startMode === 'resume_existing') {
      timeline.push({
        id: randomUUID(),
        timestamp: stamp,
        stage: 'first_pass',
        level: 'info',
        title: '已从当前工作区进度续接托管',
        detail: '将保留已完成步骤，直接沿当前进度续跑或诊断修复，跳过重复综合摸底。',
      })
    }
    return {
      deadline: now + budget.maxWallSec * 1000,
      outcomes: {},
      ...(a.attachRunId ? { attachRunId: a.attachRunId } : {}),
      autopilot: {
        ...base,
        rtlRecommendations: [],
        workspaceId,
        plannerModel:
          intent.profile?.sourceKind === 'local-cli'
            ? intent.profile.localCliTool
            : intent.profile?.sourceKind === 'offline'
              ? null
              : intent.profile?.model || null,
        goalMode: a.goalMode,
        searchMode: a.searchMode ?? 'quick_converge',
        startMode,
        attachedFromManualJob: startMode === 'attach_active',
        rtlPolicy: a.rtlPolicy,
        targetFrequencyMhz:
          a.targetFrequencyMhz ?? a.hardTargets?.targetFrequencyMhz ?? null,
        hardTargets: a.hardTargets,
        budget,
        status: startMode === 'fresh' ? 'queued' : 'running_first_pass',
        currentStage: startMode === 'fresh' ? 'preflight' : 'first_pass',
        activeJobId: a.attachRunId ?? null,
        eccRunId: a.attachRunId ?? null,
        config: {
          topModule: null,
          rtlFiles: [],
          clockPort: null,
          noClock: false,
          frequencyMhz: null,
          ...a.config,
          excludedTestbenches: [],
          useMpc66: a.useMpc66 ?? false,
        },
        scout: null,
        repairRound: 0,
        repairHistory: [],
        pendingDecision: null,
        rtlBackups: [],
        timeline,
        delivery: null,
        paretoSolutions: [],
      },
    }
  }
  if (intent.tuning) {
    const a: TuningStartRequest = intent.tuning
    const budget = {
      ...buildLocalServerTuningBudget(a.budget?.mode ?? 'quick_converge'),
      ...a.budget,
      maxWallSec: a.budget?.maxWallSec ?? LOCAL_SERVER_AUTOPILOT_BUDGET.maxWallSec,
    }
    return {
      deadline: now + budget.maxWallSec * 1000,
      outcomes: {},
      tuning: {
        ...base,
        rtlRecommendations: [],
        orchestratorBackend: 'ecc_cli',
        label: a.label,
        sourceWorkspaceId: workspaceId,
        targets: a.targets,
        plannerMode: a.plannerMode ?? 'auto',
        budget,
        currentRound: 0,
        stagnationCount: 0,
        paretoFrontier: [],
        bestCandidateWorkspaceId: null,
        bestScore: null,
        bestGoalSatisfied: false,
        rounds: [],
        adoptRequiresConfirmation: true,
      },
    }
  }
}
