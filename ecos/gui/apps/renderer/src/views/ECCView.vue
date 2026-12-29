<template>
  <div
    class="relative flex min-h-full w-full flex-col items-center overflow-x-hidden overflow-y-auto bg-(--bg-primary) px-4 pt-20 pb-8 text-(--text-primary)"
  >
    <!-- 返回按钮 -->
    <button
      @click="goBack"
      class="absolute top-6 left-6 z-20 flex cursor-pointer items-center gap-2 rounded-lg border border-(--border-color) bg-(--bg-elevated) px-3 py-2 text-sm text-(--text-secondary) transition-all duration-200 hover:border-(--accent-color) hover:text-(--accent-color)"
    >
      <i class="ri-arrow-left-line"></i>
      <span>{{ ui('Back to ECOS') }}</span>
    </button>

    <div class="relative z-10 my-auto flex w-full flex-col items-center">
      <!-- Logo 和标题 -->
      <div class="mb-8 flex items-center justify-center">
        <div class="relative">
          <div class="absolute -inset-4 rounded-full bg-(--accent-soft) blur-xl"></div>
          <i class="ri-cpu-line relative text-6xl text-(--accent-color)"></i>
        </div>
        <div class="ml-5 flex flex-col">
          <h1 class="text-4xl font-bold tracking-tight text-(--text-primary)">ECC</h1>
        </div>
      </div>

      <!-- 操作按钮 -->
      <div class="mb-10 flex flex-wrap justify-center gap-4">
        <button
          @click="handleOpenProject"
          class="tech-card group flex w-52 cursor-pointer flex-col items-center gap-3 rounded-xl border border-(--border-subtle) px-6 py-5 transition-colors hover:border-(--accent-color) hover:bg-(--bg-tertiary) focus-visible:outline-2 focus-visible:outline-(--accent-color)"
        >
          <div
            class="flex h-14 w-14 items-center justify-center rounded-xl bg-(--accent-soft) transition-colors group-hover:bg-(--bg-tertiary)"
          >
            <i
              class="ri-folder-open-line text-2xl text-(--text-secondary) transition-colors group-hover:text-(--accent-color)"
            ></i>
          </div>
          <span class="text-sm font-medium text-(--text-primary)">{{
            ui('Open Workspace')
          }}</span>
        </button>

        <button
          @click="openWizard"
          class="tech-card group flex w-52 cursor-pointer flex-col items-center gap-3 rounded-xl border border-(--border-subtle) px-6 py-5 transition-colors hover:border-(--accent-color) hover:bg-(--bg-tertiary) focus-visible:outline-2 focus-visible:outline-(--accent-color)"
        >
          <div
            class="flex h-14 w-14 items-center justify-center rounded-xl bg-(--accent-soft) transition-colors group-hover:bg-(--bg-tertiary)"
          >
            <i
              class="ri-folder-add-line text-2xl text-(--text-secondary) transition-colors group-hover:text-(--accent-color)"
            ></i>
          </div>
          <span class="text-sm font-medium text-(--text-primary)">{{
            ui('New Workspace')
          }}</span>
        </button>
      </div>

      <!-- 最近项目 -->
      <div class="w-full max-w-3xl px-4">
        <div class="mb-4 flex items-center justify-between">
          <h2 class="flex items-center gap-2 text-lg font-semibold text-(--text-primary)">
            <i class="ri-time-line text-(--text-secondary)"></i>
            {{ ui('Recent Workspaces') }}
          </h2>
          <button
            v-if="backendRecentProjects.length > 3"
            @click="showAllProjects = !showAllProjects"
            class="flex cursor-pointer items-center gap-1 text-sm text-(--accent-color) transition-opacity hover:opacity-80"
          >
            <template v-if="showAllProjects">
              {{ ui('Collapse') }}
              <i class="ri-arrow-up-s-line"></i>
            </template>
            <template v-else>
              {{ ui('View All (') }}{{ backendRecentProjects.length }})
              <i class="ri-arrow-right-s-line"></i>
            </template>
          </button>
        </div>

        <div
          v-if="backendRecentProjects.length === 0"
          class="tech-card rounded-xl border border-(--border-subtle) py-12 text-center text-(--text-secondary)"
        >
          <i class="ri-folder-2-line mb-4 block text-4xl text-(--accent-color)"></i>
          <p class="text-sm">{{ ui('No recent workspaces') }}</p>
          <p class="mt-2 text-xs">
            {{ ui('Click "New Workspace" to start your chip design journey') }}
          </p>
        </div>

        <div
          v-else
          class="scrollbar-thin max-h-[min(42vh,420px)] space-y-2 overflow-y-auto overscroll-contain pr-1"
        >
          <div
            v-for="project in displayedProjects"
            :key="project.id"
            class="tech-card group flex w-full items-center justify-between rounded-xl border px-4 py-3 text-left transition-all duration-200"
            :class="
              project.workspaceRecognized === false
                ? 'cursor-default border-(--border-color) opacity-55'
                : 'cursor-pointer border-(--border-subtle) hover:border-(--accent-color) hover:bg-(--bg-sidebar) hover:shadow-md'
            "
            @click="project.workspaceRecognized !== false && handleOpenRecent(project)"
          >
            <div class="flex min-w-0 flex-1 items-center gap-4">
              <div
                class="flex h-10 w-10 items-center justify-center rounded-lg transition-colors"
                :class="
                  project.workspaceRecognized === false
                    ? 'bg-(--danger-bg)'
                    : 'bg-(--accent-soft) group-hover:bg-(--accent-color)/20'
                "
              >
                <i
                  :class="
                    project.workspaceRecognized === false
                      ? 'ri-folder-warning-line text-lg text-(--error-color)'
                      : 'ri-folder-line text-lg text-(--accent-color)'
                  "
                ></i>
              </div>
              <div class="min-w-0 flex-1">
                <div class="flex min-w-0 flex-wrap items-center gap-2">
                  <p
                    data-user-content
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
                    v-if="project.pdk"
                    class="shrink-0 rounded bg-(--accent-soft) px-1.5 py-0.5 text-[10px] font-medium text-(--text-primary)"
                  >
                    {{ project.pdk }}
                  </span>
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
                  class="font-mono-tech mt-0.5 text-[11px] text-(--text-secondary) tabular-nums"
                >
                  {{ project.completedSteps }}/{{ project.totalSteps }} {{ ui('steps') }}
                </p>
                <div class="mt-0.5 flex items-center gap-2">
                  <p
                    data-user-content
                    class="font-mono-tech truncate text-xs text-(--text-secondary)"
                  >
                    {{ project.path }}
                  </p>
                  <span
                    v-if="project.workspaceRecognized === false"
                    class="shrink-0 rounded bg-(--danger-bg) px-1.5 py-0.5 text-[10px] font-medium text-(--error-color)"
                  >
                    {{ ui('Workspace not recognized') }}
                  </span>
                  <span
                    v-if="project.committedRevision !== undefined"
                    class="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
                    :class="
                      project.committedFreshness === 'stale'
                        ? 'bg-(--warn-bg) text-(--warning-color)'
                        : 'bg-(--accent-soft) text-(--text-primary)'
                    "
                    :title="project.committedVerifiedAt"
                  >
                    {{
                      project.committedFreshness === 'stale'
                        ? ui('Stale · last verified')
                        : ui('Last verified')
                    }}
                  </span>
                </div>
              </div>
            </div>
            <div class="flex items-center gap-2">
              <span
                class="font-mono-tech text-xs whitespace-nowrap text-(--text-secondary) tabular-nums transition-colors group-hover:text-(--text-primary)"
              >
                {{ formatDate(project.lastOpened) }}
              </span>
              <button
                @click.stop="handleRemoveRecent(project.id)"
                class="cursor-pointer rounded-lg p-1.5 opacity-0 transition-all group-hover:opacity-100 hover:bg-(--danger-bg) focus-visible:opacity-100"
                :title="ui('Remove from list')"
              >
                <i
                  class="ri-close-line text-sm text-(--text-secondary) hover:text-(--error-color)"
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

    <!-- New Project Wizard Modal -->
    <NewProjectWizard
      v-if="showWizard"
      :initial-config="initialWizardConfig"
      @close="closeWizard"
      @create="handleWizardCreate"
    />
  </div>
</template>

<script setup lang="ts">
import { ui, formatLocale } from '@/i18n/messages'

import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { Project, ProjectStatus, WorkspaceConfig } from '../types'
import NewProjectWizard from '../components/NewProjectWizard.vue'
import { useWorkspace } from '../composables/useWorkspace'
import { requestOpenStepConfigAfterCreate } from '@/composables/openStepConfigAfterCreate'
import { getDesktopApi } from '@/platform/desktop'
import {
  projectContextFromWorkspaceConfig,
  registerProjectManagedWorkspace,
  resolveProjectRouteContextForWorkspace,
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
  snapshotCurrentProject,
  restoreActiveWorkspaceFileScope,
  showToast,
} = useWorkspace()

const showWizard = ref(false)
const showAllProjects = ref(false)
let registeredProjectManagementRoot = false
let openedOrCreatedWorkspace = false
let unmounted = false
type ProjectWorkspaceInitialConfig = Partial<WorkspaceConfig> & {
  managedWorkspaceRoot?: string
  deriveDirectoryFromDesign?: boolean
  lockProjectContext?: boolean
}

const initialWizardConfig = ref<ProjectWorkspaceInitialConfig | undefined>(undefined)

const backendRecentProjects = computed(() =>
  recentProjects.value.filter((project) => project.designTool !== 'frontend'),
)
const displayedProjects = computed(() =>
  showAllProjects.value
    ? backendRecentProjects.value
    : backendRecentProjects.value.slice(0, 3),
)

function reportActionError(error: unknown) {
  if (!unmounted)
    showToast({
      severity: 'error',
      summary: ui('Workspace Error'),
      detail: error instanceof Error ? error.message : String(error),
    })
}

onMounted(async () => {
  await loadRecentProjects()?.catch(reportActionError)
  if (unmounted) return
  // The workspace left via "Back to Home" is still bound; refresh its
  // persisted summary so the status badge does not wait for window close.
  void snapshotCurrentProject().catch((error) =>
    console.warn('Failed to refresh workspace summary:', error),
  )
  await prefillWorkspaceDirectory().catch(reportActionError)
})

function restoreWorkspaceScope() {
  void restoreActiveWorkspaceFileScope?.()?.catch((error) =>
    console.warn('Failed to restore workspace file scope:', error),
  )
}

onUnmounted(() => {
  unmounted = true
  if (
    registeredProjectManagementRoot &&
    !openedOrCreatedWorkspace &&
    currentProject?.value?.path
  ) {
    registeredProjectManagementRoot = false
    restoreWorkspaceScope()
  }
})

const goBack = () => {
  void router.push('/')?.catch(reportActionError)
}

const handleOpenProject = async () => {
  try {
    const success = await openProject()
    if (!success || !currentProject.value?.path) return
    openedOrCreatedWorkspace = true
    registeredProjectManagementRoot = false

    const projectContext = await resolveOpenProjectContext(currentProject.value.path)
    await registerProjectManagedWorkspace({
      workspacePath: currentProject.value.path,
      projectContext,
      routeQuery: route.query,
    })
    await router.push({
      path: '/workspace/home',
      query: workspaceRouteQuery(currentProject.value.path, projectContext),
    })
  } catch (error) {
    reportActionError(error)
  }
}

const handleOpenRecent = async (project: Project) => {
  try {
    const success = await openProject(project)
    if (!success) return
    openedOrCreatedWorkspace = true
    registeredProjectManagementRoot = false

    const workspacePath = currentProject.value?.path ?? project.path
    const projectContext = await resolveOpenProjectContext(workspacePath)
    await registerProjectManagedWorkspace({
      workspacePath,
      projectContext,
      routeQuery: route.query,
    })
    await router.push({
      path: '/workspace/home',
      query: workspaceRouteQuery(workspacePath, projectContext),
    })
  } catch (error) {
    reportActionError(error)
  }
}

const handleRemoveRecent = async (projectId: string) => {
  await removeRecentProject(projectId)?.catch(reportActionError)
}

const openWizard = () => {
  initialWizardConfig.value = projectManagedWizardInitialConfig()
  showWizard.value = true
}

const resetWizard = () => {
  showWizard.value = false
  initialWizardConfig.value = undefined
}

const closeWizard = () => {
  resetWizard()
  if (!openedOrCreatedWorkspace && currentProject?.value?.path) {
    registeredProjectManagementRoot = false
    restoreWorkspaceScope()
  }
  if (queryString(route.query.projectRoot)) {
    void router.push('/projects')?.catch(reportActionError)
  }
}

const prefillWorkspaceDirectory = async () => {
  if (unmounted) return
  const workspacePath = queryString(route.query.workspacePath)
  if (!workspacePath) return

  const projectRoot = queryString(route.query.projectRoot)
  const projectName = queryString(route.query.projectName)
  const designName = queryString(route.query.designName)
  const sourceWorkspace = queryString(route.query.sourceWorkspace)
  const sourceWorkspacePath = queryString(route.query.sourceWorkspacePath)
  const sourceStep = queryString(route.query.sourceStep)
  const originDef = queryString(route.query.originDef)
  const originVerilog = queryString(route.query.originVerilog)
  const sourceSdc = queryString(route.query.sdc)
  const sourceOutputPath = queryString(route.query.sourceOutputPath)
  const sourceOutputType = queryString(route.query.sourceOutputType)
  const startStep = queryString(route.query.startStep)
  const endStep = queryString(route.query.endStep)
  const workspaceName = workspacePath.split('/').filter(Boolean).pop() || 'workspace'
  await registerProjectRootForProjectManagement(projectRoot)
  if (unmounted) return
  initialWizardConfig.value = {
    directory: workspacePath,
    origin_def: originDef,
    origin_verilog: originVerilog,
    sdc: sourceSdc,
    source_context: {
      projectName,
      projectRoot,
      workspaceId: sourceWorkspace,
      workspaceName: sourceWorkspace,
      workspacePath: sourceWorkspacePath,
      step: sourceStep,
      outputPath: sourceOutputPath,
      outputType: sourceOutputType,
      startStep,
    },
    parameters: {
      design:
        designName || (projectName ? `${projectName}_${workspaceName}` : workspaceName),
      description:
        sourceWorkspace && sourceStep
          ? `Created from ${sourceWorkspace} ${sourceStep} output`
          : ui('Created from Project Management'),
      source_output_path: sourceOutputPath,
      source_output_type: sourceOutputType,
      start_step: startStep,
      end_step: endStep,
    },
  }
  showWizard.value = true
}

async function registerProjectRootForProjectManagement(
  projectRoot: string,
): Promise<void> {
  if (!projectRoot) return

  try {
    const desktopApi = getDesktopApi()
    await desktopApi.workspace.registerProjectRoot(projectRoot)
    if (unmounted) {
      if (!openedOrCreatedWorkspace && currentProject?.value?.path) {
        restoreWorkspaceScope()
      }
      return
    }
    registeredProjectManagementRoot = true
  } catch (error) {
    console.warn('Failed to register project root for workspace defaults.', error)
  }
}

function projectManagedWizardInitialConfig(): ProjectWorkspaceInitialConfig | undefined {
  const projectRoot = queryString(route.query.projectRoot)
  if (!projectRoot) return undefined

  return {
    managedWorkspaceRoot: normalizePath(projectRoot),
    deriveDirectoryFromDesign: true,
    lockProjectContext: true,
    parameters: {
      description: ui('Created from Project Management'),
      design: queryString(route.query.designName),
    },
  }
}

const queryString = (value: unknown): string => {
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : ''
  return typeof value === 'string' ? value : ''
}

const handleWizardCreate = async (config: WorkspaceConfig, openStepConfig = false) => {
  resetWizard()
  try {
    const success = await newProject(config)
    if (!success) return
    openedOrCreatedWorkspace = true
    registeredProjectManagementRoot = false

    const workspacePath = currentProject.value?.path ?? config.directory
    const projectContext = projectContextFromWorkspaceConfig(config)
    await registerProjectManagedWorkspace({
      workspacePath,
      config,
      projectContext,
      routeQuery: route.query,
      onWarning: (summary, detail) => {
        showToast({
          severity: 'warn',
          summary,
          detail,
        })
      },
    })
    if (openStepConfig) requestOpenStepConfigAfterCreate()
    await router.push({
      path: '/workspace/home',
      query: workspaceRouteQuery(workspacePath, projectContext),
    })
  } catch (error) {
    reportActionError(error)
  }
}

async function resolveOpenProjectContext(
  workspacePath: string,
): Promise<ProjectRouteContext | null> {
  const resolved = await resolveProjectRouteContextForWorkspace(workspacePath)
  if (resolved) return resolved

  const projectRoot = queryString(route.query.projectRoot)
  if (!projectRoot) return null

  return {
    projectRoot,
    projectName: queryString(route.query.projectName) || undefined,
  }
}

function workspaceRouteQuery(
  workspacePath?: string,
  projectContext?: ProjectRouteContext | null,
) {
  const projectRoot = projectContext?.projectRoot || queryString(route.query.projectRoot)
  if (!projectRoot) return {}

  return {
    projectRoot,
    projectName: projectContext?.projectName || queryString(route.query.projectName),
    workspaceId:
      queryString(route.query.workspaceId) ||
      workspacePath?.split('/').filter(Boolean).pop() ||
      '',
  }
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
    success:
      'bg-(--success-bg) text-[color:color-mix(in_srgb,var(--success-color),var(--text-primary)_38%)]',
    warning: 'bg-(--warn-bg) text-(--warning-color)',
    failed: 'bg-(--danger-bg) text-(--error-color)',
    running: 'bg-(--accent-soft) text-(--text-primary)',
    in_progress: 'bg-(--warn-bg) text-(--warning-color)',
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
