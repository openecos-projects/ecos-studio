<template>
  <FrontendProjectPreview
    v-if="preview"
    :inputs="preview"
    @back="preview = null"
    @updated="preview = $event"
    @open-run="openSelected"
  />
  <div
    v-else
    class="h-full w-full overflow-y-auto bg-(--bg-primary) text-(--text-primary)"
  >
    <main class="mx-auto w-full max-w-[1040px] px-6 py-5">
      <header class="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <button
            type="button"
            class="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-(--text-secondary) hover:bg-(--bg-tertiary) hover:text-(--text-primary)"
            @click="goBack"
          >
            <i class="ri-arrow-left-line" aria-hidden="true"></i>
            {{ ui('Back to ECOS') }}
          </button>
          <h1 class="text-xl font-semibold">{{ ui('Frontend Design') }}</h1>
          <FrontendExperimentalBanner compact />
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <button type="button" :class="primaryActionClass" @click="openWizard">
            <i class="ri-add-line" aria-hidden="true"></i>
            {{ ui('New Workspace') }}
          </button>
          <button
            type="button"
            :class="secondaryActionClass"
            :disabled="opening"
            title="Open an ECC-FE project or workspace"
            @click="handleOpenWorkspace"
          >
            <i class="ri-folder-open-line" aria-hidden="true"></i>
            {{ ui('Open Workspace') }}
          </button>
          <button type="button" :class="secondaryActionClass" @click="goToProjects">
            <i class="ri-folders-line" aria-hidden="true"></i>
            {{ ui('Projects') }}
          </button>
        </div>
      </header>
      <div
        v-if="missingTool"
        role="alert"
        class="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-(--warn-color) bg-(--warn-bg) p-3 text-sm"
      >
        <span>{{
          ui(
            'ecc-fe is missing. Install Frontend Flow to create or open a frontend workspace.',
          )
        }}</span>
        <button
          type="button"
          :class="secondaryActionClass"
          @click="router.push('/tools')"
        >
          {{ ui('Open Resource Manager') }}
        </button>
      </div>

      <section
        aria-labelledby="recent-frontend-workspaces"
        class="mt-5 border-t border-(--border-subtle) pt-4"
      >
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <h2 id="recent-frontend-workspaces" class="text-sm font-semibold">
              {{ ui('Recent Workspaces') }}
            </h2>
            <span
              class="rounded bg-(--bg-tertiary) px-1.5 text-xs text-(--text-secondary) tabular-nums"
            >
              {{ frontendProjects.length }}
            </span>
          </div>
          <div v-if="frontendProjects.length" class="flex flex-wrap items-center gap-2">
            <label class="relative">
              <i
                class="ri-search-line pointer-events-none absolute inset-y-0 left-2 flex items-center text-(--text-secondary)"
                aria-hidden="true"
              ></i>
              <input
                v-model="searchQuery"
                type="search"
                :aria-label="ui('Search workspaces')"
                :placeholder="ui('Search workspaces')"
                class="h-7 w-48 rounded-md border border-(--border-color) bg-(--bg-secondary) pr-2 pl-7 text-xs text-(--text-primary) placeholder:text-(--text-secondary) focus:border-(--accent-color) focus:outline-(--accent-color)"
              />
            </label>
            <div
              role="group"
              :aria-label="ui('Workspace status')"
              class="flex items-center gap-1"
            >
              <button
                v-for="filter in statusFilters"
                :key="filter.value"
                type="button"
                :aria-pressed="statusFilter === filter.value"
                class="cursor-pointer rounded-full border px-2.5 py-1 text-xs leading-none font-medium"
                :class="
                  statusFilter === filter.value
                    ? 'border-(--accent-color) bg-(--accent-soft) text-(--text-primary)'
                    : 'border-(--border-subtle) bg-(--bg-secondary) text-(--text-secondary) hover:bg-(--bg-tertiary)'
                "
                @click="statusFilter = filter.value"
              >
                {{ filter.label }}
              </button>
            </div>
          </div>
        </div>

        <div
          v-if="!frontendProjects.length"
          class="flex flex-wrap items-center justify-between gap-3 rounded-md border border-(--border-subtle) bg-(--bg-secondary) px-3 py-3"
        >
          <p class="text-sm text-(--text-secondary)">{{ ui('No recent workspaces') }}</p>
          <div class="flex flex-wrap gap-2">
            <button type="button" :class="primaryActionClass" @click="openWizard">
              {{ ui('New Workspace') }}
            </button>
            <button
              type="button"
              :class="secondaryActionClass"
              :disabled="opening"
              title="Open an ECC-FE project or workspace"
              @click="handleOpenWorkspace"
            >
              {{ ui('Open Workspace') }}
            </button>
          </div>
        </div>
        <div
          v-else-if="!filteredProjects.length"
          class="flex flex-wrap items-center justify-between gap-3 rounded-md border border-(--border-subtle) bg-(--bg-secondary) px-3 py-3"
        >
          <p class="text-sm text-(--text-secondary)">
            {{ ui('No workspaces match your filters') }}
          </p>
          <button type="button" :class="secondaryActionClass" @click="clearFilters">
            {{ ui('Clear filters') }}
          </button>
        </div>

        <template v-else>
          <ul class="space-y-1.5" :aria-label="ui('Recent frontend workspaces')">
            <li
              v-for="project in displayedProjects"
              :key="project.id"
              class="flex items-center gap-1 rounded-md border border-(--border-subtle) bg-(--bg-secondary) pr-2 focus-within:border-(--accent-color)"
              :class="{
                'hover:border-(--accent-color)': project.workspaceRecognized !== false,
              }"
            >
              <component
                :is="project.workspaceRecognized === false ? 'div' : 'button'"
                :type="project.workspaceRecognized === false ? undefined : 'button'"
                :class="{ 'cursor-pointer': project.workspaceRecognized !== false }"
                class="flex min-w-0 flex-1 items-center gap-2.5 rounded-md py-1.5 pl-3 text-left"
                :onClick="
                  project.workspaceRecognized === false
                    ? undefined
                    : () => handleOpenRecent(project)
                "
              >
                <i
                  class="shrink-0 rounded-md p-1.5 text-sm leading-none"
                  :class="
                    project.workspaceRecognized === false
                      ? 'ri-folder-warning-line bg-(--danger-bg) text-(--danger-color)'
                      : 'ri-folder-line bg-(--accent-soft) text-(--text-primary)'
                  "
                  aria-hidden="true"
                ></i>
                <span class="min-w-0 flex-1">
                  <span class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span
                      data-user-content
                      class="min-w-0 truncate text-sm font-medium"
                      >{{ project.name }}</span
                    >
                    <span
                      v-if="project.status"
                      :class="statusBadgeClass(project.status)"
                      class="rounded px-1.5 text-[11px] font-medium"
                    >
                      {{ statusLabel(project.status) }}
                    </span>
                    <span
                      v-if="project.workspaceRecognized === false"
                      class="rounded bg-(--danger-bg) px-1.5 text-[11px] font-medium text-(--danger-color)"
                    >
                      {{ ui('Workspace not recognized') }}
                    </span>
                  </span>
                  <span
                    data-user-content
                    :title="project.path"
                    class="block truncate font-mono text-xs text-(--text-secondary)"
                  >
                    {{ project.path }}
                  </span>
                </span>
                <span
                  v-if="project.completedSteps != null && project.totalSteps != null"
                  class="shrink-0 font-mono text-xs text-(--text-secondary) tabular-nums"
                >
                  {{ project.completedSteps }}/{{ project.totalSteps }} {{ ui('steps') }}
                </span>
                <span
                  class="min-w-20 shrink-0 text-right text-xs text-(--text-secondary) tabular-nums"
                >
                  {{ formatDate(project.lastOpened) }}
                </span>
              </component>
              <button
                type="button"
                :title="ui('Remove from list')"
                :aria-label="ui('Remove from list')"
                class="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-(--text-secondary) hover:bg-(--danger-bg) hover:text-(--danger-color)"
                @click="handleRemoveRecent(project.id)"
              >
                <i class="ri-close-line" aria-hidden="true"></i>
              </button>
            </li>
          </ul>
          <button
            v-if="filteredProjects.length > recentWorkspaceLimit"
            type="button"
            class="mt-2"
            :class="secondaryActionClass"
            :aria-expanded="showAllProjects"
            @click="showAllProjects = !showAllProjects"
          >
            {{
              showAllProjects
                ? ui('Show less')
                : ui('Show all ({0})', filteredProjects.length)
            }}
          </button>
        </template>
      </section>
    </main>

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
import { FRONTEND_TOOL_MISSING, type FrontendInputs } from '@ecos-studio/shared'
import FrontendProjectPreview from '@/components/frontend/FrontendProjectPreview.vue'
import { ui, formatLocale } from '@/i18n/messages'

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
const primaryActionClass =
  'frontend-primary-action inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-transparent bg-(--accent-solid) px-2.5 py-1 text-xs font-semibold text-(--accent-text) hover:border-(--accent-color)'
const secondaryActionClass =
  'inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-(--border-color) bg-(--bg-secondary) px-2.5 py-1 text-xs font-medium text-(--text-primary) hover:bg-(--bg-tertiary)'
const recentWorkspaceLimit = 8
const statusFilters = [
  { value: 'all', label: 'All' },
  { value: 'running', label: 'Running' },
  { value: 'failed', label: 'Failed' },
] as const

const showAllProjects = ref(false)
const searchQuery = ref('')
const statusFilter = ref<(typeof statusFilters)[number]['value']>('all')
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

const filteredProjects = computed(() => {
  const query = searchQuery.value.trim().toLowerCase()
  return frontendProjects.value.filter(
    (project) =>
      (statusFilter.value === 'all' || project.status === statusFilter.value) &&
      (project.name.toLowerCase().includes(query) ||
        project.path.toLowerCase().includes(query)),
  )
})

const displayedProjects = computed(() =>
  showAllProjects.value
    ? filteredProjects.value
    : filteredProjects.value.slice(0, recentWorkspaceLimit),
)

function clearFilters() {
  searchQuery.value = ''
  statusFilter.value = 'all'
}

const missingTool = ref(false)
onMounted(async () => {
  try {
    const catalog = await getDesktopApi().runtime.frontend.catalog()
    missingTool.value = catalog.code === FRONTEND_TOOL_MISSING.code
  } catch {
    // A transient RPC error does not establish that the executable is missing.
  }
})
onMounted(async () => {
  await loadRecentProjects()
  prefillManagedProjectWorkspace()
})

const goBack = () => {
  router.push('/')
}

const goToProjects = () => {
  router.push('/projects')
}

const preview = ref<FrontendInputs | null>(null)
const opening = ref(false)

async function openSelected(path: string) {
  const selected = frontendProjects.value.find((item) => item.path === path)
  await handleOpenRecent(
    selected ?? {
      path,
      id: path,
      name: path.split('/').pop() || path,
      lastOpened: new Date(),
      designTool: 'frontend',
    },
  )
}

const handleOpenWorkspace = async () => {
  if (opening.value) return
  opening.value = true
  try {
    const result = await getDesktopApi().dialog.openFrontend()
    if (!result) return
    if (typeof result === 'string') await openSelected(result)
    else preview.value = result
  } catch (error) {
    showToast({
      severity: 'error',
      summary: 'Cannot open frontend project',
      detail: error instanceof Error ? error.message : String(error),
    })
  } finally {
    opening.value = false
  }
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
      summary: ui('Project already exists'),
      detail: ui(
        'Use Select Project to add a workspace to the existing frontend project.',
      ),
    })
    return false
  } catch (error) {
    console.warn('Failed to validate the frontend project target.', error)
    showToast({
      severity: 'error',
      summary: ui('Project path is unavailable'),
      detail: ui('Choose another project parent path or verify directory permissions.'),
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
      description: ui('Created from Project Management'),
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
  return new Date(date).toLocaleDateString(formatLocale())
}

function statusBadgeClass(status: ProjectStatus): string {
  const map: Record<ProjectStatus, string> = {
    success: 'bg-(--success-bg) text-(--success-color)',
    warning: 'bg-(--warn-bg) text-(--warn-color)',
    failed: 'bg-(--danger-bg) text-(--danger-color)',
    running: 'bg-(--accent-soft) text-(--text-primary)',
    in_progress: 'bg-(--warn-bg) text-(--warn-color)',
    cancelled: 'bg-(--bg-tertiary) text-(--text-secondary)',
    not_started: 'bg-(--bg-tertiary) text-(--text-secondary)',
  }
  return map[status] || 'bg-(--bg-tertiary) text-(--text-secondary)'
}

function statusLabel(status: ProjectStatus): string {
  const map: Record<ProjectStatus, string> = {
    success: 'Success',
    warning: 'Completed with warnings',
    failed: 'Failed',
    cancelled: 'Cancelled',
    running: 'Running',
    in_progress: 'In Progress',
    not_started: 'Not Started',
  }
  return map[status] || 'Unknown'
}
</script>

<style scoped>
.frontend-primary-action {
  /* Preserve action-label contrast with every preset's solid accent. */
  background-color: color-mix(
    in srgb,
    var(--accent-solid) 82%,
    light-dark(var(--text-primary), var(--bg-primary))
  );
}
</style>
