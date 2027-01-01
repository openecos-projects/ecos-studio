<template>
  <div class="app-wrapper">
    <!-- 主应用容器 -->
    <div class="app-container">
      <!-- 全局顶部菜单栏 -->
      <TopBar
        :project-name="currentProject?.name ?? null"
        :workspace-path="currentProject?.path ?? null"
        :has-workspace="hasWorkspace"
        :backend-workspace="backendWorkspace"
        ref="topBar"
        :mutations-disabled="mutationsDisabled"
        :signoff-export-disabled="workspaceFlowRunning"
        :workspace-update-disabled="workspaceFlowRunning || historicalWorkspace"
        @open-command-palette="shellActions.openCommandPalette"
        @open-workspace="openActiveWorkspace"
        @menu-action="handleMenuAction"
      />
      <!-- 页面内容 -->
      <div ref="appMain" class="app-main">
        <ActivityRail
          :workspace-open="Boolean(currentProject?.path)"
          :workspace-name="activeWorkspaceLabel || currentProject?.name || null"
          :active-count="backgroundOperations.activeCount"
          :resources-need-attention="resourcesNeedAttention"
          @open-workspace="openActiveWorkspace"
          @open-doctor="shellActions.openDoctor"
          @open-storage="shellActions.openStorage"
          @open-shortcuts="shellActions.openShortcuts"
        />
        <UserGuidePanel />
        <div
          class="app-stage"
          :style="{ '--terminal-panel-height': terminalPanelHeight }"
        >
          <div class="app-content">
            <EcosErrorBoundary>
              <router-view />
            </EcosErrorBoundary>
          </div>
          <ECOSTerminal
            v-if="terminalHasBeenOpened"
            :expanded="terminalExpanded"
            :directory-request="terminalDirectoryRequest"
            :maximized="terminalPanelMaximized"
            :project-path="currentProject?.path ?? null"
            :theme-name="themeStore.themeName"
            :theme-preset="themeStore.themePreset"
            @collapse="terminalExpanded = false"
            @height-change="handleTerminalHeightChange"
            @toggle-maximize="toggleTerminalMaximized"
          />
        </div>
        <AiCopilotDrawer
          v-if="copilotHasBeenOpened"
          :workspace-path="
            currentProject?.designTool === 'frontend'
              ? null
              : (currentProject?.path ?? null)
          "
          :active-step="copilotStep"
        />
      </div>
      <StatusBar
        :terminal-expanded="terminalExpanded"
        :active-workspace-label="activeWorkspaceLabel || null"
        @toggle-terminal="shellActions.toggleTerminal"
        @open-background-tasks="topBar?.openBackgroundTasks()"
        @open-workspace="openActiveWorkspace"
      />
    </div>

    <!-- 全局 Toast 通知 -->
    <Toast position="top-right" class="app-toast" />
    <AppConfirmDialog />
    <DesktopAiModals />
    <CopilotSettingsModal v-if="copilot.showConfig" />
    <MissingCornerNotice v-if="route.name !== 'PluginTools'" />
    <ChipViewerOpeningStatus />

    <!-- 全局新建工程向导 -->
    <WorkspaceWizard
      v-if="showNewProjectWizard"
      :title="workspaceWizardTitle"
      :initial-config="workspaceWizardInitialConfig"
      @close="handleWizardClose"
      @create="handleWizardCreate"
    />

    <Teleport to="body">
      <div
        v-if="showWorkspaceUpdateBackupDialog"
        class="workspace-update-backup-overlay"
        role="presentation"
        @click.self="cancelWorkspaceUpdateBackup"
      >
        <section
          class="workspace-update-backup-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="workspace-update-backup-title"
        >
          <p class="workspace-update-backup-eyebrow">{{ ui('Update Workspace') }}</p>
          <h2 id="workspace-update-backup-title">
            {{ ui('Backup Original Workspace?') }}
          </h2>
          <p>{{ ui('Keep a copy of the current workspace before replacing it.') }}</p>
          <div class="workspace-update-backup-actions">
            <button
              type="button"
              class="workspace-update-backup-secondary"
              @click="cancelWorkspaceUpdateBackup"
            >
              {{ ui('Cancel') }}
            </button>
            <button
              type="button"
              class="workspace-update-backup-secondary"
              @click="runWorkspaceUpdate(false)"
            >
              {{ ui('Do Not Backup') }}
            </button>
            <button
              type="button"
              class="workspace-update-backup-primary"
              @click="confirmWorkspaceUpdateBackup"
            >
              {{ ui('Backup Original') }}
            </button>
          </div>
        </section>
      </div>
    </Teleport>

    <CommandPalette
      v-if="shellOverlay === 'palette'"
      :commands="commands"
      @close="closeShellOverlay"
      @select="selectCommand"
    />
    <ShortcutsDialog v-if="shellOverlay === 'shortcuts'" @close="closeShellOverlay" />
    <StorageDrawer
      :open="storageOpen"
      :project-roots="knownProjectRoots"
      @close="storageOpen = false"
      @open-project="openProjectInHub"
    />
    <EnvironmentDoctorDialog v-model="showDoctorDialog" />
    <AboutDialog v-model="showAboutDialog" />

    <SignoffPackageReviewDialog
      :error="signoffPackageReview.error"
      :loading="signoffPackageReview.loading"
      :result="signoffPackageReview.result"
      :visible="signoffPackageReview.visible"
      @close="closeSignoffPackageReview"
      @export="confirmSignoffPackageExport"
      @refresh="refreshSignoffPackageReview"
    />

    <DesignReportExportDialog
      :workspace-handle="workspaceSession.workspaceId"
      :content="generatedDesignReportContent"
      :error="designReportError"
      :loading="designReportLoading"
      :options="designReportExportOptions"
      :report-data="designReportData"
      :selected-format="selectedDesignReportFormat"
      :visible="showDesignReportDialog"
      @close="closeDesignReportExport"
      @copy="copyDesignReport"
      @refresh="refreshDesignReportData"
      @save-all="exportAllDesignReportFormats"
      @save-current="saveDesignReport"
      @update:options="Object.assign(designReportExportOptions, $event)"
      @update:selected-format="selectedDesignReportFormat = $event"
    />

    <DesignFilesManageDialog v-model="showManageDialog" />

    <WorkspaceSnapshotRecoveryDialog />

    <ResourceStalenessDialog />

    <Dialog
      :visible="pdkNameDialogVisible"
      modal
      :header="ui('Import PDK')"
      :style="{ width: 'min(420px, calc(100vw - 32px))' }"
      :draggable="false"
      @update:visible="updatePdkNameDialogVisibility"
    >
      <label
        for="pdk-name"
        class="mb-2 block text-sm font-semibold text-(--text-primary)"
      >
        {{ ui('PDK Name') }}
      </label>
      <InputText
        id="pdk-name"
        v-model="pdkNameDraft"
        autofocus
        autocomplete="off"
        spellcheck="false"
        class="w-full"
        @keydown.enter.prevent="confirmPdkName"
      />
      <div class="mt-6 flex justify-end gap-2">
        <button
          type="button"
          class="rounded border border-(--border-color) px-3 py-1.5 text-sm text-(--text-secondary) hover:bg-(--bg-secondary) hover:text-(--text-primary)"
          @click="cancelPdkName"
        >
          {{ ui('Cancel') }}
        </button>
        <button
          type="button"
          class="rounded bg-(--accent-action) px-3 py-1.5 text-sm font-semibold text-(--accent-text) disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="!pdkNameDraft.trim()"
          @click="confirmPdkName"
        >
          {{ ui('Import') }}
        </button>
      </div>
    </Dialog>

    <GdsLayoutDialog
      v-if="showGdsLayoutDialog"
      :visible="showGdsLayoutDialog"
      :workspace-path="currentProject?.path"
      :show-toast="showToast"
      @close="showGdsLayoutDialog = false"
    />

    <Dialog
      :visible="showStepConfigDialog"
      modal
      maximizable
      :header="ui('Step Configuration')"
      :style="{ width: 'min(1440px, calc(100vw - 32px))' }"
      :draggable="false"
      @update:visible="updateStepConfigDialogVisibility"
    >
      <div class="step-config-dialog">
        <WorkspaceStepConfigDialog
          v-if="showStepConfigDialog"
          ref="stepConfigDialogRef"
          :initial-step="initialStepConfig"
          :initial-step-request="stepConfigDialogRequestCount"
          @close="showStepConfigDialog = false"
        />
      </div>
    </Dialog>

    <Dialog
      :visible="
        Boolean(runPromptSession && runPromptSession === workspaceSession.sessionId)
      "
      modal
      :header="ui('Run workspace flow?')"
      :draggable="false"
      @update:visible="runPromptSession = ''"
    >
      <p data-user-content>{{ currentProject?.path }}</p>
      <div class="workspace-update-backup-actions">
        <button
          type="button"
          class="workspace-update-backup-secondary"
          autofocus
          @click="runPromptSession = ''"
        >
          {{ ui('Not now') }}
        </button>
        <button
          type="button"
          class="workspace-update-backup-primary"
          @click="runRebuiltWorkspace"
        >
          <i class="ri-play-fill" aria-hidden="true" /> {{ ui('Run flow') }}
        </button>
      </div>
    </Dialog>

    <!-- Full-screen loading while the workspace is being prepared (open/new project, session restore) -->
    <Teleport to="body">
      <Transition name="runtime-backend-overlay">
        <div
          v-if="runtimeBackendConnecting"
          class="runtime-backend-overlay"
          role="status"
          aria-busy="true"
          aria-live="polite"
        >
          <div class="runtime-backend-panel">
            <div class="runtime-backend-spinner" aria-hidden="true" />
            <p class="runtime-backend-title">{{ runtimeBackendTitle }}</p>
            <p class="runtime-backend-sub">{{ runtimeBackendSubtitle }}</p>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'

import MissingCornerNotice from './components/MissingCornerNotice.vue'
import { defineAsyncComponent, ref, onMounted, onUnmounted, computed, watch } from 'vue'
import { useCopilotStore } from '@/stores/copilotStore'
import { EcosErrorBoundary } from '@ecos/error-ui'
import {
  appMenuActionIds,
  type AppMenuAction,
  type DesktopApi,
} from '@ecos-studio/shared'
import { useRouter, useRoute } from 'vue-router'
import { useThemeStore } from '@/stores/themeStore'
import { usePluginStore } from '@/stores/pluginStore'
import { useUserGuideStore } from '@/stores/userGuideStore'
import { useAppMenuActions } from '@/composables/useAppMenuActions'
import { useAppWindowClose } from '@/composables/useAppWindowClose'
import { useSignoffPackageExport } from '@/composables/useSignoffPackageExport'
import { useDesignReportExport } from '@/composables/useDesignReportExport'
import { useWorkspaceDeepLink } from '@/composables/useWorkspaceDeepLink'
import { useWorkspace } from '@/composables/useWorkspace'
import { useFlowRunner } from '@/composables/useFlowRunner'
import {
  isShutdownInProgress,
  useBackgroundOperationStore,
} from '@/stores/backgroundOperationStore'
import { usePdkManager } from '@/composables/usePdkManager'
import { useVersion } from '@/composables/useVersion'
import { defViewWorkspaceIssue, launchDefView } from '@/composables/useDefViewLaunch'
import { gdsViewWorkspaceIssue } from '@/composables/useGdsViewLaunch'
import { getOptionalDesktopApi, waitForDesktopApi } from '@/platform/desktop'

import TopBar from '@/components/TopBar.vue'
import EnvironmentDoctorDialog from '@/components/EnvironmentDoctorDialog.vue'
import ActivityRail from '@/shell/ActivityRail.vue'
import StorageDrawer from '@/components/storage/StorageDrawer.vue'
import CommandPalette from '@/shell/CommandPalette.vue'
import ShortcutsDialog from '@/shell/ShortcutsDialog.vue'
import { useShellController } from '@/shell/useShellController'
import { summarizeResourceReadiness } from '@/components/dashboard/dashboardModel'
import '@/shell/shell.css'
import DesktopAiModals from '@/modules/ai/entry/DesktopAiModals.vue'
import UserGuidePanel from '@/components/UserGuidePanel.vue'
import StatusBar from '@/components/StatusBar.vue'
import AboutDialog from '@/components/AboutDialog.vue'
import ChipViewerOpeningStatus from '@/components/ChipViewerOpeningStatus.vue'
import SignoffPackageReviewDialog from '@/components/SignoffPackageReviewDialog.vue'
import DesignReportExportDialog from '@/components/DesignReportExportDialog.vue'
import Toast from 'primevue/toast'
import Dialog from 'primevue/dialog'
import InputText from 'primevue/inputtext'
import DesignFilesManageDialog from '@/components/DesignFilesManageDialog.vue'
import WorkspaceSnapshotRecoveryDialog from '@/components/WorkspaceSnapshotRecoveryDialog.vue'
import ResourceStalenessDialog from '@/components/ResourceStalenessDialog.vue'
import AppConfirmDialog from '@/components/AppConfirmDialog.vue'
import type { StepEnum } from '@/api/type'
import {
  consumeRequestedStepConfigStep,
  stepConfigDialogRequestCount,
} from '@/composables/stepConfigDialogState'
import { studioMetaApi } from '@/api/studioMeta'
import { getWorkspaceRuntimeSnapshotApi } from '@/api/workspaceResources'
import { workspaceReconfigureInitialConfig } from '@/utils/workspaceReconfigure'
import type { WorkspaceConfig } from '@/types'
import {
  frontendWorkspaceReconfigureConfig,
  restoreGeneratedRtlSources,
} from '@/utils/frontendWorkspaceReconfigure'
import { setWindowResizing } from '@/composables/useWindowResizeState'
import { useDesignFiles } from '@/composables/useDesignFiles'
import {
  requestOpenStepConfigAfterCreate,
  usePendingOpenStepConfigAfterCreate,
} from '@/composables/openStepConfigAfterCreate'
import {
  readOptionalProjectTextFile,
  readWorkspaceParametersFile,
} from '@/utils/projectFiles'
import { consumeOpenWorkspaceLaunchQuery } from '@/utils/openWorkspaceLaunchQuery'
import {
  projectContextFromWorkspaceConfig,
  registerProjectManagedWorkspace,
  resolveProjectRouteContextForWorkspace,
  workspaceRouteQueryFromProjectContext,
  type ProjectRouteContext,
} from '@/utils/projectManifestRegistration'
import {
  type WorkspaceWizardInitialConfig,
  clearLastActiveWorkspaceRoute,
  consumeWorkspaceWizardRequest,
  formatRetainedWorkspaceLabel,
  isActiveWorkspaceRoute,
  rememberLastActiveWorkspaceRoute,
  useWorkspaceWizardRequest,
} from '@/utils/workspaceNavigation'
import { useWorkspaceTitle } from '@/composables/useWorkspaceTitle'
import { discoverProjectForWorkspace } from '@/utils/projectManagementRead'

const ECOSTerminal = defineAsyncComponent(() => import('@/components/ECOSTerminal.vue'))
const WorkspaceWizard = defineAsyncComponent(
  () => import('@/components/WorkspaceWizard.vue'),
)
const WorkspaceStepConfigDialog = defineAsyncComponent(
  () => import('@/components/WorkspaceStepConfigDialog.vue'),
)
const AiCopilotDrawer = defineAsyncComponent(
  () => import('@/components/copilot/AiCopilotDrawer.vue'),
)
const CopilotSettingsModal = defineAsyncComponent(
  () => import('@/components/copilot/CopilotSettingsModal.vue'),
)
const GdsLayoutDialog = defineAsyncComponent(
  () => import('@/components/GdsLayoutDialog.vue'),
)

const router = useRouter()
const themeStore = useThemeStore()
const pluginStore = usePluginStore()
const userGuide = useUserGuideStore()
const route = useRoute()
const isWorkspaceRoute = computed(() => isActiveWorkspaceRoute(route.path))
const copilotStep = computed(() => {
  const step = route.params.step
  return typeof step === 'string' && /^[\w-]{1,64}$/.test(step) ? step : null
})
const zoomFactors = [0.8, 0.9, 1, 1.1, 1.25, 1.4] as const
const zoomFactor = ref<(typeof zoomFactors)[number]>(1)
const zoomSettingKey = 'ui.zoomFactor'
const {
  loadRecentProjects,
  currentProject,
  workspaceSession,
  historicalWorkspace,
  openProject,
  newProject,
  closeProject,
  runtimeBackendConnecting,
  runtimeBackendTitle,
  runtimeBackendSubtitle,
} = useWorkspace()
const copilot = useCopilotStore()
const copilotHasBeenOpened = computed<boolean>((opened) => opened || copilot.open)
// Workspace-scoped prompts must work even before the drawer chunk is loaded.
watch(
  () =>
    currentProject.value?.designTool === 'frontend'
      ? null
      : (currentProject.value?.path ?? null),
  (path) => copilot.setWorkspace(path),
  { immediate: true },
)
const { runAllFlow, isRunning } = useFlowRunner()
const backgroundOperations = useBackgroundOperationStore()
const hasWorkspace = computed(
  () => isWorkspaceRoute.value && Boolean(currentProject.value?.path),
)
const activeWorkspaceManifestOwner = ref('')
let activeWorkspaceManifestToken = 0

watch(
  () => normalizeLocalPath(currentProject.value?.path ?? ''),
  (workspacePath) => {
    const token = ++activeWorkspaceManifestToken
    activeWorkspaceManifestOwner.value = ''
    if (!workspacePath) return
    void discoverProjectForWorkspace(workspacePath)
      .then((manifest) => {
        if (token !== activeWorkspaceManifestToken) return
        const listed = manifest?.workspaces.some(
          (workspace) => normalizeLocalPath(workspace.workspace_path) === workspacePath,
        )
        activeWorkspaceManifestOwner.value = listed ? (manifest?.name || '').trim() : ''
      })
      .catch(() => {
        if (token === activeWorkspaceManifestToken)
          activeWorkspaceManifestOwner.value = ''
      })
  },
  { immediate: true },
)

const workspaceRouteTitle = useWorkspaceTitle({
  workspacePath: computed(() => currentProject.value?.path ?? null),
  fallbackName: computed(() => currentProject.value?.name ?? null),
})

const activeWorkspaceLabel = computed(() => {
  if (!currentProject.value?.path && !currentProject.value?.name) return ''
  if (isWorkspaceRoute.value && workspaceRouteTitle.value) {
    return workspaceRouteTitle.value
  }
  return formatRetainedWorkspaceLabel({
    workspacePath: currentProject.value?.path,
    fallbackName: currentProject.value?.name,
    owner: activeWorkspaceManifestOwner.value,
  })
})

watch(
  () => [route.fullPath, normalizeLocalPath(currentProject.value?.path ?? '')] as const,
  ([, workspacePath], previous) => {
    const previousWorkspacePath = previous?.[1] ?? ''
    if (!workspacePath) {
      clearLastActiveWorkspaceRoute()
      return
    }
    if (previousWorkspacePath && previousWorkspacePath !== workspacePath) {
      clearLastActiveWorkspaceRoute()
      return
    }
    if (isActiveWorkspaceRoute(route.path)) {
      rememberLastActiveWorkspaceRoute(route, workspacePath)
    }
  },
  { immediate: true },
)
const backendWorkspace = computed(
  () => hasWorkspace.value && currentProject.value?.designTool !== 'frontend',
)
const resourcesNeedAttention = computed(() => {
  const { missing, attention } = summarizeResourceReadiness(
    pluginStore.resources,
    pluginStore.error,
  )
  return missing > 0 || attention > 0
})
const mutationsDisabled = computed(() =>
  isShutdownInProgress(backgroundOperations.shutdownStatus.state),
)
const workspaceFlowRunning = computed(() => hasWorkspace.value && isRunning.value)
const { loadPdks, pdkNameDialogVisible, pdkNameDraft, confirmPdkName, cancelPdkName } =
  usePdkManager()
const { loadVersions } = useVersion()
const { handleViewDef } = useDefViewMenuAction()
const { showToast } = useWorkspace()
const { showManageDialog, openManageDialog } = useDesignFiles()
const {
  closeSignoffPackageReview,
  confirmSignoffPackageExport,
  exportSignoffPackage,
  refreshSignoffPackageReview,
  signoffPackageReview,
} = useSignoffPackageExport({
  currentProject,
  showToast,
  workspaceSession,
})
const {
  closeDesignReportExport,
  copyToClipboard: copyDesignReport,
  dialogVisible: showDesignReportDialog,
  error: designReportError,
  exportAllFormats: exportAllDesignReportFormats,
  exportOptions: designReportExportOptions,
  generatedContent: generatedDesignReportContent,
  loadWorkspaceReportData: refreshDesignReportData,
  loading: designReportLoading,
  openDesignReportExport,
  reportData: designReportData,
  saveCurrentReport: saveDesignReport,
  selectedFormat: selectedDesignReportFormat,
} = useDesignReportExport({
  currentProject,
  workspaceSession,
  showToast,
})
const desktopApi = ref<DesktopApi | null>(getOptionalDesktopApi())
useWorkspaceDeepLink(computed(() => Boolean(desktopApi.value)))

function updatePdkNameDialogVisibility(visible: boolean): void {
  if (!visible) cancelPdkName()
}

watch(
  [
    hasWorkspace,
    mutationsDisabled,
    workspaceFlowRunning,
    backendWorkspace,
    historicalWorkspace,
  ],
  ([workspaceOpen, mutationsBlocked, flowRunning, backendOpen, historical]) => {
    void (async () => {
      try {
        const api = desktopApi.value ?? (await waitForDesktopApi({ timeoutMs: 5000 }))
        desktopApi.value = api
        await Promise.all([
          api.menu.setActionEnabled(
            appMenuActionIds.reconfigureWorkspace,
            workspaceOpen && !mutationsBlocked && !flowRunning && !historical,
          ),
          api.menu.setActionEnabled(appMenuActionIds.viewDef, backendOpen),
          api.menu.setActionEnabled(appMenuActionIds.viewGds, backendOpen),
          api.menu.setActionEnabled(appMenuActionIds.manageDesignFiles, workspaceOpen),
          api.menu.setActionEnabled(
            appMenuActionIds.exportSignoffPackage,
            backendOpen && !flowRunning,
          ),
          api.menu.setActionEnabled(appMenuActionIds.exportDesignSummary, backendOpen),
        ])
      } catch (error) {
        console.warn('[App] Failed to sync workspace menu availability:', error)
      }
    })()
  },
  { immediate: true },
)

watch(
  () => pluginStore.detectedUpdates,
  (updates) => {
    if (updates.length === 0) return
    const names = updates.slice(0, 3).map((update) => update.display_name)
    const remainder = updates.length - names.length
    showToast({
      severity: 'info',
      summary:
        updates.length === 1 ? 'Resource update available' : 'Resource updates available',
      detail: ui(
        '{0}{1} — open Resource Manager to update.',
        names.join(', '),
        remainder > 0 ? ` and ${remainder} more` : '',
      ),
      life: 6000,
    })
  },
)

// ---- 新建工程向导 ----
const showNewProjectWizard = ref(false)
const showStepConfigDialog = ref(false)
const initialStepConfig = ref<StepEnum>()
watch(stepConfigDialogRequestCount, () => {
  initialStepConfig.value = consumeRequestedStepConfigStep()
  showStepConfigDialog.value = true
})
watch(showStepConfigDialog, (visible) => {
  if (!visible) initialStepConfig.value = undefined
})
const runPromptSession = ref('')
const wizardRevision = ref<number>()
async function runRebuiltWorkspace() {
  if (
    !runPromptSession.value ||
    runPromptSession.value !== workspaceSession.value.sessionId
  )
    return
  runPromptSession.value = ''
  await runAllFlow({ rerun: false })
}
const pendingOpenStepConfigAfterCreate = usePendingOpenStepConfigAfterCreate()
watch(
  () =>
    isWorkspaceRoute.value &&
    pendingOpenStepConfigAfterCreate.value &&
    Boolean(currentProject.value?.path) &&
    !runtimeBackendConnecting.value,
  (shouldOpenStepConfig) => {
    if (!shouldOpenStepConfig) return
    pendingOpenStepConfigAfterCreate.value = false
    showStepConfigDialog.value = true
  },
  { flush: 'post' },
)

const stepConfigDialogRef = ref<{ confirmDiscardChanges: () => Promise<boolean> } | null>(
  null,
)
const workspaceWizardInitialConfig = ref<WorkspaceWizardInitialConfig | undefined>()
const reconfigureWorkspacePath = ref('')
const pendingWorkspaceUpdateConfig = ref<WorkspaceConfig | null>(null)
const pendingWorkspaceWizardRequest = useWorkspaceWizardRequest()

watch(
  pendingWorkspaceWizardRequest,
  (request) => {
    if (!request) return
    consumeWorkspaceWizardRequest()
    workspaceWizardInitialConfig.value = request.initialConfig
    reconfigureWorkspacePath.value = ''
    showNewProjectWizard.value = true
  },
  { flush: 'sync' },
)

async function closeStepConfigDialog(): Promise<void> {
  const dialog = stepConfigDialogRef.value
  if (dialog && !(await dialog.confirmDiscardChanges())) return
  if (dialog === stepConfigDialogRef.value) showStepConfigDialog.value = false
}

function updateStepConfigDialogVisibility(visible: boolean): void {
  if (visible) {
    showStepConfigDialog.value = true
    return
  }
  void closeStepConfigDialog()
}
const pendingWorkspaceUpdatePath = ref('')
const showWorkspaceUpdateBackupDialog = ref(false)
const workspaceWizardTitle = computed(() => {
  return reconfigureWorkspacePath.value ? ui('Update Workspace') : ui('New Workspace')
})

const showAboutDialog = ref(false)
const appMain = ref<HTMLElement | null>(null)
const terminalExpanded = ref(false)
// Collapsing must not unmount the PTYs owned by the terminal.
const terminalHasBeenOpened = computed<boolean>(
  (opened) => opened || terminalExpanded.value,
)
const terminalDirectoryRequest = ref<{ path: string }>()
const topBar = ref<InstanceType<typeof TopBar> | null>(null)
const {
  actions: shellActions,
  overlay: shellOverlay,
  showDoctorDialog,
  storageOpen,
  knownProjectRoots,
  openProjectInHub,
  commands,
  closeOverlay: closeShellOverlay,
  selectCommand,
  openActiveWorkspace,
} = useShellController({
  toggleTerminal: () => {
    terminalExpanded.value = !terminalExpanded.value
  },
  openTerminal: (directory) => {
    if (directory) terminalDirectoryRequest.value = { path: directory }
    terminalExpanded.value = true
  },
  openTasks: () => topBar.value?.openBackgroundTasks(),
  openStepConfig: () => {
    showStepConfigDialog.value = true
  },
  exportReport: openDesignReportExport,
  manageFiles: openManageDialog,
  mutationsDisabled: () => mutationsDisabled.value,
})
const terminalPanelHeight = ref('min(300px, 42vh)')
const terminalPanelRestoredHeight = ref('min(300px, 42vh)')
const terminalPanelMaximized = ref(false)

function handleTerminalHeightChange(height: string) {
  terminalPanelHeight.value = height
  terminalPanelRestoredHeight.value = height
  terminalPanelMaximized.value = false
}

function toggleTerminalMaximized() {
  terminalPanelMaximized.value = !terminalPanelMaximized.value
  terminalPanelHeight.value = terminalPanelMaximized.value
    ? '100%'
    : terminalPanelRestoredHeight.value
}

function resetWorkspaceWizard() {
  showNewProjectWizard.value = false
  workspaceWizardInitialConfig.value = undefined
  reconfigureWorkspacePath.value = ''
  pendingWorkspaceUpdateConfig.value = null
  pendingWorkspaceUpdatePath.value = ''
  showWorkspaceUpdateBackupDialog.value = false
}

function handleWizardClose() {
  resetWorkspaceWizard()
}

function showCreateWorkspaceWizard() {
  if (mutationsDisabled.value) return
  workspaceWizardInitialConfig.value = undefined
  reconfigureWorkspacePath.value = ''
  showNewProjectWizard.value = true
}

const handleWizardCreate = async (config: WorkspaceConfig, openStepConfig = false) => {
  const targetReconfigurePath = reconfigureWorkspacePath.value

  if (targetReconfigurePath) {
    pendingWorkspaceUpdateConfig.value = config
    pendingWorkspaceUpdatePath.value = targetReconfigurePath
    showWorkspaceUpdateBackupDialog.value = true
    return
  }

  resetWorkspaceWizard()
  const success = await newProject(config)
  if (!success) return

  await syncProjectManagedWorkspace(config)
  if (config.designTool === 'frontend') {
    await router.push({
      path: '/workspace/home',
      query: workspaceRouteQueryFromProjectContext(
        config.directory,
        projectContextFromWorkspaceConfig(config),
      ),
    })
    return
  }
  if (openStepConfig) requestOpenStepConfigAfterCreate()
  router.push('/workspace')
}

function cancelWorkspaceUpdateBackup() {
  showWorkspaceUpdateBackupDialog.value = false
  pendingWorkspaceUpdateConfig.value = null
  pendingWorkspaceUpdatePath.value = ''
}

function confirmWorkspaceUpdateBackup() {
  void runWorkspaceUpdate(true)
}

async function runWorkspaceUpdate(keepReplacementBackup: boolean) {
  const config = pendingWorkspaceUpdateConfig.value
  const targetReconfigurePath =
    pendingWorkspaceUpdatePath.value || reconfigureWorkspacePath.value
  if (!config || !targetReconfigurePath) {
    cancelWorkspaceUpdateBackup()
    return
  }

  const baseline = workspaceWizardInitialConfig.value?.parameters
  const revision = wizardRevision.value
  const success = await newProject({
    ...config,
    ...(config.designTool !== 'frontend' && baseline
      ? { updateBaseline: { parameters: baseline, revision } }
      : {}),
    directory: normalizeLocalPath(targetReconfigurePath),
    replaceExistingWorkspace: true,
    keepReplacementBackup,
  })
  if (success) {
    resetWorkspaceWizard()
    if (config.designTool === 'frontend') {
      await syncProjectManagedWorkspace(config, normalizeLocalPath(targetReconfigurePath))
    } else {
      runPromptSession.value = workspaceSession.value.sessionId
    }
    router.push({
      path: route.path.startsWith('/workspace') ? route.path : '/workspace',
      query: route.query,
    })
  } else cancelWorkspaceUpdateBackup()
}

async function syncProjectManagedWorkspace(
  config: WorkspaceConfig,
  workspacePath?: string,
) {
  const projectContext = projectContextFromWorkspaceConfig(config)
  if (!projectContext) return

  await registerProjectManagedWorkspace({
    workspacePath: workspacePath ?? currentProject.value?.path ?? config.directory,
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

  if (projectContext.mode === 'create' && config.project_spec_targets) {
    try {
      await studioMetaApi.update(projectContext.projectRoot, {
        specTargets: config.project_spec_targets,
      })
    } catch (error) {
      showToast({
        severity: 'warn',
        summary: ui('Design Spec Not Saved'),
        detail: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

async function openWorkspaceReconfigureWizard() {
  if (
    historicalWorkspace?.value ||
    !isWorkspaceRoute.value ||
    mutationsDisabled.value ||
    workspaceFlowRunning.value
  )
    return
  const workspacePath = currentProject.value?.path
  if (!workspacePath) {
    showToast({
      severity: 'warn',
      summary: ui('Workspace Required'),
      detail: ui('Open a workspace before updating it.'),
      life: 15000,
    })
    return
  }

  try {
    const normalizedWorkspacePath = normalizeLocalPath(workspacePath)
    const api = desktopApi.value ?? (await waitForDesktopApi())
    desktopApi.value = api
    await api.workspace.registerProjectRoot(normalizedWorkspacePath)
    const projectContext = await resolveProjectRouteContextForWorkspace(
      normalizedWorkspacePath,
    )
    if (projectContext) {
      await api.workspace.registerProjectReadRoot(projectContext.projectRoot)
    }

    if (currentProject.value?.designTool === 'frontend') {
      workspaceWizardInitialConfig.value = await buildReconfigureWizardInitialConfig(
        normalizedWorkspacePath,
        projectContext,
      )
    } else {
      const session = workspaceSession.value
      if (session.state !== 'active' || !session.workspaceId)
        throw new Error('Workspace is not ready.')
      const snapshot = await getWorkspaceRuntimeSnapshotApi(session.workspaceId)
      if (workspaceSession.value.sessionId !== session.sessionId) return
      wizardRevision.value =
        snapshot.engineeringSnapshot?.workspaceRevision ??
        session.workspaceRevision ??
        undefined
      workspaceWizardInitialConfig.value = workspaceReconfigureInitialConfig(
        snapshot,
        normalizedWorkspacePath,
        projectContext,
      )
    }
    reconfigureWorkspacePath.value = normalizedWorkspacePath
    showNewProjectWizard.value = true
  } catch (error) {
    console.error('Failed to prepare workspace reconfiguration:', error)
    showToast({
      severity: 'error',
      summary: ui('Failed to Update Workspace'),
      detail: error instanceof Error ? error.message : String(error),
      life: 15000,
    })
  }
}

async function buildReconfigureWizardInitialConfig(
  workspacePath: string,
  projectContext?: ProjectRouteContext | null,
): Promise<WorkspaceWizardInitialConfig> {
  const resolvedProjectContext =
    projectContext === undefined
      ? await resolveProjectRouteContextForWorkspace(workspacePath)
      : projectContext
  const parametersJson = await readWorkspaceParametersFile(workspacePath)
  if (parametersJson?.['Design Tool'] !== 'frontend')
    throw new Error('Frontend workspace configuration unavailable.')
  const frontendConfig = frontendWorkspaceReconfigureConfig(
    parametersJson,
    workspacePath,
    resolvedProjectContext,
  )
  if (
    normalizeLocalPath(frontendConfig.filelist || '') ===
    `${normalizeLocalPath(workspacePath)}/origin/.rtl_sources.f`
  ) {
    const sourceList = await readOptionalProjectTextFile('origin/.rtl_sources.f', {
      projectPath: workspacePath,
    })
    if (!sourceList) throw new Error('The workspace RTL filelist is missing.')
    restoreGeneratedRtlSources(frontendConfig, sourceList)
  }
  return frontendConfig
}

function normalizeLocalPath(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  return normalized.length > 1 ? normalized.replace(/\/+$/g, '') : normalized
}

const openDocumentation = () => {
  userGuide.openPanel()
}

async function setZoomFactor(nextFactor: number): Promise<void> {
  const factor = zoomFactors.includes(nextFactor as (typeof zoomFactors)[number])
    ? (nextFactor as (typeof zoomFactors)[number])
    : 1
  const api = desktopApi.value ?? (await waitForDesktopApi())
  desktopApi.value = api
  await api.window.setZoomFactor(factor)
  zoomFactor.value = factor
  try {
    await api.settings.set(zoomSettingKey, factor)
  } catch (error) {
    console.warn('[App] Failed to persist UI zoom setting:', error)
  }
}

async function adjustZoom(action: AppMenuAction): Promise<void> {
  const index = zoomFactors.indexOf(zoomFactor.value)
  if (action === appMenuActionIds.zoomReset) {
    await setZoomFactor(1)
    return
  }
  const nextIndex = action === appMenuActionIds.zoomIn ? index + 1 : index - 1
  await setZoomFactor(
    zoomFactors[Math.max(0, Math.min(zoomFactors.length - 1, nextIndex))],
  )
}

/** View > DEF: generate a layout snapshot in the active Workspace and open it. */
function useDefViewMenuAction() {
  const handleViewDef = async () => {
    const workspacePath = currentProject.value?.path
    const workspace = workspaceSession.value
    const issue = defViewWorkspaceIssue({
      path: workspacePath,
      state: workspace.state,
      designTool: currentProject.value?.designTool,
    })
    if (issue) {
      showToast({
        severity: 'warn',
        summary: ui('DEF View'),
        detail: issue,
      })
      return
    }
    const api = desktopApi.value ?? (await waitForDesktopApi())
    const picked = await api.dialog.pickFiles({
      title: ui('Select a DEF layout to view'),
      filters: [{ name: 'DEF Layout', extensions: ['def', 'def.gz'] }],
    })
    if (!picked?.length) return
    await launchDefView(picked[0]!, {
      workspaceHandle: workspace.workspaceId!,
      workspacePath: workspacePath!,
      showToast,
    })
  }
  return { handleViewDef }
}

const showGdsLayoutDialog = ref(false)

function handleViewGds(): void {
  const issue = gdsViewWorkspaceIssue({
    path: currentProject.value?.path,
    state: workspaceSession.value.state,
    designTool: currentProject.value?.designTool,
  })
  if (issue) {
    showToast({
      severity: 'warn',
      summary: ui('GDS Layout'),
      detail: issue,
    })
    return
  }
  showGdsLayoutDialog.value = true
}

const { handleMenuAction } = useAppMenuActions({
  createWindow: async () => {
    const api = await waitForDesktopApi()
    await api.window.create({ initialRoute: '/' })
  },
  navigateToWorkspace: () => {
    router.push('/workspace')
  },
  openDocumentation,
  openProject,
  showAboutDialog: () => {
    showAboutDialog.value = true
  },
  showNewProjectWizard: showCreateWorkspaceWizard,
  reconfigureWorkspace: openWorkspaceReconfigureWizard,
  exportSignoffPackage: () => {
    if (backendWorkspace.value && !workspaceFlowRunning.value)
      return exportSignoffPackage()
  },
  exportDesignSummary: () => {
    if (backendWorkspace.value) openDesignReportExport()
  },
  manageDesignFiles: () => {
    if (hasWorkspace.value) openManageDialog()
  },
  adjustZoom,
  viewDef: () => {
    if (backendWorkspace.value) return handleViewDef()
  },
  viewGds: () => {
    if (backendWorkspace.value) handleViewGds()
  },
})
useAppWindowClose(closeProject)

let isResizing = false

// 统一管理 `.window-resizing` class：
// - 桌面窗口的 resize 事件任一来源都会打上这个 class
// - 超过 RESIZE_IDLE_MS 没有新尺寸事件即视为结束
const RESIZE_IDLE_MS = 180
let resizeIdleTimer: ReturnType<typeof setTimeout> | undefined
let unlistenWindowResized: (() => void) | undefined
let unlistenWindowMaximizedChanged: (() => void) | undefined

/**
 * 快路径检测"这次 resize 是不是奔着最大化去的"。
 *
 * `.window-maximized` 的权威来源是 `isMaximized()`，但它是一次 IPC 往返、
 * 往往要几 ~ 几十 ms 才 resolve。而最大化在屏幕上是瞬时发生的，这段 IPC
 * 窗口期里 WebKitGTK 的 transparent 已失效（最大化关闭透明），app-container
 * 的边框又还没被 `.window-maximized` 消掉，边缘位置就可能露出 webview
 * 的白画布，即用户看到的"最大化白闪"。
 *
 * 对策：在 onResized 事件回调里同步读 `window.innerWidth/innerHeight` 与
 * `screen.availWidth/availHeight` 比较，视口接近铺满屏幕就直接乐观地挂上
 * `.window-maximized`；随后 `isMaximized()` 的权威结果再由 `syncMaximizedClass`
 * 做修正。边缘拖拽缩放时启发式判为 false，`.window-maximized` 不挂，窗口
 * 常态视觉完整保留。
 *
 * `- 2` 的余量是为了兼容某些 WM（KDE / Hyprland 等）把窗口最大化到不含面板
 * 的工作区时，视口比 availWidth 少 1 ~ 2 px 的 off-by-one。
 */
function detectLikelyMaximized(): boolean {
  if (typeof window === 'undefined' || !window.screen) return false
  const { availWidth, availHeight } = window.screen
  if (!availWidth || !availHeight) return false
  return window.innerWidth >= availWidth - 2 && window.innerHeight >= availHeight - 2
}

const markResizing = () => {
  isResizing = true
  document.body.classList.add('window-resizing')
  // 广播全局状态，组件（如 HomeView 的 ECharts）可据此跳过昂贵重绘
  setWindowResizing(true)
  // 同步快路径：视口已经铺满屏幕就立刻挂 `.window-maximized`，
  // 不等 `isMaximized()` IPC 回来，消除最大化瞬间的边框白闪。
  if (detectLikelyMaximized()) {
    document.body.classList.add('window-maximized')
  }
  // 随后用权威的 `isMaximized()` 修正快路径可能的误判（例如窗口刚好
  // 被用户手动拖到接近屏幕尺寸但并没真的 maximize）。
  void syncMaximizedClass()
  if (resizeIdleTimer) clearTimeout(resizeIdleTimer)
  resizeIdleTimer = setTimeout(() => {
    resizeIdleTimer = undefined
    isResizing = false
    document.body.classList.remove('window-resizing')
    setWindowResizing(false)
    // 停歇时再同步一次，兜底系统贴边 / 快捷键等中间态没覆盖的情况
    void syncMaximizedClass()
  }, RESIZE_IDLE_MS)
}

/**
 * 同步窗口最大化状态到 body.window-maximized。
 *
 * 目的：Linux (WebKitGTK) 下「透明 + 无装饰 + 最大化」组合会让 webview
 * 露出白色画布，因此最大化时需要把根层背景改成主题色、去掉边框，
 * 见 styles/index.css 与本文件 scoped 样式中的 `.window-maximized` 规则。
 */
async function syncMaximizedClass() {
  if (!desktopApi.value) {
    return
  }

  try {
    const maxed = await desktopApi.value.window.isMaximized()
    document.body.classList.toggle('window-maximized', maxed)
  } catch {
    /* ignore: window API unavailable (e.g. SSR / test) */
  }
}

// 阻止拖拽调整窗口大小时的文本选择
const handleSelectStart = (e: Event) => {
  if (isResizing) {
    e.preventDefault()
    return false
  }
}

onMounted(async () => {
  if (!desktopApi.value) {
    try {
      desktopApi.value = await waitForDesktopApi({ timeoutMs: 5000 })
    } catch (error) {
      console.warn('[App] Desktop bridge not available on initial mount:', error)
    }
  }
  console.info('[App] Desktop bridge available:', Boolean(desktopApi.value))

  if (desktopApi.value) {
    try {
      const savedZoom = await desktopApi.value.settings.get<number>(zoomSettingKey)
      if (
        typeof savedZoom === 'number' &&
        zoomFactors.includes(savedZoom as (typeof zoomFactors)[number])
      ) {
        await setZoomFactor(savedZoom)
      }
    } catch (error) {
      console.warn('[App] Failed to restore UI zoom setting:', error)
    }
  }

  themeStore.initTheme()
  // 在应用启动时加载最近项目和已导入的 PDK
  await Promise.all([loadRecentProjects(), loadPdks()])
  loadVersions()

  await consumeOpenWorkspaceLaunchQuery(route.query.openWorkspace, {
    openProject,
    replaceWorkspaceRoute: async () => {
      await router.replace('/workspace')
    },
    clearOpenWorkspaceQuery: async () => {
      const nextQuery = { ...route.query }
      delete nextQuery.openWorkspace
      await router.replace({ path: route.path, query: nextQuery })
    },
  })

  document.addEventListener('selectstart', handleSelectStart)

  // 启动时先同步一次最大化状态（从持久化会话恢复的场景）
  void syncMaximizedClass()

  if (!desktopApi.value) {
    return
  }

  // 由桌面桥接的 resize 事件统一驱动降级状态，覆盖所有缩放来源。
  unlistenWindowResized = desktopApi.value.window.onResized(() => {
    markResizing()
  })
  unlistenWindowMaximizedChanged = desktopApi.value.window.onMaximizedChanged(
    (isMaximized) => {
      document.body.classList.toggle('window-maximized', isMaximized)
    },
  )
})

onUnmounted(() => {
  document.removeEventListener('selectstart', handleSelectStart)
  if (resizeIdleTimer) {
    clearTimeout(resizeIdleTimer)
    resizeIdleTimer = undefined
  }
  unlistenWindowResized?.()
  unlistenWindowMaximizedChanged?.()
  document.body.classList.remove('window-resizing')
  document.body.classList.remove('window-maximized')
  setWindowResizing(false)
})
</script>

<style>
.renderer-recovery {
  position: fixed;
  z-index: 2147483647;
  inset: auto 1rem 1rem;
  margin-inline: auto;
  max-width: 48rem;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 1rem;
  padding: 1rem;
  border: 1px solid var(--warning-color);
  border-radius: 8px;
  color: var(--text-primary, #222);
  background: var(--bg-primary, white);
  font-size: 14px;
}
.renderer-recovery button {
  flex: none;
  border: 1px solid currentColor;
  border-radius: 5px;
  padding: 4px 8px;
  cursor: pointer;
}

/* Teleport 到 body，需非 scoped 才能作用在传送后的节点上 */
.runtime-backend-overlay {
  position: fixed;
  inset: 0;
  z-index: 20050;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.42);
}

.runtime-backend-panel {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 28px 40px;
  border-radius: 12px;
  background: var(--bg-primary);
  border: 1px solid rgba(128, 128, 128, 0.28);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.4);
  min-width: 240px;
}

.runtime-backend-spinner {
  width: 36px;
  height: 36px;
  border: 3px solid var(--border-color, rgba(128, 128, 128, 0.35));
  border-top-color: var(--accent-color, #4a9eff);
  border-radius: 50%;
  animation: runtime-backend-spin 0.75s linear infinite;
}

.runtime-backend-title {
  margin: 4px 0 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary, #e8e8e8);
}

.runtime-backend-sub {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary, #9ca3af);
  text-align: center;
  line-height: 1.45;
}

@keyframes runtime-backend-spin {
  to {
    transform: rotate(360deg);
  }
}

.runtime-backend-overlay-enter-active,
.runtime-backend-overlay-leave-active {
  transition: opacity 0.22s ease;
}

.runtime-backend-overlay-enter-active .runtime-backend-panel,
.runtime-backend-overlay-leave-active .runtime-backend-panel {
  transition:
    transform 0.22s ease,
    opacity 0.22s ease;
}

.runtime-backend-overlay-enter-from,
.runtime-backend-overlay-leave-to {
  opacity: 0;
}

.runtime-backend-overlay-enter-from .runtime-backend-panel,
.runtime-backend-overlay-leave-to .runtime-backend-panel {
  transform: scale(0.96);
  opacity: 0.85;
}

/*
 * 窗口 resize 期间的性能降级：
 * 无装饰 + 透明窗口下，每一帧的布局/合成代价都很高，叠加 blur、阴影、
 * 过渡/动画会让拖边界的手感明显卡顿。resize 停歇后（App.vue 里通过
 * onResized + 去抖移除 class）自动恢复，所以视觉上几乎感觉不到差别。
 */
.window-resizing,
.window-resizing * {
  transition: none !important;
  animation: none !important;
  filter: none !important;
  -webkit-filter: none !important;
  box-shadow: none !important;
  text-shadow: none !important;
  scroll-behavior: auto !important;
}

/*
 * 额外降级：隐藏带 background-image 渐变绘制的 HUD 角标 / 栅格线等装饰。
 * 这些元素每帧都需要 repaint，单独一个就抵掉半帧预算，resize 期间不渲染
 * 它们能显著提升拖拽流畅度。
 */
.window-resizing .bg-grid,
.window-resizing .layout-content {
  background-image: none !important;
}

.window-resizing .section-card::after {
  display: none !important;
}

/* resize 期间图片用最快速路径重采样，避免触发高质量重采样造成的抖动 */
.window-resizing img {
  image-rendering: auto;
}

.window-resizing {
  cursor: default;
}

/*
 * PrimeVue Toast is rendered by this root component and its internal markup is
 * not scoped. Keep long backend errors, paths, and command output inside the
 * notification bubble instead of letting them spill past the rounded panel.
 */
.app-toast.p-toast {
  width: min(420px, calc(100vw - 32px));
  max-width: calc(100vw - 32px);
}

.app-toast .p-toast-message {
  max-width: 100%;
  overflow: hidden;
}

.app-toast .p-toast-message-content {
  align-items: flex-start;
  min-width: 0;
}

.app-toast .p-toast-message-icon,
.app-toast .p-toast-close-button {
  flex: 0 0 auto;
}

.app-toast .p-toast-message-text {
  flex: 1 1 auto;
  min-width: 0;
  max-width: 100%;
}

.app-toast .p-toast-summary,
.app-toast .p-toast-detail {
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.app-toast .p-toast-detail {
  line-height: 1.45;
}
</style>

<style scoped>
.app-wrapper {
  background: var(--bg-primary);
  width: 100%;
  height: 100%;
  min-height: 0;
  position: relative;
}

.app-container {
  width: 100%;
  height: 100%;
  min-height: 0;
  max-width: 100vw;
  position: relative;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 0;
  border: 1px solid var(--border-color);
}

/*
 * 最大化时取消边框：
 * 最大化后窗口占满屏幕，边框外露出的可能是 webview 白画布（也就是截图里
 * 那片白屏）。去掉边框后 .app-container 能贴住窗口四边，彻底没处可露。
 * body 不会被 scoped 加 data-v 属性（它是 ancestor），`.app-container`
 * 是本组件自身元素，scoped 转换后选择器仍能正确命中。
 */
body.window-maximized .app-container {
  border-radius: 0;
  border: none;
}

.app-main {
  --app-stage-min-width: 320px;
  flex: 1;
  min-height: 0;
  position: relative;
  overflow: hidden;
  display: flex;
  flex-direction: row;
}

.app-stage {
  position: relative;
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

/* Preserve the available route height across the error boundary's two wrappers. */
.app-content > :deep(.ecos-error-boundary-shell),
.app-content > :deep(.ecos-error-boundary-shell > .ecos-error-boundary__content) {
  height: 100%;
  min-height: 0;
}
.app-content {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
}

.step-config-dialog {
  height: min(72vh, 720px);
  min-height: 420px;
}

/* Maximized dialog: the config area fills the window (above the footer)
   instead of stopping at the normal-mode height. */
.p-dialog-maximized .step-config-dialog {
  height: 100%;
}

.workspace-update-backup-overlay {
  position: fixed;
  inset: 0;
  z-index: 130;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.45);
}

.workspace-update-backup-dialog {
  width: min(460px, 100%);
  border: 1px solid var(--border-color);
  border-radius: 14px;
  background: var(--bg-primary);
  box-shadow: 0 26px 70px rgba(0, 0, 0, 0.42);
  padding: 22px;
  color: var(--text-primary);
}

.workspace-update-backup-eyebrow {
  margin: 0 0 8px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent-color);
}

.workspace-update-backup-dialog h2 {
  margin: 0;
  font-size: 19px;
  font-weight: 750;
}

.workspace-update-backup-dialog p:not(.workspace-update-backup-eyebrow) {
  margin: 12px 0 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-secondary);
}

.workspace-update-backup-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 22px;
}

.workspace-update-backup-primary,
.workspace-update-backup-secondary {
  min-height: 34px;
  border-radius: 8px;
  padding: 0 14px;
  font-size: 13px;
  font-weight: 650;
  cursor: pointer;
  transition:
    background-color 0.15s,
    border-color 0.15s,
    color 0.15s,
    opacity 0.15s;
}

.workspace-update-backup-primary {
  border: 1px solid var(--accent-color);
  background: var(--accent-action);
  color: var(--accent-text);
}

.workspace-update-backup-primary:hover {
  opacity: 0.9;
}

.workspace-update-backup-secondary {
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
  color: var(--text-primary);
}

.workspace-update-backup-secondary:hover {
  border-color: var(--accent-color);
}
</style>
