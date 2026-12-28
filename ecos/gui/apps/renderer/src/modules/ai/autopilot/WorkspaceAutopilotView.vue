<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { ui } from '@/i18n/messages'

import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { scoutBadge } from '@/utils/evidenceBadges'
import { useRoute, useRouter } from 'vue-router'
import {
  AiAutopilotTimeline,
  AiAutopilotDecisionCard,
  AiParetoFrontierCard,
  AiRtlAttributionCard,
  AiDeliveryScorecard,
} from '@ecos/ai-ui'
import {
  DEFAULT_AUTOPILOT_RTL_POLICY,
  LOCAL_SERVER_AUTOPILOT_BUDGET,
  autopilotStatusLabel,
  describePersistenceMode,
  isActiveAutopilotStatus,
  normalizeAutopilotStepToken,
  type AutopilotStatus,
} from '@ecos/ai-core/autopilot'
import {
  normalizeFlowState,
  normalizeLocalPath,
  type AutopilotSessionSnapshot,
  type AutopilotStartRequest,
  type ProjectManifest,
  type RunnerPersistenceInfo,
} from '@ecos-studio/shared'
import { readWorkspaceFlowResourceApi } from '@/api/workspaceResources'
import { aiRunnerApi } from '@/api/aiRunner'
import { useWorkspace } from '@/composables/useWorkspace'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useCopilotStore } from '@/stores/copilotStore'
import { discoverProjectForWorkspace } from '@/utils/projectManagementRead'
import { openDesktopEntry } from '../entry/desktopAiActions'
import { activeEntry, useRunnerWorkspace } from '../runnerWorkspace'
import { useRunnerSessions } from '../useRunnerSessions'
import AutopilotLaunch from './AutopilotLaunch.vue'

const { currentProject, restoreActiveWorkspaceFileScope } = useWorkspace()
const router = useRouter()
const route = useRoute()
const copilot = useCopilotStore()
const openWorkspace = useRunnerWorkspace()
const manifest = shallowRef<ProjectManifest>()
const projectRoot = computed(() => manifest.value?.root_path)
const workspaceId = ref('')
const background = useBackgroundOperationStore()
const backendSession = useBackendWorkspaceSession()
const currentWorkspaceEntry = computed(
  () =>
    manifest.value?.workspaces.find(
      (w) => w.workspace_id === workspaceId.value && w.status !== 'archived',
    ) ?? null,
)
const backendOverview = computed(() => {
  const path = currentWorkspaceEntry.value?.workspace_path
  if (!path) return null
  const committed = backendSession.committedOverview?.(path)
  if (committed) return committed
  return normalizeLocalPath(path) === normalizeLocalPath(currentProject.value?.path ?? '')
    ? (backendSession.projection?.data ?? null)
    : null
})
const hasExistingProgress = computed(() => {
  const status = (currentWorkspaceEntry.value?.status ?? '').trim().toLowerCase()
  if (['success', 'warning', 'failed', 'running', 'in_progress'].includes(status))
    return true
  const flow = backendOverview.value?.flow
  const steps = flow && 'data' in flow ? flow.data.steps : []
  return steps.some(
    (step) =>
      !['not-started', 'skipped', 'unknown'].includes(
        normalizeFlowState(step.state ?? ''),
      ),
  )
})
type ManualActiveRun = {
  runId: string
  state: string
  description: string
  source: 'operation' | 'manifest'
}
function ownsWorkspace(status: AutopilotStatus | 'cancelling') {
  return status === 'cancelling' || isActiveAutopilotStatus(status)
}
const workspaceRun = computed<ManualActiveRun | null>(() => {
  const workspace = workspaceId.value
  if (!workspace) return null
  const entry = currentWorkspaceEntry.value
  const workspacePath = entry?.workspace_path ?? currentProject.value?.path ?? ''
  const normalizedWorkspacePath = workspacePath ? normalizeLocalPath(workspacePath) : ''
  const normalizedRoot = projectRoot.value ? normalizeLocalPath(projectRoot.value) : ''
  const process = manifest.value?.runtime_processes?.[workspace]
  const operation = (background.operations ?? []).find((item) => {
    if (!['running', 'queued'].includes(item.state)) return false
    if (
      item.projectRoot &&
      normalizedRoot &&
      normalizeLocalPath(item.projectRoot) !== normalizedRoot
    )
      return false
    if (
      normalizedWorkspacePath &&
      normalizeLocalPath(item.workspaceDirectory) === normalizedWorkspacePath
    )
      return true
    return (
      item.workspaceId === workspace &&
      (!item.projectRoot ||
        !normalizedRoot ||
        normalizeLocalPath(item.projectRoot) === normalizedRoot)
    )
  })
  if (operation?.cancelRequested) return null
  if (operation) {
    const runId =
      typeof process?.run_id === 'string' && process.run_id
        ? process.run_id
        : operation.operationId
    const step = operation.currentStep || operation.step || ''
    const description = [step, operation.currentTool].filter(Boolean).join(' · ')
    return {
      runId,
      state: operation.state,
      description: description || '运行中的手动 Flow',
      source: 'operation',
    }
  }
  if (typeof process?.run_id === 'string' && process.run_id)
    return {
      runId: process.run_id,
      state: 'running',
      description: ui('运行中的 ECC 任务'),
      source: 'manifest',
    }
  return null
})
const status = shallowRef<RunnerPersistenceInfo>()
const persistence = computed(
  () => status.value && describePersistenceMode(status.value.persistenceMode),
)
const requested = () =>
  route.query.launch === '1'
    ? ''
    : typeof route.query.session === 'string'
      ? route.query.session
      : undefined
const {
  sessions,
  requestedSession,
  selected: session,
  sessionRef,
  busy,
  error,
  loading,
  perform,
  cancel,
  openLayout,
  refresh,
} = useRunnerSessions(
  () => projectRoot.value,
  (s): s is AutopilotSessionSnapshot => 'goalMode' in s,
  (s) => isActiveAutopilotStatus(s.status),
  requested,
)
const workspaceSessions = computed(() =>
  sessions.value.filter((item) => item.workspaceId === workspaceId.value),
)
// A terminal snapshot can drop activeJobId before ECC clears the operation or manifest.
const cancelledRunIds = ref(new Set<string>())
watch([projectRoot, workspaceId], () => cancelledRunIds.value.clear())
watch(session, (current, previous) => {
  if (
    current?.status !== 'cancelled' ||
    current.workspaceId !== workspaceId.value ||
    previous?.sessionId !== current.sessionId ||
    !ownsWorkspace(previous.status)
  )
    return
  if (previous.activeJobId) cancelledRunIds.value.add(previous.activeJobId)
  if (workspaceRun.value) cancelledRunIds.value.add(workspaceRun.value.runId)
})

// On a reload or delayed background update the original job ID may be unavailable.
const cancellationGraceMs = 30_000
const recentlyCancelled = ref(false)
watch(
  () => workspaceSessions.value.find((item) => item.status === 'cancelled')?.updatedAt,
  (updatedAt, _, cleanup) => {
    const age = updatedAt ? Date.now() - Date.parse(updatedAt) : Infinity
    recentlyCancelled.value = age >= 0 && age < cancellationGraceMs
    if (!recentlyCancelled.value) return
    const timer = setTimeout(() => {
      recentlyCancelled.value = false
    }, cancellationGraceMs - age)
    cleanup(() => clearTimeout(timer))
  },
)
const manualActiveRun = computed(() => {
  const run = workspaceRun.value
  if (!run || loading.value || cancelledRunIds.value.has(run.runId)) return null
  if (
    workspaceSessions.value.some(
      (item) =>
        ownsWorkspace(item.status) ||
        (item.status === 'cancelled' && item.activeJobId === run.runId),
    )
  )
    return null
  if (recentlyCancelled.value) return null
  const normalizedRoot = projectRoot.value ? normalizeLocalPath(projectRoot.value) : ''
  if (
    normalizedRoot &&
    background.runnerSessions?.some(
      (item) =>
        item.kind === 'autopilot' &&
        normalizeLocalPath(item.projectRoot) === normalizedRoot &&
        item.workspaceId === workspaceId.value &&
        ownsWorkspace(item.status as AutopilotStatus),
    )
  )
    return null
  return run
})
const active = computed(
  () => !!session.value && isActiveAutopilotStatus(session.value.status),
)
function positiveNumber(value: unknown): number | null {
  const num = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof num === 'number' && Number.isFinite(num) && num > 0 ? num : null
}
const useMpc66 = computed(() => manifest.value?.mpc?.contract_version === 'mpc66_v1')
const defaultFrequencyMhz = computed(() => {
  const design = manifest.value?.base_design
  const params = design?.parameters
  return (
    positiveNumber(params?.frequency_max) ??
    positiveNumber(params?.['Frequency max [MHz]']) ??
    positiveNumber(params?.['design.frequency_mhz']) ??
    positiveNumber(design?.frequency_mhz)
  )
})
const sessionWorkspacePath = computed(
  () =>
    manifest.value?.workspaces.find(
      (entry) =>
        entry.workspace_id === session.value?.workspaceId && entry.status !== 'archived',
    )?.workspace_path,
)
const designContext = computed(() => {
  const config = session.value?.config
  const design = manifest.value?.base_design
  const top = config?.topModule ?? design?.top_module
  const clock = config?.clockPort ?? design?.clock
  const frequency =
    session.value?.targetFrequencyMhz ??
    config?.frequencyMhz ??
    design?.frequency_mhz ??
    defaultFrequencyMhz.value
  return [
    top && ui('顶层') + ' ' + top,
    config?.noClock || (!config && !clock)
      ? ui('无时钟')
      : clock && ui('时钟') + ' ' + clock,
    frequency && frequency + ' MHz',
  ]
    .filter(Boolean)
    .join(' · ')
})
const plannerModel = computed(() => {
  if (session.value) return session.value.plannerModel
  const config = copilot.status?.config
  if (config?.sourceKind === 'offline') return null
  return config?.sourceKind === 'local-cli' ? config.localCliTool : config?.model
})
function stepLabel(id: string) {
  return stepTitleFor(normalizeAutopilotStepToken(id) || id)
}
function timelineSteps(steps: readonly unknown[]) {
  return steps.flatMap((step) => {
    if (
      !step ||
      typeof step !== 'object' ||
      !('name' in step) ||
      !('state' in step) ||
      typeof step.name !== 'string' ||
      typeof step.state !== 'string'
    )
      return []
    const state = normalizeFlowState(step.state)
    return state === 'skipped'
      ? []
      : [{ id: step.name, label: stepLabel(step.name), state }]
  })
}
// ECC clears activeJobId before diagnosis. The receipt still identifies the
// completed run, including when a failed session is reopened.
const runId = computed(() => {
  const current = session.value
  if (!current) return null
  if (current.status === 'diagnosing' || current.status === 'failed')
    return current.activeJobId ?? current.eccRunId
  return current.activeJobId
})
const polledSteps = shallowRef<ReturnType<typeof timelineSteps>>([])
const liveOperation = computed(() => {
  const current = session.value
  const path = sessionWorkspacePath.value
  if (!current?.activeJobId || !path || !active.value) return undefined
  const manifestRun = manifest.value?.runtime_processes?.[current.workspaceId]?.run_id
  return background.operations?.find(
    (operation) =>
      operation.state === 'running' &&
      !operation.cancelRequested &&
      (!operation.projectRoot ||
        normalizeLocalPath(operation.projectRoot) ===
          normalizeLocalPath(current.projectRoot)) &&
      (operation.workspaceDirectory
        ? normalizeLocalPath(operation.workspaceDirectory) === normalizeLocalPath(path)
        : operation.workspaceId === current.workspaceId) &&
      (operation.operationId === current.activeJobId ||
        manifestRun === current.activeJobId),
  )
})
const flowSteps = computed(() =>
  polledSteps.value.length
    ? polledSteps.value.map((step) => ({ ...step, label: stepLabel(step.id) }))
    : timelineSteps(liveOperation.value?.flow?.steps ?? []),
)
const activeStep = computed(() => {
  const running = flowSteps.value.find((step) => step.state === 'running')
  if (running) return running.id
  const operation = liveOperation.value
  const fallback =
    operation?.currentStep || operation?.ongoingSteps?.[0] || operation?.step
  if (!fallback) return null
  const token = normalizeAutopilotStepToken(fallback)
  const completed = flowSteps.value.some(
    (step) =>
      (step.state === 'succeeded' || step.state === 'warning') &&
      normalizeAutopilotStepToken(step.id) === token,
  )
  return completed ? null : fallback
})
const completedSteps = computed(
  () =>
    flowSteps.value.filter(
      (step) => step.state === 'succeeded' || step.state === 'warning',
    ).length,
)
const broadcastDetail = computed(() => {
  const current = session.value
  if (
    !current ||
    !active.value ||
    current.status === 'awaiting_decision' ||
    current.status === 'awaiting_credentials'
  )
    return ''
  if (current.status === 'diagnosing' || (!flowSteps.value.length && !activeStep.value))
    return liveAutopilotFallbackDetail(current)
  const prefix =
    current.repairRound > 0 ? ui('第 {0} 轮修复 ·', current.repairRound) + ' ' : ''
  const progress = flowSteps.value.length
    ? ui('已完成 {0} / {1} 步', completedSteps.value, flowSteps.value.length)
    : ''
  return activeStep.value
    ? ui(
        '{0}正在执行：{1}{2}',
        prefix,
        stepLabel(activeStep.value),
        progress ? `（${progress}）` : '',
      )
    : prefix + progress
})
function syncCurrentWorkspaceOverview() {
  const sessionPath = sessionWorkspacePath.value
  const currentPath = currentProject.value?.path
  if (
    !sessionPath ||
    !currentPath ||
    normalizeLocalPath(sessionPath) !== normalizeLocalPath(currentPath) ||
    typeof window === 'undefined' ||
    !window.ecosDesktop?.backendWorkspace
  )
    return
  if (backendSession.projection?.status !== 'idle') {
    void backendSession.refresh?.({ silent: true })
  }
}
function liveAutopilotFallbackDetail(current: AutopilotSessionSnapshot): string {
  const latestRepair = current.repairHistory?.at(-1)
  if (current.status === 'repairing' && current.repairRound > 0) {
    const action = latestRepair?.actionSummary
    return action
      ? ui(
          '第 {0} 轮修复已启动（{1}），正在等待 ECC 步骤进度…',
          current.repairRound,
          action,
        )
      : ui('第 {0} 轮修复已启动，正在等待 ECC 步骤进度…', current.repairRound)
  }
  if (current.status === 'diagnosing') return ui('正在分析最新结果并规划下一步修复方案…')
  if (current.activeJobId) return ui('已提交 ECC 运行任务，正在读取实时步骤进度…')
  return ''
}
watch(
  [
    () => session.value?.status,
    () => session.value?.activeJobId,
    () => session.value?.repairRound,
    () => session.value?.workspaceId,
  ],
  (
    [_nextStatus, _nextJob, _nextRound, nextWorkspace],
    [prevStatus, prevJob, prevRound, prevWorkspace],
  ) => {
    if (
      prevStatus === undefined &&
      prevJob === undefined &&
      prevRound === undefined &&
      prevWorkspace === undefined
    )
      return
    void background.refreshRunnerSessions?.()
    if (
      nextWorkspace &&
      prevWorkspace &&
      nextWorkspace !== prevWorkspace &&
      currentProject.value?.path
    ) {
      void discoverProjectForWorkspace(currentProject.value.path)
        .then((updated) => {
          if (updated) manifest.value = updated
        })
        .catch(() => {})
    }
    syncCurrentWorkspaceOverview()
  },
)
const flowScope = [
  runId,
  sessionWorkspacePath,
  () => currentProject.value?.path,
  () => session.value?.sessionId,
  () => session.value?.workspaceId,
] as const
watch(flowScope, () => {
  polledSteps.value = []
})
watch(
  [() => session.value?.status, ...flowScope] as const,
  ([status, jobId, sessionPath, currentPath], _, onCleanup) => {
    if (
      !jobId ||
      !currentPath ||
      !sessionPath ||
      normalizeLocalPath(sessionPath) !== normalizeLocalPath(currentPath) ||
      (!active.value && status !== 'failed') ||
      status === 'awaiting_decision' ||
      status === 'awaiting_credentials'
    )
      return
    let stopped = false
    let scopeRestored = false
    let lastFlowSignature = ''
    let timer: ReturnType<typeof setTimeout>
    onCleanup(() => {
      stopped = true
      clearTimeout(timer)
    })
    async function poll() {
      try {
        if (!scopeRestored && typeof restoreActiveWorkspaceFileScope === 'function') {
          scopeRestored = true
          await restoreActiveWorkspaceFileScope().catch(() => undefined)
          if (stopped) return
        }
        const flow = await readWorkspaceFlowResourceApi()
        if (stopped || !flow || !Array.isArray(flow.steps)) return
        if (
          (flow.run_id && flow.run_id !== jobId) ||
          (!flow.run_id && !session.value?.activeJobId)
        ) {
          polledSteps.value = []
          return
        }
        polledSteps.value = timelineSteps(flow.steps)
        const signature = `${activeStep.value ?? ''}:${completedSteps.value}/${flowSteps.value.length}`
        if (lastFlowSignature && signature !== lastFlowSignature)
          syncCurrentWorkspaceOverview()
        lastFlowSignature = signature
      } catch {
        // The flow may be replaced while a step finishes. Retry on the next poll.
      } finally {
        if (!stopped && status !== 'failed') timer = setTimeout(() => void poll(), 2000)
      }
    }
    void poll()
  },
  { immediate: true },
)
function openLiveLogs() {
  const running = session.value
  if (running)
    void perform(() =>
      openWorkspace(running.projectRoot, running.workspaceId, { tab: 'logs' }),
    )
}
function confirmCancellation() {
  if (active.value && window.confirm(ui('确定要取消当前正在运行的 AI 托管任务吗？')))
    void cancel()
}
// Dashboard links use one session URL. Resolve ownership before opening the tuning panel.
watch(requestedSession, (record) => {
  if (record && 'sourceWorkspaceId' in record)
    void router.replace({
      path: '/workspace/ai-tools',
      query: {
        tuning: record.sessionId,
        projectRoot: record.projectRoot,
        workspaceId: record.sourceWorkspaceId,
      },
    })
})
const credential = ref<HTMLInputElement>()
const needsKey = computed(
  () =>
    session.value?.status === 'awaiting_credentials' ||
    session.value?.pendingDecision?.kind === 'credentials_needed',
)
const contextError = ref('')
watch(
  () => currentProject.value?.path,
  async (path, _, cleanup) => {
    let stale = false
    cleanup(() => {
      stale = true
    })
    manifest.value = undefined
    contextError.value = ''
    if (!path) {
      contextError.value = '请先打开后端工作区。'
      return
    }
    try {
      const m = await discoverProjectForWorkspace(path)
      if (stale) return
      const entry = m && activeEntry(m, path)
      if (!m || !entry || m.project_type === 'frontend')
        throw Error(ui('请打开已注册到工程的后端工作区。'))
      workspaceId.value = entry.workspace_id
      manifest.value = m
    } catch (e) {
      if (!stale) contextError.value = String(e)
    }
  },
  { immediate: true },
)
async function inspect() {
  try {
    status.value = await aiRunnerApi.getStatus()
  } catch (e) {
    error.value = String(e)
  }
}
onMounted(() => {
  void inspect()
  if (!copilot.status) void copilot.refresh()
})
function select(id: string) {
  return router.replace({
    path: '/workspace/autopilot',
    query: {
      projectRoot: projectRoot.value,
      workspaceId: id
        ? (sessions.value.find((item) => item.sessionId === id)?.workspaceId ??
          workspaceId.value)
        : workspaceId.value,
      ...(id ? { session: id } : { launch: '1' }),
    },
  })
}
async function launch(input: AutopilotStartRequest) {
  const result = await perform(() => aiRunnerApi.startAutopilot(input))
  if (result) await select(result.sessionId)
}
function attachManualRun() {
  const run = manualActiveRun.value
  const root = projectRoot.value
  const workspace = workspaceId.value
  if (!run || !root || !workspace || busy.value || !status.value) return
  void launch({
    projectRoot: root,
    workspaceId: workspace,
    startMode: 'attach_active',
    attachRunId: run.runId,
    goalMode: 'safe_pass',
    searchMode: 'quick_converge',
    rtlPolicy: DEFAULT_AUTOPILOT_RTL_POLICY,
    ppaPreflight: false,
    useMpc66: useMpc66.value,
    budget: { ...LOCAL_SERVER_AUTOPILOT_BUDGET },
  })
}
async function returnToWorkspace(
  targetWorkspaceId = session.value?.workspaceId || workspaceId.value,
  targetProjectRoot = session.value?.projectRoot || projectRoot.value,
) {
  const currentPath = currentProject.value?.path
  const targetEntry = targetWorkspaceId
    ? manifest.value?.workspaces.find(
        (w) => w.workspace_id === targetWorkspaceId && w.status !== 'archived',
      )
    : undefined
  const sameWorkspace =
    Boolean(targetEntry?.workspace_path && currentPath) &&
    normalizeLocalPath(targetEntry!.workspace_path) === normalizeLocalPath(currentPath!)
  if (targetProjectRoot && targetWorkspaceId && !sameWorkspace) {
    try {
      await openWorkspace(targetProjectRoot, targetWorkspaceId, {})
      return
    } catch {
      // Fall back to the active workspace home when the target workspace is no longer available.
    }
  }
  await router.push('/workspace/home')
}
function askCopilot(prompt: string) {
  const sessionPath = sessionWorkspacePath.value
  const currentPath = currentProject.value?.path
  const targetPath =
    sessionPath &&
    currentPath &&
    normalizeLocalPath(sessionPath) === normalizeLocalPath(currentPath)
      ? currentPath
      : sessionPath
  copilot.openWithPrompt(prompt, targetPath)
}
function retry() {
  if (
    session.value &&
    manifest.value?.workspaces.some(
      (w) => w.workspace_id === session.value?.workspaceId && w.status !== 'archived',
    )
  )
    workspaceId.value = session.value.workspaceId
  void select('')
}
async function decide(optionId: string, offline = false) {
  const input = sessionRef.value
  if (!input) return
  const result = await perform(() =>
    aiRunnerApi.submitDecision({
      ...input,
      optionId,
      ...(offline ? { credentialsAction: 'fallback_offline' as const } : {}),
    }),
  )
  if (result && optionId === 'switch_expert') {
    await copilot.setExperienceMode('expert')
    await returnToWorkspace(result.workspaceId, result.projectRoot)
    return
  }
  if (result) {
    void background.refreshRunnerSessions?.()
    syncCurrentWorkspaceOverview()
  }
}
function choose(workspaceId: string) {
  const decision = session.value?.pendingDecision
  const option = decision?.options.find(
    (o) => o.kind === 'select_pareto' && (o.workspaceId ?? o.id) === workspaceId,
  )
  if (decision?.kind === 'pareto_choice' && option) decide(option.id)
  else error.value = '本次会话已结束方案选择，仍可查看版图。'
}
function resume() {
  const input = sessionRef.value
  const field = credential.value
  if (!input || !field) return
  const ephemeralKey = field.value.trim()
  field.value = ''
  if (ephemeralKey)
    void perform(
      () => aiRunnerApi.resumeWithCredentials({ ...input, ephemeralKey }),
      true,
    )
  else field.focus()
}
function signoff(id: string) {
  const root = projectRoot.value
  if (root) void perform(() => openWorkspace(root, id, { tab: 'signoff' }))
}
function reconnect() {
  error.value = ''
  inspect()
  refresh()
}
</script>
<template>
  <div class="autopilot wafer-grid-surface">
    <main>
      <header>
        <div class="title">
          <h1><i class="ri-rocket-line" /> {{ ui('AI Autopilot') }}</h1>
          <strong data-user-content>{{ manifest?.name }}</strong>
        </div>
        <div class="row">
          <span v-if="persistence" class="badge" :title="ui(persistence.detail)"
            ><i class="ri-server-line" /> {{ ui(persistence.label) }}</span
          >
          <button class="control" @click="returnToWorkspace()">
            <i class="ri-arrow-left-line" /> {{ ui('返回 Workspace') }}
          </button>
        </div>
      </header>
      <details v-if="status?.lingerEnabled === false">
        <summary>{{ ui('退出 Linux 登录后仍需运行？') }}</summary>
        {{ ui('请启用用户服务并执行') }} <code>loginctl enable-linger $USER</code>。
      </details>
      <p v-if="contextError" role="alert">{{ contextError }}</p>
      <div v-if="error" role="alert">
        {{ error }}
        <button class="control" @click="reconnect">{{ ui('重试连接') }}</button>
      </div>
      <section
        v-if="manualActiveRun"
        class="attach-banner"
        role="region"
        :aria-label="ui('检测到运行中的手动任务')"
      >
        <div class="attach-banner-copy">
          <strong>{{ ui('检测到运行中的手动 Flow') }}</strong>
          <p>
            {{ ui('检测到当前工作区 (') }}{{ workspaceId
            }}{{ ui(') 正在后台运行手动 Flow（') }}{{ manualActiveRun.runId
            }}{{ ui('）。切到此页面不会中断该任务，也不会自动接管。') }}
          </p>
          <small v-if="manualActiveRun.description">{{
            manualActiveRun.description
          }}</small>
        </div>
        <div class="attach-banner-actions">
          <button
            class="control attach-primary"
            :disabled="busy || !status"
            @click="attachManualRun"
          >
            {{ ui('立即交由 AI 接管当前运行') }}
          </button>
          <button class="control" @click="returnToWorkspace(workspaceId, projectRoot)">
            {{ ui('返回工作区查看实时日志') }}
          </button>
        </div>
      </section>
      <template v-if="manifest && projectRoot">
        <div class="row">
          <span v-if="designContext">{{ designContext }}</span>
          <span class="badge">{{
            plannerModel
              ? ui('模型') + ' ' + plannerModel
              : ui('离线确定性引擎 · 可直接运行')
          }}</span>
          <button v-if="active" class="control" :disabled="busy" @click="openLiveLogs">
            {{ ui('查看工作区实时日志') }}
          </button>
        </div>
        <div class="row">
          <label
            >{{ ui('Workspace') }}
            <select
              class="control"
              :value="session?.workspaceId ?? workspaceId"
              :disabled="busy || !!session"
              @change="workspaceId = ($event.target as HTMLSelectElement).value"
            >
              <option
                data-user-content
                v-if="
                  session &&
                  !manifest.workspaces.some(
                    (w) => w.workspace_id === session?.workspaceId,
                  )
                "
              >
                {{ session.workspaceId }}
              </option>
              <option
                v-for="w in manifest.workspaces.filter((w) => w.status !== 'archived')"
                :key="w.workspace_id"
                :value="w.workspace_id"
              >
                {{ w.workspace_id }}
              </option>
            </select>
          </label>
          <label
            >{{ ui('托管会话') }}
            <select
              class="control"
              :value="session?.sessionId ?? ''"
              :disabled="busy"
              @change="select(($event.target as HTMLSelectElement).value)"
            >
              <option value="">{{ ui('新建托管') }}</option>
              <option v-for="s in sessions" :key="s.sessionId" :value="s.sessionId">
                {{ s.workspaceId }} · {{ ui(autopilotStatusLabel(s.status)) }} ·
                {{ s.sessionId.slice(0, 8) }}
              </option>
            </select>
          </label>
          <button v-if="session" class="control" :disabled="busy" @click="select('')">
            {{ ui('＋ 新建托管') }}
          </button>
        </div>
        <p v-if="loading" role="status">{{ ui('正在连接托管服务…') }}</p>
        <template v-else-if="session">
          <div
            v-if="session.attachedFromManualJob || session.startMode === 'attach_active'"
            class="ai-row session-origin"
          >
            <span class="badge"
              ><i class="ri-links-line" /> {{ ui('已接管手动运行') }}</span
            >
          </div>
          <div
            v-else-if="session.startMode === 'resume_existing'"
            class="ai-row session-origin"
          >
            <span class="badge"><i class="ri-history-line" /> {{ ui('进度续接') }}</span>
          </div>
          <div v-if="session.scout" class="ai-row">
            <span class="wb-pill">{{
              scoutBadge(session.scout, session.config.noClock)
            }}</span>
            <span
              v-if="
                session.scout.status === 'failed' &&
                !session.config.noClock &&
                !Number.isFinite(session.scout.setupWnsNs)
              "
              >{{ ui('静态时序分析未完成') }}</span
            >
          </div>
          <AiAutopilotTimeline
            :session="session"
            :persistence-mode="status?.persistenceMode ?? session.persistenceMode"
            :busy="busy"
            :broadcast-detail="broadcastDetail"
            :active-step="activeStep"
            :completed-steps="completedSteps"
            :total-steps="flowSteps.length"
            :flow-steps="flowSteps"
            @cancel="confirmCancellation"
            @retry="retry"
          />
          <AiAutopilotDecisionCard
            :decision="session.pendingDecision"
            :status="session.status"
            :busy="busy"
            @choose="decide"
            @ask-ai="askCopilot"
            @provide-credentials="credential?.focus()"
            @fallback-offline="decide('fallback_offline', true)"
          />
          <form
            v-if="needsKey"
            :key="session.sessionId"
            class="row"
            @submit.prevent="resume"
          >
            <label
              >{{ ui('临时密钥（仅限本次会话内存）')
              }}<input
                ref="credential"
                class="control"
                type="password"
                autocomplete="off"
                maxlength="4096"
                required
                :disabled="busy"
            /></label>
            <button class="control" :disabled="busy">{{ ui('提交并继续') }}</button>
            <button
              class="control"
              type="button"
              :disabled="busy"
              @click="decide('fallback_offline', true)"
            >
              {{ ui('改用纯离线确定性引擎继续') }}
            </button>
          </form>
          <AiParetoFrontierCard
            v-if="session.paretoSolutions?.length"
            mode="autopilot"
            :solutions="session.paretoSolutions"
            :busy="busy"
            show-open-layout
            @select="choose($event.workspaceId)"
            @open-layout="openLayout"
          />
          <AiRtlAttributionCard
            v-if="session.rtlRecommendations?.length"
            :recommendations="session.rtlRecommendations"
            show-studio-action
            :busy="busy"
            @handoff-studio="
              openDesktopEntry('rtl_studio', projectRoot, $event.studioPromptHint)
            "
          />
          <AiDeliveryScorecard
            v-if="session.delivery"
            :delivery="session.delivery"
            :busy="busy"
            @open-layout="openLayout"
            @open-signoff="signoff"
            @export-signoff="signoff"
          />
        </template>
        <template v-else>
          <p v-if="requested() && !requestedSession" role="alert">
            {{ ui('当前工程中未找到该托管会话。') }}
          </p>
          <AutopilotLaunch
            :project-root="projectRoot"
            :workspace-id="workspaceId"
            :busy="busy || !status"
            :manual-active-run-id="manualActiveRun?.runId ?? null"
            :has-existing-progress="hasExistingProgress"
            :use-mpc66="useMpc66"
            :default-frequency-mhz="defaultFrequencyMhz"
            @start="launch"
          />
        </template>
      </template>
    </main>
  </div>
</template>
<style scoped>
.autopilot {
  overflow: auto;
  padding: clamp(14px, 3vw, 44px);
  font-size: 13px;
}
main {
  margin: auto;
  max-width: 1080px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  overflow-wrap: anywhere;
}
header,
.row,
.title,
label {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
header {
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 6px;
}
h1 {
  font-size: 23px;
  letter-spacing: -0.6px;
  margin: 0;
}
h1 i {
  color: var(--accent-ink);
}
strong {
  border-left: 1px solid var(--border-color);
  padding-left: 12px;
}
label,
details,
strong {
  color: var(--text-secondary);
  min-width: 0;
}
summary,
button,
select {
  cursor: pointer;
}
.control,
.badge {
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 7px 10px;
  color: var(--text-primary);
  background: var(--bg-secondary);
  font: inherit;
  max-width: 100%;
}
.badge {
  border-radius: 18px;
  font-size: 12px;
  color: var(--accent-ink);
  background: color-mix(in srgb, var(--accent-color) 10%, var(--bg-secondary));
}
button:hover {
  border-color: var(--accent-color);
}
[role='alert'] {
  color: var(--error-color);
}
.attach-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid color-mix(in srgb, var(--warning-color) 45%, var(--border-color));
  border-radius: 8px;
  background: color-mix(in srgb, var(--warning-color) 8%, var(--bg-secondary));
}
.attach-banner-copy {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.attach-banner-copy p,
.attach-banner-copy small {
  margin: 0;
  color: var(--text-secondary);
}
.attach-banner-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.attach-primary {
  border-color: var(--accent-color);
  background: var(--accent-color);
  color: var(--accent-contrast, #fff);
  font-weight: 600;
}
</style>
