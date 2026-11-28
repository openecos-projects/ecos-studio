<template>
  <div
    class="relative flex min-h-full w-full flex-col items-center overflow-x-hidden overflow-y-auto py-8 text-(--text-primary)"
  >
    <button
      @click="goBack"
      class="absolute top-6 left-6 z-20 flex cursor-pointer items-center gap-2 rounded-lg border border-(--border-color) bg-(--bg-secondary) px-3 py-2 text-sm text-(--text-secondary) transition hover:border-(--accent-color) hover:text-(--accent-color)"
    >
      <i class="ri-arrow-left-line"></i>
      <span>Back to ECOS</span>
    </button>

    <div class="relative z-10 my-auto flex w-full flex-col items-center">
      <div class="mb-12 flex items-center justify-center">
        <div class="relative">
          <div
            class="absolute -inset-4 rounded-full bg-(--accent-color)/10 blur-xl"
          ></div>
          <i class="ri-code-s-slash-line relative text-6xl text-(--accent-color)"></i>
        </div>
        <div class="ml-5 flex flex-col">
          <h1 class="text-4xl font-bold tracking-tight text-(--text-primary)">
            Frontend Design
          </h1>
        </div>
      </div>

      <div class="mb-12 w-full max-w-3xl px-4">
        <FrontendExperimentalBanner />
      </div>

      <div class="mb-16 flex gap-5">
        <button
          type="button"
          @click="handleOpenWorkspace"
          class="group flex min-w-[180px] cursor-pointer flex-col items-center gap-3 rounded-xl border border-(--border-color) bg-(--bg-secondary) px-8 py-6 shadow-sm transition-[color,background-color,border-color,transform] duration-fast ease-standard hover:-translate-y-0.5 hover:border-(--accent-color) hover:bg-(--bg-sidebar) active:translate-y-0"
        >
          <div
            class="flex h-14 w-14 items-center justify-center rounded-xl bg-(--bg-primary) transition-colors group-hover:bg-(--accent-color)/10"
          >
            <i
              class="ri-book-open-line text-2xl text-(--text-secondary) transition-colors group-hover:text-(--accent-color)"
            ></i>
          </div>
          <span class="text-sm font-medium text-(--text-primary)">Open Workspace</span>
        </button>

        <button
          type="button"
          @click="openWizard"
          class="group flex min-w-[180px] cursor-pointer flex-col items-center gap-3 rounded-xl border border-(--border-color) bg-(--bg-secondary) px-8 py-6 shadow-sm transition-[color,background-color,border-color,transform] duration-fast ease-standard hover:-translate-y-0.5 hover:border-(--accent-color) hover:bg-(--bg-sidebar) active:translate-y-0"
        >
          <div
            class="flex h-14 w-14 items-center justify-center rounded-xl bg-(--bg-primary) transition-colors group-hover:bg-(--accent-color)/10"
          >
            <i
              class="ri-folder-open-line text-2xl text-(--text-secondary) transition-colors group-hover:text-(--accent-color)"
            ></i>
          </div>
          <span class="text-sm font-medium text-(--text-primary)">New Workspace</span>
        </button>
      </div>

      <div class="w-full max-w-3xl px-4">
        <div class="mb-4 flex items-center justify-between">
          <h2 class="flex items-center gap-2 text-lg font-semibold text-(--text-primary)">
            <i class="ri-time-line text-(--text-secondary)"></i>
            Recent Workspaces
          </h2>
          <button
            v-if="frontendProjects.length > 3"
            @click="showAllProjects = !showAllProjects"
            class="flex cursor-pointer items-center gap-1 text-sm text-(--accent-color) transition-opacity hover:opacity-80"
          >
            <template v-if="showAllProjects">
              Collapse
              <i class="ri-arrow-up-s-line"></i>
            </template>
            <template v-else>
              View All ({{ frontendProjects.length }})
              <i class="ri-arrow-right-s-line"></i>
            </template>
          </button>
        </div>

        <div
          v-if="frontendProjects.length === 0"
          class="rounded-xl border border-dashed border-(--border-color) bg-(--bg-secondary)/50 py-16 text-center text-(--text-secondary)"
        >
          <i class="ri-folder-2-line mb-4 block text-5xl opacity-30"></i>
          <p class="text-sm">No recent workspaces</p>
          <p class="mt-2 text-xs opacity-60">
            Click "New Workspace" to start your frontend design flow
          </p>
        </div>

        <div
          v-else
          class="scrollbar-thin max-h-[min(42vh,420px)] space-y-2 overflow-y-auto overscroll-contain pr-1"
        >
          <div
            v-for="project in displayedProjects"
            :key="project.id"
            class="group flex w-full items-center justify-between rounded-xl border bg-(--bg-secondary) px-5 py-4 text-left transition"
            :class="
              project.workspaceRecognized === false
                ? 'cursor-default border-(--border-color) opacity-55'
                : 'cursor-pointer border-(--border-color) hover:border-(--accent-color) hover:bg-(--bg-sidebar) hover:shadow-md'
            "
            @click="project.workspaceRecognized !== false && handleOpenRecent(project)"
          >
            <div class="flex min-w-0 flex-1 items-center gap-4">
              <div
                class="flex h-10 w-10 items-center justify-center rounded-lg transition-colors"
                :class="
                  project.workspaceRecognized === false
                    ? 'bg-red-500/10'
                    : 'bg-(--accent-color)/10 group-hover:bg-(--accent-color)/20'
                "
              >
                <i
                  :class="
                    project.workspaceRecognized === false
                      ? 'ri-folder-warning-line text-lg text-red-400'
                      : 'ri-folder-line text-lg text-(--accent-color)'
                  "
                ></i>
              </div>
              <div class="min-w-0 flex-1">
                <div class="flex min-w-0 flex-wrap items-center gap-2">
                  <p
                    class="min-w-0 truncate font-medium"
                    :class="
                      project.workspaceRecognized === false
                        ? 'text-(--text-secondary)'
                        : 'text-(--text-primary)'
                    "
                  >
                    {{ project.name }}
                  </p>
                  <span
                    v-if="project.status"
                    :class="statusBadgeClass(project.status)"
                    class="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
                  >
                    {{ statusLabel(project.status) }}
                  </span>
                </div>
                <p
                  v-if="project.completedSteps != null && project.totalSteps"
                  class="mt-0.5 text-[11px] text-(--text-secondary)"
                >
                  {{ project.completedSteps }}/{{ project.totalSteps }} steps
                </p>
                <div class="mt-0.5 flex items-center gap-2">
                  <p class="truncate text-xs text-(--text-secondary)">
                    {{ project.path }}
                  </p>
                  <span
                    v-if="project.workspaceRecognized === false"
                    class="shrink-0 rounded bg-red-500/10 px-1.5 py-0.5 text-[10px] font-medium text-red-400"
                  >
                    Workspace not recognized
                  </span>
                </div>
              </div>
            </div>
            <div class="flex items-center gap-2">
              <span
                class="text-xs whitespace-nowrap text-(--text-secondary) transition-colors group-hover:text-(--text-primary)"
              >
                {{ formatDate(project.lastOpened) }}
              </span>
              <button
                type="button"
                @click.stop="handleRemoveRecent(project.id)"
                class="cursor-pointer rounded-lg p-1.5 opacity-45 transition-[color,background-color,opacity] duration-fast group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-red-500/10"
                title="Remove from list"
                aria-label="Remove from list"
              >
                <i
                  class="ri-close-line text-sm text-(--text-secondary) hover:text-red-500"
                ></i>
              </button>
              <i
                v-if="project.workspaceRecognized !== false"
                class="ri-arrow-right-s-line text-(--text-secondary) opacity-0 transition-opacity group-hover:opacity-100"
              ></i>
            </div>
          </div>
        </div>
      </div>
    </div>

    <FrontendProjectWizard
      v-if="showWizard"
      :creating="wizardCreating"
      :initial-config="initialWizardConfig"
      :lock-project-context="projectManagementWorkspaceCreation"
      :lock-workspace-directory="projectManagementWorkspaceCreation"
      @close="closeWizard"
      @create="handleWizardCreate"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { Project, ProjectStatus, WorkspaceConfig } from '../types'
import FrontendProjectWizard from '../components/FrontendProjectWizard.vue'
import FrontendExperimentalBanner from '../components/frontend/FrontendExperimentalBanner.vue'
import { useWorkspace } from '../composables/useWorkspace'
import { getDesktopApi } from '@/platform/desktop'
import { readProjectManagementManifest } from '@/utils/projectManagementRead'
import {
  projectContextFromWorkspaceConfig,
  registerProjectManagedWorkspace,
  type ProjectRouteContext,
} from '@/utils/projectManifestRegistration'

const router = useRouter()
const route = useRoute()
const {
  currentProject,
  recentProjects,
  openProject,
  newProject,
  loadRecentProjects,
  removeRecentProject,
  showToast,
} = useWorkspace()

const showWizard = ref(false)
const wizardCreating = ref(false)
const showAllProjects = ref(false)
const initialWizardConfig = ref<Partial<WorkspaceConfig> | undefined>(undefined)
const projectManagementWorkspaceCreation = computed(() =>
  Boolean(
    queryString(route.query.workspacePath) &&
    initialWizardConfig.value?.project_context?.project_root,
  ),
)

const frontendProjects = computed(() => {
  return recentProjects.value.filter((project) => project.designTool === 'frontend')
})

const displayedProjects = computed(() => {
  return showAllProjects.value
    ? frontendProjects.value
    : frontendProjects.value.slice(0, 3)
})

onMounted(async () => {
  await loadRecentProjects()
  prefillManagedProjectWorkspace()
})

const goBack = () => {
  router.push('/')
}

const handleOpenWorkspace = async () => {
  const success = await openProject(undefined, { designTool: 'frontend' })
  if (success) router.push('/workspace')
}

const handleOpenRecent = async (project: Project) => {
  const success = await openProject(project, { designTool: 'frontend' })
  if (success) router.push('/workspace')
}

const handleRemoveRecent = async (projectId: string) => {
  await removeRecentProject(projectId)
}

const openWizard = () => {
  initialWizardConfig.value = undefined
  showWizard.value = true
}

const handleWizardCreate = async (config: WorkspaceConfig) => {
  if (wizardCreating.value) return
  wizardCreating.value = true
  try {
    if (!(await frontendProjectTargetAvailable(config))) return
    const success = await newProject({
      ...config,
      designTool: 'frontend',
    })
    if (!success) return
    const workspacePath = currentProject.value?.path ?? config.directory
    const projectContext = projectContextFromWorkspaceConfig(config)
    await registerProjectManagedWorkspace({
      workspacePath,
      config,
      projectContext,
      routeQuery: route.query,
      onWarning: (summary, detail) => {
        showToast({ severity: 'warn', summary, detail })
      },
    })
    showWizard.value = false
    initialWizardConfig.value = undefined
    await router.push({
      path: '/workspace/home',
      query: workspaceRouteQuery(workspacePath, projectContext),
    })
  } finally {
    wizardCreating.value = false
  }
}

async function frontendProjectTargetAvailable(config: WorkspaceConfig): Promise<boolean> {
  const context = config.project_context
  if (context?.mode !== 'create') return true

  const projectRoot = normalizePath(context.project_root)
  if (!projectRoot) return false
  try {
    const desktopApi = getDesktopApi()
    if (!(await desktopApi.workspace.pathExists(projectRoot))) return true
    if (!(await readProjectManagementManifest(projectRoot))) return true

    showToast({
      severity: 'error',
      summary: 'Project already exists',
      detail: 'Use Select Project to add a workspace to the existing frontend project.',
    })
    return false
  } catch (error) {
    console.warn('Failed to validate the frontend project target.', error)
    showToast({
      severity: 'error',
      summary: 'Project path is unavailable',
      detail: 'Choose another project parent path or verify directory permissions.',
    })
    return false
  }
}

const closeWizard = () => {
  if (wizardCreating.value) return
  showWizard.value = false
  initialWizardConfig.value = undefined
  if (queryString(route.query.projectRoot)) void router.push('/projects')
}

function prefillManagedProjectWorkspace(): void {
  const workspacePath = queryString(route.query.workspacePath)
  if (!workspacePath) return
  const projectRoot = normalizePath(queryString(route.query.projectRoot))
  const designName = queryString(route.query.designName)
  initialWizardConfig.value = {
    directory: workspacePath,
    designTool: 'frontend',
    parameters: {
      design: designName || basenamePath(workspacePath),
      description: 'Created from Project Management',
    },
    project_context: projectRoot
      ? {
          mode: 'select',
          project_name: queryString(route.query.projectName) || basenamePath(projectRoot),
          project_root: projectRoot,
          project_json_path: `${projectRoot}/project.json`,
        }
      : undefined,
  }
  showWizard.value = true
}

function workspaceRouteQuery(
  workspacePath: string,
  projectContext: ProjectRouteContext | null,
) {
  const projectRoot = projectContext?.projectRoot
  if (!projectRoot) return {}
  return {
    projectRoot,
    projectName: projectContext.projectName || basenamePath(projectRoot),
    workspaceId: basenamePath(workspacePath),
  }
}

function queryString(value: unknown): string {
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : ''
  return typeof value === 'string' ? value : ''
}

function basenamePath(path: string): string {
  return path.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? ''
}

function normalizePath(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  if (normalized.endsWith('/') && normalized.length > 1) return normalized.slice(0, -1)
  return normalized
}

const formatDate = (date: Date) => {
  const now = new Date()
  const diff = now.getTime() - new Date(date).getTime()
  const days = Math.floor(diff / (1000 * 60 * 60 * 24))

  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return `${days} days ago`
  if (days < 30) return `${Math.floor(days / 7)} weeks ago`
  return new Date(date).toLocaleDateString('en-US')
}

function statusBadgeClass(status: ProjectStatus): string {
  const map: Record<ProjectStatus, string> = {
    success: 'bg-emerald-500/15 text-emerald-400',
    warning: 'bg-amber-500/15 text-amber-400',
    failed: 'bg-red-500/15 text-red-400',
    running: 'bg-blue-500/15 text-blue-400',
    in_progress: 'bg-amber-500/15 text-amber-400',
    not_started: 'bg-gray-500/15 text-gray-400',
  }
  return map[status] || 'bg-gray-500/15 text-gray-400'
}

function statusLabel(status: ProjectStatus): string {
  const map: Record<ProjectStatus, string> = {
    success: 'Success',
    warning: 'Completed with warnings',
    failed: 'Failed',
    running: 'Running',
    in_progress: 'In Progress',
    not_started: 'Not Started',
  }
  return map[status] || 'Unknown'
}
</script>
