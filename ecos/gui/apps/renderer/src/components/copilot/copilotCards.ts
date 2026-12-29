import { ui } from '@/i18n/messages'
import { projectRuntimeFlowSteps } from '@/composables/backendFlowProjection'
import type {
  AiModelCapabilityBadgeState,
  AiProjectConfigProposalCardData,
  AiTuningLaunchProposalCardData,
  AiJobTrackerItemData,
} from '@ecos/ai-core'
import type {
  CopilotEccProposal,
  CopilotStatus,
  EccBackgroundOperation,
} from '@ecos-studio/shared'

export function modelBadge(
  status: CopilotStatus,
  role: 'chat' | 'coding_repair',
): AiModelCapabilityBadgeState {
  const { config, capabilities, hints } = status
  const offline = config.sourceKind === 'offline'
  const cli = config.mode === 'local-cli'
  const rawModel = offline
    ? ui('离线分析')
    : cli
      ? config.localCliTool === 'codex'
        ? 'Codex'
        : 'Claude Code'
      : config.roleBindings?.[role]?.trim() || config.model?.trim()
  const label = rawModel || ui('未配置模型')
  const networkScope = offline
    ? 'offline'
    : config.sourceKind === 'local-discovered'
      ? 'loopback'
      : config.sourceKind === 'intranet-server'
        ? 'intranet'
        : 'external'
  const configured = Boolean(rawModel)
  const verified =
    configured &&
    !offline &&
    !cli &&
    (role === 'chat' || label === (config.roleBindings?.chat || config.model))
  return {
    label,
    networkScope,
    transport: offline ? 'offline' : cli ? 'local-cli' : config.byokProvider,
    capabilities: (verified && capabilities) || {
      streaming: false,
      toolCalling: false,
      structuredOutput: false,
      vision: false,
    },
    warning:
      offline || !configured
        ? null
        : cli
          ? status.localClis?.[config.localCliTool]?.availability === 'ready'
            ? null
            : ui('CLI 不可用')
          : verified && hints?.length
            ? hints[0]
            : verified && capabilities?.streaming
              ? null
              : ui('能力未验证'),
  }
}

export function modelConnection(model: AiModelCapabilityBadgeState) {
  if (model.transport === 'offline') return 'offline'
  if (model.transport === 'local-cli') return model.warning ? 'failed' : 'ready'
  if (model.label === '未配置模型' || model.label === ui('未配置模型')) return 'empty'
  return model.capabilities.streaming ? 'ready' : 'pending'
}

function text(value: unknown) {
  return typeof value === 'string' ? value : undefined
}
function numeric(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function projectCard({
  id,
  summary,
  status,
  args,
}: CopilotEccProposal): AiProjectConfigProposalCardData {
  return {
    id,
    summary,
    status,
    topModule: text(args.topModule),
    clockPort: text(args.clockPort),
    frequencyMhz: numeric(args.frequencyMhz),
    noClock: args.noClock === true,
    mpcContract: text(args.mpcContractVersion),
    fileCount: Array.isArray(args.rtlFiles) ? args.rtlFiles.length : undefined,
  }
}

export function tuningCard({
  id,
  summary,
  status,
  args,
}: CopilotEccProposal): AiTuningLaunchProposalCardData {
  const rounds = numeric(args.maxRounds)
  const perRound = numeric(args.candidatesPerRound)
  return {
    id,
    goalLabel: text(args.objective) || text(args.goal) || 'balanced',
    targetSummary: [
      summary,
      (text(args.from) || 'synthesis') + ' → ' + (text(args.to) || 'sta'),
      args.targets ? JSON.stringify(args.targets) : null,
    ]
      .filter(Boolean)
      .join(' · '),
    searchMode: text(args.plannerMode),
    maxRounds: rounds,
    maxCandidates: rounds && perRound ? rounds * perRound : numeric(args.maxCandidates),
    sets: Array.isArray(args.sets)
      ? args.sets.filter((s): s is string => typeof s === 'string')
      : undefined,
    rationale: numeric(args.maxWallSec)
      ? ui('最长运行时间 {0} 秒', args.maxWallSec)
      : undefined,
    status: status === 'applied' ? 'launched' : status,
  }
}

export function workspaceJobs(
  operations: EccBackgroundOperation[],
  workspace?: string | null,
): AiJobTrackerItemData[] {
  return operations.flatMap((job) => {
    if (
      !workspace ||
      job.workspaceDirectory !== workspace ||
      (job.state !== 'queued' && job.state !== 'running')
    )
      return []
    const steps = job.flow && projectRuntimeFlowSteps(job.flow.steps)
    return [
      {
        jobId: job.operationId,
        title: job.kind === 'flow' ? ui('工作区流程') : job.step,
        status: job.state,
        currentStep: job.currentStep || job.step,
        completedSteps: steps?.filter((s) =>
          ['succeeded', 'skipped', 'warning'].includes(s.state),
        ).length,
        totalSteps: steps?.length,
      },
    ]
  })
}
