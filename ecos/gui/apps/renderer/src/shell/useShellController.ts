import { computed, nextTick, onMounted, onUnmounted, provide, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { normalizeLocalPath } from '@ecos-studio/shared'
import { workbenchQuery } from '@/components/workbench-v2/workbenchNavigation'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useWorkspace } from '@/composables/useWorkspace'
import { loadProjectHistory } from '@/utils/projectHistory'
import en from '@/i18n/en'
import { useI18n } from '@/i18n'
import { useThemeStore } from '@/stores/themeStore'
import { isThemePresetId, type ThemePresetId } from '@/styles/themePresets'
import {
  rememberWorkspaceManagementReturnRoute,
  requestWorkspaceWizard,
} from '@/utils/workspaceNavigation'
import {
  resolveProjectRouteContextForWorkspace,
  workspaceRouteQueryFromProjectContext,
} from '@/utils/projectManifestRegistration'
import {
  buildCommandIndex,
  type PaletteCommand,
  type StaticCommandId,
} from './commandPaletteIndex'
import { SHELL_ACTIONS_KEY, type ShellActions } from './shellActions'
import { getShellShortcut } from './shellShortcuts'
import { useShellWorkspaceNavigation } from './useShellWorkspaceNavigation'

export function useShellController(options: {
  toggleTerminal: () => void
  openTerminal: ShellActions['openTerminal']
  openTasks: () => void
  openStepConfig: () => void
  exportReport: () => void
  manageFiles: () => void
  mutationsDisabled: () => boolean
}) {
  const { t } = useI18n()
  const route = useRoute()
  const router = useRouter()
  const theme = useThemeStore()
  const { currentProject, recentProjects, restoreActiveWorkspaceFileScope } =
    useWorkspace()
  const workspaceSession = useBackendWorkspaceSession()
  const { openWorkspace } = useShellWorkspaceNavigation()
  const overlay = ref<'palette' | 'shortcuts' | null>(null)
  const showDoctorDialog = ref(false)
  const storageOpen = ref(false)
  const knownProjectRoots = ref<string[]>([])
  let storageRevision = 0
  const closeOverlay = () => {
    overlay.value = null
  }

  const actions: ShellActions = {
    openCommandPalette: () => {
      overlay.value = 'palette'
    },
    openDoctor: () => {
      showDoctorDialog.value = true
    },
    openStorage,
    openShortcuts: () => {
      overlay.value = 'shortcuts'
    },
    openNewBackendWizard: () => {
      if (!options.mutationsDisabled())
        requestWorkspaceWizard({ initialConfig: { designTool: 'backend' } })
    },
    openTerminal: options.openTerminal,
    toggleTerminal: options.toggleTerminal,
  }
  provide(SHELL_ACTIONS_KEY, actions)

  async function openStorage(): Promise<void> {
    if (storageOpen.value) return
    storageOpen.value = true
    const revision = ++storageRevision
    const projects = [...recentProjects.value, currentProject.value]
    const workspacePaths = new Set(
      projects.flatMap((project) =>
        project?.path ? [normalizeLocalPath(project.path)] : [],
      ),
    )
    const [history, contexts] = await Promise.all([
      loadProjectHistory().catch(() => []),
      Promise.all(
        [...workspacePaths].map((path) =>
          resolveProjectRouteContextForWorkspace(path).catch(() => null),
        ),
      ),
    ])
    if (revision !== storageRevision) return
    knownProjectRoots.value = [
      ...new Set(
        [
          ...history.map(({ path }) => normalizeLocalPath(path)),
          ...contexts.flatMap((context) => (context ? [context.projectRoot] : [])),
        ].filter(Boolean),
      ),
    ]
  }

  function openProjectInHub(projectRoot: string): void {
    storageOpen.value = false
    void router
      .push({ path: '/projects', query: { projectRoot } })
      .catch((error) => console.warn('Failed to open Projects:', error))
  }

  const flowSteps = computed(() => {
    const projection = workspaceSession.projection.data
    const displayPath = projection?.identity?.displayPath
    if (
      displayPath &&
      normalizeLocalPath(displayPath) !==
        normalizeLocalPath(currentProject.value?.path ?? '')
    )
      return undefined
    const flow = projection?.flow
    return flow && 'data' in flow ? flow.data?.steps : undefined
  })

  const commands = computed(() =>
    buildCommandIndex({
      recentProjects: recentProjects.value,
      currentProject: currentProject.value,
      flowSteps: flowSteps.value,
      dark: theme.themeName === 'dark',
      translate: t,
      searchLabel: (key) => en[key],
    }),
  )

  async function openActiveWorkspace(): Promise<void> {
    const project = currentProject.value
    if (project)
      await openWorkspace(project).catch((error) =>
        console.warn('Failed to open active workspace:', error),
      )
  }

  async function openWorkspaceProjectHub(): Promise<void> {
    const project = currentProject.value
    if (!project) return
    const context = await resolveProjectRouteContextForWorkspace(project.path)
    if (currentProject.value !== project) return
    const query = workspaceRouteQueryFromProjectContext(project.path, context)
    rememberWorkspaceManagementReturnRoute(route)
    await router.push({ path: '/workspace/projects', query })
  }

  async function openWorkbench(
    action: Extract<PaletteCommand['action'], { id: 'workbench' }>,
  ) {
    const project = currentProject.value
    if (!project || project.designTool === 'frontend') return
    await restoreActiveWorkspaceFileScope?.()
    if (currentProject.value !== project) return
    const context = await resolveProjectRouteContextForWorkspace(project.path)
    if (currentProject.value !== project) return
    const query = workspaceRouteQueryFromProjectContext(project.path, context)
    await router.push({
      path: '/workspace/home',
      query: workbenchQuery(query, action.tab, action),
    })
  }

  const handlers = {
    dashboard: () => router.push('/'),
    projects: () => router.push('/projects'),
    backend: () => router.push('/ecc'),
    frontend: () => router.push('/fe'),
    resources: () => router.push('/tools'),
    mpc: () => router.push('/mpc'),
    flow: openActiveWorkspace,
    workspaceProjects: openWorkspaceProjectHub,
    stepConfig: options.openStepConfig,
    report: options.exportReport,
    files: options.manageFiles,
    liveTerminal: options.openTerminal,
    newBackend: actions.openNewBackendWizard,
    themeMode: theme.toggleTheme,
    doctor: actions.openDoctor,
    terminal: actions.toggleTerminal,
    shortcuts: actions.openShortcuts,
    tasks: () => nextTick(options.openTasks),
    storage: actions.openStorage,
  } satisfies Record<Exclude<StaticCommandId, ThemePresetId>, () => unknown>

  async function selectCommand({ action }: PaletteCommand): Promise<void> {
    closeOverlay()
    try {
      if (action.id === 'recent') await openWorkspace(action.project)
      else if (action.id === 'workbench') await openWorkbench(action)
      else if (isThemePresetId(action.id)) theme.setThemePreset(action.id)
      else await handlers[action.id]()
    } catch (error) {
      console.warn('Shell command failed:', action.id, error)
    }
  }

  function handleKeydown(event: KeyboardEvent): void {
    const shortcut = getShellShortcut(event, overlay.value !== null)
    if (!shortcut) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return
    if (shortcut === 'palette') {
      if (overlay.value === 'palette') closeOverlay()
      else actions.openCommandPalette()
    } else if (shortcut === 'terminal') actions.toggleTerminal()
    else actions.openShortcuts()
  }

  onMounted(() => window.addEventListener('keydown', handleKeydown, true))
  onUnmounted(() => window.removeEventListener('keydown', handleKeydown, true))

  return {
    actions,
    overlay,
    showDoctorDialog,
    storageOpen,
    knownProjectRoots,
    openProjectInHub,
    commands,
    closeOverlay,
    selectCommand,
    openActiveWorkspace,
  }
}
