import type {
  AutopilotSessionSnapshot,
  AutopilotStartRequest,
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
    return {
      deadline: now + budget.maxWallSec * 1000,
      outcomes: {},
      autopilot: {
        ...base,
        rtlRecommendations: [],
        workspaceId,
        goalMode: a.goalMode,
        searchMode: a.searchMode ?? 'quick_converge',
        rtlPolicy: a.rtlPolicy,
        targetFrequencyMhz:
          a.targetFrequencyMhz ?? a.hardTargets?.targetFrequencyMhz ?? null,
        hardTargets: a.hardTargets,
        budget,
        currentStage: 'preflight',
        activeJobId: null,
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
        timeline: [],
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
