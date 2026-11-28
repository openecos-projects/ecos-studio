<template>
  <div ref="root" class="background-tasks">
    <button
      ref="trigger"
      type="button"
      class="window-btn background-tasks-trigger"
      :class="{ active: open }"
      title="Background tasks"
      :aria-label="taskButtonLabel"
      :aria-expanded="open"
      @click.stop="toggle"
    >
      <i class="ri-progress-3-line" aria-hidden="true"></i>
      <Transition name="motion-icon">
        <span
          v-if="taskCount || attentionCount"
          class="background-tasks-badge motion-tabular"
          aria-hidden="true"
        >
          {{ taskCount ? (taskCount > 99 ? '99+' : taskCount) : '!' }}
        </span>
      </Transition>
    </button>
    <Transition name="motion-pop">
      <section
        v-if="open"
        class="background-tasks-popover"
        role="dialog"
        aria-label="Background tasks"
      >
        <header class="background-tasks-header">
          <strong>Background Tasks</strong>
          <span role="status" aria-live="polite">{{ taskCount }} active</span>
        </header>
        <div
          v-if="taskCount || attentionCount || episodeTasks.length"
          class="background-tasks-list"
        >
          <article
            v-for="episode in episodeTasks"
            :key="`optimization:${episode.episodeId}`"
            class="background-task-row"
          >
            <button
              type="button"
              class="background-task-main background-task-optimization"
              :title="taskTitle(episode.parentWorkspaceDirectory)"
              @click="openAgentProgress(episode)"
            >
              <span class="background-task-icon" aria-hidden="true">
                <i class="ri-sparkling-2-line"></i>
              </span>
              <span class="background-task-copy">
                <strong>{{ taskLabel(episode.parentWorkspaceDirectory) }}</strong>
                <span
                  >Agent optimization ·
                  {{
                    episode.cleanupState === 'available'
                      ? 'Candidate files'
                      : episodeProgress(episode)
                  }}</span
                >
              </span>
              <span class="background-task-meta">
                <span>{{ episodeStateLabel(episode.state) }}</span>
                <time>{{ episodeElapsedLabel(episode) }}</time>
              </span>
            </button>
            <AgentCandidateResult
              v-if="episode.bestCandidate || episode.state === 'completed'"
              :episode="episode"
              class="background-task-cleanup"
              @open-workspace="openSavedCandidate"
            />
            <AgentEpisodeDiagnostics
              v-if="
                episode.state === 'failed' ||
                episode.state === 'needs_attention' ||
                (episode.state === 'stopped' && episode.optimization.rejection_reason)
              "
              :episode="episode"
              class="background-task-cleanup"
            />
            <AgentCandidateCleanup
              v-if="episode.cleanupState === 'available'"
              :episode-id="episode.episodeId"
              class="background-task-cleanup"
            />
          </article>

          <article
            v-for="operation in operations"
            :key="`${operation.workspaceId}:${operation.operationId}`"
            class="background-task-row"
          >
            <button
              type="button"
              class="background-task-main"
              :title="taskTitle(operation.workspaceDirectory)"
              @click="inspect(operation)"
            >
              <span class="background-task-icon" aria-hidden="true">
                <i class="ri-play-circle-line"></i>
              </span>
              <span class="background-task-copy">
                <strong>{{ taskLabel(operation.workspaceDirectory) }}</strong>
                <span>{{ operationStepLabel(operation) || 'Preparing Flow' }}</span>
              </span>
              <span class="background-task-meta">
                <span>{{
                  operation.cancelRequested ? 'Cancelling' : stateLabel(operation.state)
                }}</span>
                <time>{{ elapsedLabel(operation.createdAt) }}</time>
              </span>
            </button>
            <button
              v-if="operation.interruptibility !== 'forbidden'"
              type="button"
              class="background-task-cancel"
              title="Cancel Flow"
              aria-label="Cancel Flow"
              :disabled="operation.cancelRequested"
              @click.stop="cancel(operation)"
            >
              <i class="ri-stop-circle-line" aria-hidden="true"></i>
            </button>
          </article>

          <article
            v-for="creation in creationTasks"
            :key="creation.creationId"
            class="background-task-row"
          >
            <div
              class="background-task-main background-task-static"
              :title="taskTitle(creation.targetDirectory, creation.projectRoot)"
            >
              <span class="background-task-icon" aria-hidden="true">
                <i
                  :class="
                    creation.status === 'active'
                      ? 'ri-folder-add-line'
                      : 'ri-error-warning-line'
                  "
                ></i>
              </span>
              <span class="background-task-copy">
                <strong>{{
                  taskLabel(creation.targetDirectory, creation.projectRoot)
                }}</strong>
                <span>{{
                  creation.issue ||
                  (creation.status === 'active'
                    ? 'Creating Workspace'
                    : 'Creation needs recovery')
                }}</span>
              </span>
              <span class="background-task-meta">
                <span>{{
                  creation.status === 'active' ? 'Submitted' : 'Needs attention'
                }}</span>
                <span>{{ creation.stage || 'Invalid journal' }}</span>
              </span>
            </div>
            <button
              v-if="creation.status === 'unfinished'"
              type="button"
              class="background-task-retry"
              title="Discard creation record"
              :disabled="discardingCreation"
              @click="openDiscardCreation(creation)"
            >
              Discard record
            </button>
          </article>

          <article
            v-for="finalization in finalizations"
            :key="`finalization:${finalization.workspaceHandle}`"
            class="background-task-row"
          >
            <div
              class="background-task-main background-task-static"
              :title="taskTitle(finalization.workspaceDirectory)"
            >
              <span class="background-task-icon" aria-hidden="true">
                <i
                  :class="
                    finalization.state === 'snapshot-failed'
                      ? 'ri-error-warning-line'
                      : 'ri-save-3-line'
                  "
                ></i>
              </span>
              <span class="background-task-copy">
                <strong>{{ taskLabel(finalization.workspaceDirectory) }}</strong>
                <span>{{ finalization.issue || 'Saving final Workspace snapshot' }}</span>
              </span>
              <span class="background-task-meta">
                <span>{{
                  finalization.state === 'snapshot-failed'
                    ? 'Needs attention'
                    : 'Finalizing'
                }}</span>
              </span>
            </div>
            <button
              v-if="finalization.state === 'snapshot-failed'"
              type="button"
              class="background-task-retry"
              title="Retry Snapshot"
              :disabled="retryingHandle === finalization.workspaceHandle"
              @click.stop="retrySnapshot(finalization.workspaceHandle)"
            >
              Retry
            </button>
          </article>
        </div>

        <div v-else class="background-tasks-empty">No background tasks</div>
      </section>
    </Transition>
    <dialog
      ref="discardDialog"
      class="background-task-discard-dialog"
      :aria-labelledby="discardTitleId"
      :aria-describedby="discardDetailId"
      @close="confirmDiscardCreation"
    >
      <h2 :id="discardTitleId">Discard this creation record?</h2>
      <p :id="discardDetailId">
        This clears the recovery record for <strong>{{ discardTargetLabel }}</strong>
        and removes any registrations made by this attempt. Workspace files are kept.
      </p>
      <form method="dialog" class="background-task-discard-actions">
        <button type="submit" value="cancel" autofocus>Cancel</button>
        <button type="submit" value="discard">Discard record</button>
      </form>
    </dialog>
  </div>
</template>

<script setup lang="ts">
import { operationStepLabel } from '@/utils/operationStepLabel'
import type {
  DesktopAgentOptimizationEpisodeState,
  DesktopAgentOptimizationEpisodeSummary,
  DesktopAgentRetainedWorkspace,
  EccBackgroundOperation,
  EccBackgroundWorkspaceCreation,
  EccRuntimeOperationState,
} from '@ecos-studio/shared'
import { storeToRefs } from 'pinia'
import { computed, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import { useRouter } from 'vue-router'
import AgentCandidateCleanup from '@/components/AgentCandidateCleanup.vue'
import AgentCandidateResult from '@/components/AgentCandidateResult.vue'
import AgentEpisodeDiagnostics from '@/components/AgentEpisodeDiagnostics.vue'
import { backgroundTaskIdentityLabel } from '@/components/backgroundTaskIdentity'
import { useWorkspace } from '@/composables/useWorkspace'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { useOptimizationEpisodeStore } from '@/stores/optimizationEpisodeStore'
import { useAgentShellStore } from '@/stores/agentShellStore'
import { useMessageStore } from '@/stores/messageStore'
import { resolveAgentTabContext } from '@/stores/agentTabContext'
import { useNotificationStore } from '@/stores/notificationStore'
import { discoverProjectForWorkspace } from '@/utils/projectManagementRead'
import {
  resolveProjectRouteContextForWorkspace,
  workspaceRouteQueryFromProjectContext,
  type ProjectRouteContext,
} from '@/utils/projectManifestRegistration'
import { useWorkspaceCreation } from '@/utils/workspaceNavigation'

const router = useRouter()
const store = useBackgroundOperationStore()
const optimizationEpisodes = useOptimizationEpisodeStore()
const agentShell = useAgentShellStore()
const messageStore = useMessageStore()
const notifications = useNotificationStore()
const { currentProject, openProject, showToast } = useWorkspace()
const { creations, finalizations, operations } = storeToRefs(store)
const { episodes } = storeToRefs(optimizationEpisodes)
const workspaceCreation = useWorkspaceCreation()
const open = ref(false)
const root = ref<HTMLElement | null>(null)
const trigger = ref<HTMLButtonElement | null>(null)
const now = ref(Date.now())
let clock: ReturnType<typeof setInterval> | null = null
const retryingHandle = ref('')
const discardDialog = ref<HTMLDialogElement | null>(null)
const discardTitleId = useId()
const discardDetailId = useId()
const discardTarget = ref<PresentedCreation | null>(null)
const discardingCreation = ref(false)
const discardTargetLabel = computed(() => {
  const creation = discardTarget.value
  return creation ? taskLabel(creation.targetDirectory, creation.projectRoot) : ''
})
const topbarOverlayEvent = 'ecos-topbar-overlay-open'
const openAgentProgressEvent = 'ecos-open-agent-progress'
const designOwners = ref<Record<string, string>>({})

type PresentedCreation = EccBackgroundWorkspaceCreation & {
  local?: boolean
  targetDirectory: string
}
const creationTasks = computed<PresentedCreation[]>(() => {
  const projected = creations.value.filter(
    (
      creation,
    ): creation is EccBackgroundWorkspaceCreation & { targetDirectory: string } =>
      creation.status !== 'recovered' && Boolean(creation.targetDirectory),
  )
  const local = workspaceCreation.value
  if (
    !local ||
    projected.some(
      (creation) =>
        normalizePath(creation.targetDirectory) === normalizePath(local.targetPath),
    )
  )
    return projected
  return [
    ...projected,
    {
      creationId: `local:${local.token}`,
      local: true,
      stage: 'intent-recorded',
      status: 'active',
      targetDirectory: local.targetPath,
      updatedAt: Date.now(),
    },
  ]
})
const terminalEpisodeStates = new Set<DesktopAgentOptimizationEpisodeState>([
  'completed',
  'failed',
  'stopped',
])
const activeEpisodeTasks = computed(() =>
  episodes.value.filter((episode) => !terminalEpisodeStates.has(episode.state)),
)
const episodeTasks = computed(() => [
  ...activeEpisodeTasks.value,
  ...episodes.value.filter(
    (episode) =>
      terminalEpisodeStates.has(episode.state) &&
      episode.cleanupState !== 'completed' &&
      (episode.state !== 'stopped' ||
        episode.cleanupState === 'available' ||
        episode.bestCandidate ||
        episode.optimization.rejection_reason),
  ),
])
const taskCount = computed(
  () =>
    operations.value.length +
    activeEpisodeTasks.value.filter(
      (episode) => !['interrupted', 'needs_attention'].includes(episode.state),
    ).length +
    creationTasks.value.filter((creation) => creation.status === 'active').length,
)
const attentionCount = computed(
  () =>
    finalizations.value.length +
    activeEpisodeTasks.value.filter((episode) =>
      ['interrupted', 'needs_attention'].includes(episode.state),
    ).length +
    creationTasks.value.filter((creation) => creation.status !== 'active').length,
)
const taskButtonLabel = computed(() => {
  const attention = attentionCount.value ? `, ${attentionCount.value} need attention` : ''
  return `Background tasks, ${taskCount.value} active${attention}`
})
const identityDirectories = computed(() => [
  ...new Set(
    [
      ...operations.value.map((operation) => operation.workspaceDirectory),
      ...creationTasks.value.map((creation) => creation.targetDirectory),
      ...finalizations.value.map((finalization) => finalization.workspaceDirectory),
      ...episodeTasks.value.map((episode) => episode.parentWorkspaceDirectory),
    ]
      .map(normalizePath)
      .filter(Boolean),
  ),
])
watch(open, (isOpen) => {
  if (clock) clearInterval(clock)
  clock = isOpen ? setInterval(() => (now.value = Date.now()), 1000) : null
})
watch(
  identityDirectories,
  (directories) => {
    void resolveDesignOwners(directories)
  },
  { immediate: true },
)

function toggle(): void {
  if (open.value) {
    open.value = false
    return
  }
  openTasks()
}

function openTasks(): void {
  document.dispatchEvent(
    new CustomEvent(topbarOverlayEvent, { detail: 'background-tasks' }),
  )
  open.value = true
  void store.refresh()
  void optimizationEpisodes.refresh()
}

function handleOverlay(event: Event): void {
  open.value = (event as CustomEvent<string>).detail === 'background-tasks'
}

function inspect(operation: EccBackgroundOperation): void {
  open.value = false
  void openWorkspace(operation.workspaceDirectory)
}

function openAgentProgress(episode: DesktopAgentOptimizationEpisodeSummary): void {
  agentShell.revealOptimizationSession(episode.agentSessionId)
  if (!agentShell.tabs.some((tab) => tab.id === episode.agentSessionId)) {
    agentShell.createTab(
      resolveAgentTabContext({
        shell: 'workspace',
        currentWorkspacePath: episode.parentWorkspaceDirectory,
      }),
      { id: episode.agentSessionId },
    )
  } else {
    agentShell.activateTab(episode.agentSessionId)
  }
  messageStore.upsertOptimizationProjection(
    episode.agentSessionId,
    episode.optimization,
    episode.rounds,
  )
  agentShell.openHomeAgent()
  agentShell.openWorkspaceAgent()
  open.value = false
}

function openAgentProgressFromNotification(event: Event): void {
  const sessionId = (event as CustomEvent<string>).detail
  const episode = episodes.value.find((item) => item.agentSessionId === sessionId)
  if (episode) openAgentProgress(episode)
}

function episodeProgress(episode: DesktopAgentOptimizationEpisodeSummary): string {
  const completed = episode.optimization.calibration_completed
  const required = episode.optimization.calibration_required
  if (required && completed !== undefined) return `Replay ${completed}/${required}`
  if (episode.turnCount) return `Turn ${episode.turnCount}`
  return (episode.optimization.phase ?? episode.state).replace(/_/g, ' ')
}

function episodeStateLabel(state: DesktopAgentOptimizationEpisodeState): string {
  if (state === 'needs_attention') return 'Needs attention'
  return `${state.charAt(0).toUpperCase()}${state.slice(1).replace(/_/g, ' ')}`
}

function openSavedCandidate(workspace: DesktopAgentRetainedWorkspace) {
  open.value = false
  return openWorkspace(workspace.directory, { projectRoot: workspace.projectRoot })
}

async function openWorkspace(
  workspacePath: string,
  projectContext?: ProjectRouteContext,
): Promise<void> {
  const normalizedPath = normalizePath(workspacePath)
  const originWorkspacePath = normalizePath(currentProject.value?.path ?? '')
  if (originWorkspacePath === normalizedPath) {
    await navigateToWorkspace(normalizedPath, projectContext)
    return
  }
  const workspaceName = taskLabel(normalizedPath)
  const success = await openProject(
    {
      id: normalizedPath,
      name: workspaceName,
      path: normalizedPath,
      lastOpened: new Date(),
    },
    {
      projectContext,
      shouldActivate: () =>
        normalizePath(currentProject.value?.path ?? '') === originWorkspacePath,
    },
  )
  if (success && normalizePath(currentProject.value?.path ?? '') === normalizedPath) {
    await navigateToWorkspace(normalizedPath, projectContext)
    return
  }
  if (
    !success &&
    normalizePath(currentProject.value?.path ?? '') === originWorkspacePath
  ) {
    showToast({
      severity: 'warn',
      summary: 'Workspace not opened',
      detail: `${normalizedPath} is not available yet.`,
    })
  }
}

async function navigateToWorkspace(
  workspacePath: string,
  context?: ProjectRouteContext,
): Promise<void> {
  const projectContext =
    context ?? (await resolveProjectRouteContextForWorkspace(workspacePath))
  await router.push({
    path: '/workspace/home',
    query: workspaceRouteQueryFromProjectContext(workspacePath, projectContext),
  })
}

async function cancel(operation: EccBackgroundOperation): Promise<void> {
  if (
    operation.cancelRequested ||
    operation.interruptibility === 'forbidden' ||
    !confirm(
      `Cancel the Flow running in ${taskLabel(operation.workspaceDirectory)}?\n\nThe Runtime will stop at the next supported cancellation boundary.`,
    )
  ) {
    return
  }
  try {
    await store.cancelOperation(operation)
  } catch (error) {
    notifications.addNotification({
      key: `background-cancel:${operation.operationId}`,
      message: error instanceof Error ? error.message : String(error),
      severity: 'error',
      title: 'Flow cancellation failed',
    })
  }
}

async function retrySnapshot(workspaceHandle: string): Promise<void> {
  if (retryingHandle.value) return
  retryingHandle.value = workspaceHandle
  try {
    await store.retryFinalSnapshot(workspaceHandle)
  } catch (error) {
    notifications.addNotification({
      key: `snapshot-retry:${workspaceHandle}`,
      message: error instanceof Error ? error.message : String(error),
      severity: 'error',
      title: 'Snapshot retry failed',
    })
  } finally {
    retryingHandle.value = ''
  }
}

function openDiscardCreation(creation: PresentedCreation): void {
  discardTarget.value = creation
  discardDialog.value?.showModal()
}

async function confirmDiscardCreation(): Promise<void> {
  const dialog = discardDialog.value
  const creation = discardTarget.value
  if (!dialog || !creation) return
  const confirmed = dialog.returnValue === 'discard'
  dialog.returnValue = ''
  discardTarget.value = null
  if (!confirmed) return

  discardingCreation.value = true
  try {
    await store.abandonCreation(creation.creationId)
  } catch (error) {
    showToast({
      severity: 'error',
      summary: 'Could not discard creation record',
      detail: error instanceof Error ? error.message : String(error),
    })
  } finally {
    discardingCreation.value = false
  }
}

function taskLabel(path: string, projectRoot?: string): string {
  const workspacePath = normalizePath(path)
  return backgroundTaskIdentityLabel({
    owner: designOwners.value[workspacePath],
    projectRoot,
    workspacePath,
  })
}

function taskTitle(path: string, projectRoot?: string): string {
  const workspacePath = normalizePath(path)
  const label = taskLabel(workspacePath, projectRoot)
  return label === workspacePath ? workspacePath : `${label}\n${workspacePath}`
}

async function resolveDesignOwners(directories: string[]): Promise<void> {
  const pending = directories.filter((directory) => !(directory in designOwners.value))
  if (pending.length === 0) return
  const resolved = await Promise.all(
    pending.map(async (directory) => {
      try {
        const manifest = await discoverProjectForWorkspace(directory)
        const listed = manifest?.workspaces.some(
          (workspace) => normalizePath(workspace.workspace_path) === directory,
        )
        const owner = listed ? (manifest?.name || '').trim() : ''
        return [directory, owner] as const
      } catch {
        return [directory, ''] as const
      }
    }),
  )
  const next = { ...designOwners.value }
  for (const [directory, owner] of resolved) next[directory] = owner
  designOwners.value = next
}

function normalizePath(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  if (normalized.endsWith('/') && normalized.length > 1) return normalized.slice(0, -1)
  return normalized
}

function stateLabel(state: EccRuntimeOperationState): string {
  return state === 'queued' ? 'Queued' : 'Running'
}

function episodeElapsedLabel(episode: DesktopAgentOptimizationEpisodeSummary): string {
  const end = terminalEpisodeStates.has(episode.state)
    ? (episode.finishedAt ?? episode.updatedAt)
    : now.value
  return elapsedLabel(episode.startedAt, end)
}

function elapsedLabel(timestamp: number, end = now.value): string {
  const startedAt = timestamp < 1_000_000_000_000 ? timestamp * 1000 : timestamp
  const seconds = Math.max(0, Math.floor((end - startedAt) / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function closeFromDocument(event: MouseEvent): void {
  if (open.value && !root.value?.contains(event.target as Node)) open.value = false
}

function closeFromKeyboard(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !open.value) return
  if (event.target instanceof Element && event.target.closest('dialog:modal')) return
  open.value = false
  trigger.value?.focus()
}

onMounted(() => {
  try {
    void store.start()
  } catch {
    // Browser-only component tests and degraded shells have no desktop bridge.
  }
  void optimizationEpisodes.start()
  document.addEventListener('click', closeFromDocument)
  document.addEventListener('keydown', closeFromKeyboard)
  document.addEventListener(topbarOverlayEvent, handleOverlay)
  document.addEventListener(openAgentProgressEvent, openAgentProgressFromNotification)
})

onUnmounted(() => {
  if (clock) clearInterval(clock)
  document.removeEventListener('click', closeFromDocument)
  document.removeEventListener('keydown', closeFromKeyboard)
  document.removeEventListener(topbarOverlayEvent, handleOverlay)
  document.removeEventListener(openAgentProgressEvent, openAgentProgressFromNotification)
})
</script>

<style scoped src="./backgroundTasksButton.css"></style>
