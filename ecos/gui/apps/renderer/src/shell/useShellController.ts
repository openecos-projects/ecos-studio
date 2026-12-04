import { computed, nextTick, onMounted, onUnmounted, provide, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useWorkspace } from '@/composables/useWorkspace'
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
  openTerminal: () => void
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
  const { currentProject, recentProjects } = useWorkspace()
  const { openWorkspace } = useShellWorkspaceNavigation()
  const overlay = ref<'palette' | 'shortcuts' | null>(null)
  const showDoctorDialog = ref(false)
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
    openShortcuts: () => {
      overlay.value = 'shortcuts'
    },
    openNewBackendWizard: () => {
      if (!options.mutationsDisabled())
        requestWorkspaceWizard({ initialConfig: { designTool: 'backend' } })
    },
    toggleTerminal: options.toggleTerminal,
  }
  provide(SHELL_ACTIONS_KEY, actions)

  const commands = computed(() =>
    buildCommandIndex({
      recentProjects: recentProjects.value,
      currentProject: currentProject.value,
      dark: theme.themeName === 'dark',
      translate: t,
      searchLabel: (key) => en[key],
    }),
  )

  async function openActiveWorkspace(): Promise<void> {
    const project = currentProject.value
    if (project) await openWorkspace(project)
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
  } satisfies Record<Exclude<StaticCommandId, ThemePresetId>, () => unknown>

  function selectCommand({ action }: PaletteCommand): void {
    closeOverlay()
    if (action.id === 'recent') void openWorkspace(action.project)
    else if (isThemePresetId(action.id)) theme.setThemePreset(action.id)
    else void handlers[action.id]()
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
    commands,
    closeOverlay,
    selectCommand,
    openActiveWorkspace,
  }
}
