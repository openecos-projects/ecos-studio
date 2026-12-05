<script setup lang="ts">
import { computed, inject, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import CliInstallerCard from '@/components/CliInstallerCard.vue'
import DashboardProjectTable from '@/components/dashboard/DashboardProjectTable.vue'
import DashboardQuickStartGrid from '@/components/dashboard/DashboardQuickStartGrid.vue'
import DashboardReadinessStrip from '@/components/dashboard/DashboardReadinessStrip.vue'
import DashboardResumeHero from '@/components/dashboard/DashboardResumeHero.vue'
import {
  resolveResumeHero,
  summarizeResourceReadiness,
  type DashboardProjectAction,
} from '@/components/dashboard/dashboardModel'
import { useWorkspace } from '@/composables/useWorkspace'
import { useI18n } from '@/i18n'
import { SHELL_ACTIONS_KEY } from '@/shell/shellActions'
import { useShellWorkspaceNavigation } from '@/shell/useShellWorkspaceNavigation'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { usePluginStore } from '@/stores/pluginStore'
import type { Project } from '@/types'
import '@/components/dashboard/dashboard.css'

const router = useRouter()
const { t } = useI18n()
const shell = inject(SHELL_ACTIONS_KEY, null)
const pluginStore = usePluginStore()
const background = useBackgroundOperationStore()
const { currentProject, recentProjects } = useWorkspace()
const { openWorkspace, openingWorkspace } = useShellWorkspaceNavigation()
const resourcesReady = ref(false)
const resume = computed(() =>
  resolveResumeHero({
    activeOperations: background.operations,
    currentProject: currentProject.value,
    recentProjects: recentProjects.value,
  }),
)
const runningPaths = computed(
  () =>
    new Set(
      background.operations
        .filter(({ state }) => state === 'running')
        .map(({ workspaceDirectory }) => workspaceDirectory),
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
  void openWorkspace(project, { debug: action === 'debug_failed' })
}

function navigate(path: string): void {
  void router.push(path)
}
</script>

<template>
  <main class="studio-dashboard h-full overflow-y-auto">
    <div class="mx-auto grid w-full max-w-6xl gap-5 px-4 py-5 sm:px-7 sm:py-7">
      <header class="dashboard-heading-row">
        <h1 class="flex items-center gap-2 text-lg font-semibold tracking-tight">
          <i class="ri-cpu-line text-(--accent-ink)" aria-hidden="true" />ECOS Studio
        </h1>
        <span v-if="!resume" class="text-sm text-(--text-secondary)">
          {{ t('shellDashboard') }}
        </span>
        <div v-else class="dashboard-actions">
          <button
            class="dashboard-button"
            type="button"
            @click="shell?.openNewBackendWizard()"
          >
            <i class="ri-add-line" aria-hidden="true" />{{ t('shellNewBackend') }}
          </button>
          <button class="dashboard-button" type="button" @click="navigate('/projects')">
            {{ t('shellOpenProjectHub') }}
          </button>
        </div>
      </header>
      <DashboardResumeHero
        :resume="resume"
        :busy="openingWorkspace"
        @open-workspace="openWorkspace"
        @open-projects="navigate('/projects')"
        @new-backend="shell?.openNewBackendWizard()"
        @open-frontend="navigate('/fe')"
      />
      <DashboardQuickStartGrid
        @navigate="navigate"
        @new-backend="shell?.openNewBackendWizard()"
      />
      <DashboardProjectTable
        v-if="recentProjects.length"
        :projects="recentProjects"
        :running-paths="runningPaths"
        :busy="openingWorkspace"
        @open-workspace="openProjectRow"
        @open-projects="navigate('/projects')"
      />
      <DashboardReadinessStrip
        :readiness="readiness"
        @open-resources="navigate('/tools')"
        @open-doctor="shell?.openDoctor()"
      />
      <CliInstallerCard compact />
    </div>
  </main>
</template>
