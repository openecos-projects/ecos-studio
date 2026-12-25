<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { normalizeLocalPath } from '@ecos-studio/shared'
import { getActivePinia } from 'pinia'
import { computed, inject, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useRunnerWorkspace } from '@/modules/ai/runnerWorkspace'
import type { RunnerActiveOperationSummary } from '@ecos-studio/shared'
import DesktopStartHub from '@/modules/ai/entry/DesktopStartHub.vue'
import CliInstallerCard from '@/components/CliInstallerCard.vue'
import PdkTierPanel from '@/components/PdkTierPanel.vue'
import DashboardActivityPanel from '@/components/dashboard/DashboardActivityPanel.vue'
import DashboardProjectGrid from '@/components/dashboard/DashboardProjectGrid.vue'
import DashboardQuickStartGrid from '@/components/dashboard/DashboardQuickStartGrid.vue'
import DashboardReadinessStrip from '@/components/dashboard/DashboardReadinessStrip.vue'
import DashboardResumeHero from '@/components/dashboard/DashboardResumeHero.vue'
import {
  buildDashboardAttentionQueue,
  dashboardHistory,
  groupDashboardProjects,
  resolveResumeHero,
  summarizeDashboardOverview,
  summarizeResourceReadiness,
  type DashboardProjectAction,
} from '@/components/dashboard/dashboardModel'
import { readDashboardLiveSnapshot } from '@/components/dashboard/dashboardLiveSnapshot'
import { useDashboardProjectContexts } from '@/components/dashboard/useDashboardProjectContexts'
import { recentProjectSnapshot } from '@/composables/recentProjectSnapshot'
import { useWorkspace } from '@/composables/useWorkspace'
import { useI18n } from '@/i18n'
import { SHELL_ACTIONS_KEY } from '@/shell/shellActions'
import { useShellWorkspaceNavigation } from '@/shell/useShellWorkspaceNavigation'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { usePluginStore } from '@/stores/pluginStore'
import type { Project } from '@/types'
import '@/components/dashboard/dashboard.css'

const router = useRouter()
const { t, locale } = useI18n()
const shell = inject(SHELL_ACTIONS_KEY, null)
const pluginStore = usePluginStore()
const background = useBackgroundOperationStore()
const session = getActivePinia() ? useBackendWorkspaceSession() : null
const { currentProject, recentProjects } = useWorkspace()
const { openWorkspace, openingWorkspace } = useShellWorkspaceNavigation()
const openRunnerWorkspace = useRunnerWorkspace()
const resumeError = ref('')
async function resumeRunner(s: RunnerActiveOperationSummary) {
  resumeError.value = ''
  try {
    await openRunnerWorkspace(
      s.projectRoot,
      s.workspaceId,
      s.kind === 'tuning' ? { tuning: s.sessionId } : { session: s.sessionId },
      s.kind === 'tuning' ? 'tuning' : true,
    )
  } catch (e) {
    resumeError.value = String(e)
  }
}
const resourcesReady = ref(false)

function enrichProject(project: Project): Project {
  const committed = session?.committedOverview?.(project.path)
  if (!committed) return project
  const snapshot = recentProjectSnapshot(committed)
  return {
    ...project,
    status: snapshot.status ?? project.status,
    totalSteps: snapshot.totalSteps ?? project.totalSteps,
    completedSteps: snapshot.completedSteps ?? project.completedSteps,
    currentStep: snapshot.currentStep ?? project.currentStep,
    totalRuntime: snapshot.totalRuntime ?? project.totalRuntime,
    pdk: snapshot.pdk ?? project.pdk,
    topModule: snapshot.topModule ?? project.topModule,
    frequencyTarget: snapshot.frequencyTarget ?? project.frequencyTarget,
    coreUtilization: snapshot.coreUtilization ?? project.coreUtilization,
  }
}

const resume = computed(() => {
  const resolved = resolveResumeHero({
    activeOperations: background.operations,
    currentProject: currentProject.value,
    recentProjects: recentProjects.value,
  })
  if (!resolved) return null
  const project = enrichProject(resolved.project)
  return resolved.kind === 'running'
    ? { ...resolved, project, stepLabel: resolved.stepLabel || project.currentStep || '' }
    : { ...resolved, project }
})
const history = computed(() =>
  dashboardHistory(recentProjects.value.map(enrichProject), resume.value),
)
const runningPaths = computed(
  () =>
    new Set(
      background.operations
        .filter(({ state }) => state === 'running')
        .map(({ workspaceDirectory }) => workspaceDirectory),
    ),
)
const projectContexts = useDashboardProjectContexts(() => history.value)
const focusContext = computed(() =>
  resume.value
    ? projectContexts.get(normalizeLocalPath(resume.value.project.path))
    : undefined,
)
const projectGroups = computed(() =>
  groupDashboardProjects(history.value, {
    runningPaths: runningPaths.value,
    projectContexts,
  }),
)
const activity = computed(() => ({
  activeOperations: [...background.operations, ...background.outcomes],
  recentProjects: history.value,
  runningPaths: runningPaths.value,
}))
const attentionItems = computed(() => buildDashboardAttentionQueue(activity.value))
const overview = computed(() =>
  summarizeDashboardOverview({
    ...activity.value,
    totalProjects: projectGroups.value.totalProjects,
  }),
)
const liveSnapshot = computed(() =>
  readDashboardLiveSnapshot(
    session,
    currentProject.value?.path,
    resume.value?.project.path,
  ),
)
const readiness = computed(() =>
  summarizeResourceReadiness(
    resourcesReady.value || pluginStore.resources.length
      ? pluginStore.resources
      : undefined,
    pluginStore.error,
  ),
)

onMounted(async () => {
  await pluginStore.fetchTools({ silent: true })
  resourcesReady.value = true
})

function openProjectRow(project: Project, action: DashboardProjectAction): void {
  void openWorkspace(project, {
    debug: action === 'debug_failed',
    tab: action === 'debug_failed' ? 'logs' : undefined,
  })
}

function openFocusWorkspace(project: Project): void {
  const debug =
    resume.value?.kind !== 'running' &&
    project.status !== 'running' &&
    (project.status === 'failed' || project.status === 'warning')
  openProjectRow(project, debug ? 'debug_failed' : 'open')
}

function openProjectHub(projectRoot: string): void {
  void router.push({ path: '/projects', query: { projectRoot } })
}

function navigate(path: string): void {
  void router.push(path)
}
</script>

<template>
  <main class="studio-dashboard">
    <div class="dashboard-layout">
      <header class="dashboard-heading-row">
        <div class="dashboard-heading-title">
          <h1>ECOS Studio</h1>
          <div
            v-if="overview.projectCount || overview.runningCount"
            class="dashboard-overview"
          >
            <span v-if="overview.runningCount" class="dashboard-chip" data-tone="running">
              {{
                locale === 'zh-CN'
                  ? `${overview.runningCount} 项运行中`
                  : `${overview.runningCount} running`
              }}
            </span>
            <span
              v-if="overview.attentionCount"
              class="dashboard-chip"
              data-tone="warning"
            >
              {{
                locale === 'zh-CN'
                  ? `${overview.attentionCount} 项需关注`
                  : `${overview.attentionCount} need attention`
              }}
            </span>
            <span v-if="overview.projectCount" class="dashboard-chip">
              {{
                locale === 'zh-CN'
                  ? `${overview.projectCount} 个项目`
                  : `${overview.projectCount} ${overview.projectCount === 1 ? 'project' : 'projects'}`
              }}
            </span>
          </div>
        </div>
        <div class="dashboard-actions">
          <button
            class="dashboard-button"
            type="button"
            @click="shell?.openNewBackendWizard()"
          >
            <i class="ri-add-line" aria-hidden="true" />{{ t('shellNewBackend') }}
          </button>
          <button class="dashboard-button" type="button" @click="navigate('/projects')">
            <i class="ri-folder-open-line" aria-hidden="true" />
            {{ locale === 'zh-CN' ? '打开 / 导入项目' : 'Open / Import Project' }}
          </button>
        </div>
      </header>
      <section v-if="background.runnerSessions?.length" class="dashboard-actions">
        <strong>{{
          background.runnerSessions.every((s) => s.persistenceMode !== 'window_bound')
            ? ui('后台 AI 托管任务（关窗不中断）')
            : ui('AI 托管任务')
        }}</strong>
        <button
          v-for="s in background.runnerSessions"
          :key="s.sessionId"
          class="dashboard-button"
          :title="s.projectRoot"
          @click="resumeRunner(s)"
        >
          {{ s.kind === 'autopilot' ? ui('Autopilot') : ui('自动调参') }} ·
          {{ s.projectRoot.split('/').pop() }} / {{ s.workspaceId }}
          {{ ui('· 继续查看') }}
        </button>
        <span v-if="resumeError" role="alert">{{ resumeError }}</span>
      </section>
      <DesktopStartHub v-if="resume?.kind !== 'running'" />
      <template v-if="resume || projectGroups.groups.length">
        <div class="dashboard-bento" :class="{ 'dashboard-bento--single': !resume }">
          <DashboardResumeHero
            :resume="resume"
            :busy="openingWorkspace"
            :project-name="focusContext?.projectName"
            :project-root="focusContext?.projectRoot"
            :live-snapshot="liveSnapshot"
            @open-workspace="openFocusWorkspace"
            @open-logs="openWorkspace($event, { tab: 'logs' })"
            @open-analysis="openWorkspace($event, { tab: 'analysis' })"
            @open-project="openProjectHub"
          />
          <DashboardActivityPanel
            :attention-items="attentionItems"
            :busy="openingWorkspace"
            @open-workspace="openProjectRow"
            @new-backend="shell?.openNewBackendWizard()"
            @open-frontend="navigate('/fe')"
            @open-templates="navigate('/mpc')"
          />
        </div>
        <DesktopStartHub v-if="resume?.kind === 'running'" />
        <DashboardProjectGrid
          :groups="projectGroups.groups"
          :total-projects="projectGroups.totalProjects"
          :busy="openingWorkspace"
          @open-workspace="openProjectRow"
          @open-project="openProjectHub"
          @open-projects="navigate('/projects')"
        />
      </template>
      <DashboardQuickStartGrid
        v-else
        @open-frontend="navigate('/fe')"
        @new-backend="shell?.openNewBackendWizard()"
      />
      <footer class="dashboard-footer">
        <DashboardReadinessStrip
          :readiness="readiness"
          @open-resources="navigate('/tools')"
          @open-doctor="shell?.openDoctor()"
        />
        <PdkTierPanel compact @open="navigate('/tools')"
          ><CliInstallerCard compact
        /></PdkTierPanel>
      </footer>
    </div>
  </main>
</template>
