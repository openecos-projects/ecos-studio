<template>
  <WorkspaceWorkbench>
    <template #left>
      <div class="workbench-v2-shell">
        <main
          class="home-dashboard workbench-v2 wafer-grid-surface"
          :class="{ 'workspace-flow-dashboard': tab === 'flow' }"
          :aria-label="w('workspace')"
        >
          <BeginnerWorkspaceGuide
            v-if="copilot.experienceMode === 'beginner'"
            :state="journey.state"
            :workspace-path="workspacePath"
            :busy="busy"
            :layout="Boolean(latestLayout)"
            :stale="headerStatus === 'stale'"
            :active-autopilot="activeAutopilot"
            @autopilot="openAutopilot"
            @run="action('run')"
            @inspect="inspectStatus"
            @viewer="action('viewer')"
            @signoff="reviewSignoff"
          />
          <WorkspaceWorkbenchHeader
            @autopilot="openAutopilot"
            @ai-tools="openAiTools"
            :active-tuning="activeTuning"
            :closure-recommended="closureRecommended"
            :guided="copilot.experienceMode === 'beginner'"
            :active-autopilot="activeAutopilot"
            :name="name"
            :pdk="configuration?.pdk"
            :frequency="clockFrequency"
            :workspaces="siblings"
            :workspace-id="studioWorkspaceId"
            :switching="switching"
            @switch-workspace="switchWorkspace"
            :items="telemetry"
            :status="headerStatus"
            :status-step="statusStepLabel"
            :status-detail="statusDetail"
            :journey="journey"
            :operation="latest"
            :tail="logTail"
            :stoppable="stoppable"
            :opening="opening"
            :issues="issues"
            @inspect-status="inspectStatus"
            @diagnosis="statusPanel = 'failure'"
            @readiness="statusPanel = 'readiness'"
            @stop="stop()"
            :busy="busy"
            :resumable="resumable"
            :range-available="journey.total > 0"
            :score="score"
            :spec-panel-open="specPanelOpen"
            @toggle-spec="specPanelOpen = !specPanelOpen"
            :viewer-available="Boolean(latestLayout)"
            @action="action"
            @navigate="navigate"
            :project-available="Boolean(projectContext)"
            :baseline-available="
              Boolean(projectContext && baselineId && baselineId !== studioWorkspaceId)
            "
            @tune="clockOpen = true"
            :is-baseline="isBaseline"
            :can-set-baseline="canSetBaseline"
            :setting-baseline="settingBaseline"
            @set-baseline="setBaseline"
            @compare="compareInProjectHub"
          />
          <nav class="workspace-tabs" :aria-label="w('workspace')">
            <button
              v-for="id in workbenchTabs"
              :key="id"
              :aria-current="tab === id ? 'page' : undefined"
              @click="navigate(id)"
            >
              {{ w(id) }}
            </button>
          </nav>
          <section
            v-if="tab === 'flow'"
            class="workbench-body flow-body"
            :aria-label="w('flow')"
          >
            <WorkspaceFlowDashboard
              :operation="active"
              :preflight-steps="preflightSteps"
              :awaiting-macros="journey.awaitingMacros"
              :snapshots="layouts"
              :selected-step-id="selectedNode?.id"
              @details="selectStep($event.id)"
              @signoff="navigate('signoff')"
            />
            <Transition name="step-drawer-slide">
              <StepDetailDrawer
                :workspace-path="workspacePath"
                v-if="selectedNode"
                :step="selectedNode"
                :previous="nodes[selectedIndex - 1]?.id"
                :next="nodes[selectedIndex + 1]?.id"
                :busy="busy || !canRunStep"
                :workspace-handle="workspaceSession.workspaceId"
                :workspace-revision="revision"
                :reset-busy="busy"
                :forkable="
                  selectedNode.status === 'succeeded' && forkTargets.has(selectedNode.id)
                "
                :log="flowLogView"
                :diagnosis="selectedStepDiagnosis"
                :blocked-by="selectedStepBlockedBy"
                :readiness-diagnostics="selectedStepReadinessDiagnostics"
                :repair-context="diagnosticContext"
                :workspace-params="workspaceParams"
                :existing-workspace-ids="existingWorkspaceIds"
                :harden-gds-path="hardenGdsPath"
                :harden-gds-unavailable-reason="hardenGdsUnavailableReason"
                :gds-opening="gdsOpening"
                @close="navigate('flow')"
                @select="selectStep"
                @run="runStep"
                @fork="forkSelected"
                @params="navigate('params', undefined, selectedNode.id)"
                @viewer="openSelectedLayout"
                @edit-routes="openLayoutStep($event, { routeEdit: true })"
                @open-gds="openSelectedHardenGds"
                @logs="navigate('logs', undefined, selectedNode.id)"
                @analysis="navigate('analysis', analysisForStep(selectedNode.id))"
                @repaired-and-run="applyRepairAndRun"
                @preview-repair="openCustomizedRepair"
                @jump="jump"
                @fix="fix"
                @open-source="openSource"
                @agent="ask"
                @bundle="bundle"
              />
            </Transition>
          </section>
          <WorkbenchLogsTab
            v-else-if="tab === 'logs'"
            :step="stepId"
            :steps="logSteps"
            :flow-steps="steps.map(({ label }) => label)"
            :log-view="flowLogView"
            :project-root="projectRoot"
            :baseline-workspace-id="baselineId"
            :baseline-workspace-path="baselineWorkspacePath"
            :selected-run="selectedRun"
            :history-log="historyLog"
            :log-loading="logLoading"
            :runs="runs"
            @select-step="selectLogStep"
            @open-source="openSource"
            @log="log"
          />
          <section
            v-if="analysisMounted"
            v-show="tab === 'analysis'"
            class="workbench-body"
          >
            <EngineeringAnalysisHub
              :tab="analysisTab"
              :workspace-path="workspacePath"
              :revision="revision ?? undefined"
              :snapshot="analysisSnapshot"
              :loading="analysisLoading"
              :error="analysisError"
              :comparison="comparison"
              :spec-metrics="specMetrics"
              :findings="findings"
              :steps="steps"
              :can-fork="canForkSuggestion"
              @fork-suggestion="forkSuggestion"
              @open-project-compare="openProjectHub({ hubTab: 'compare' })"
              @refresh="refreshAnalysis"
              @tab="navigate('analysis', $event)"
              @recipe="applyTiming"
              @open-params-step="openAnalysisParameters"
              @open-layout="(step) => (step ? openLayoutStep(step) : openLayout())"
              @go-flow="navigate('flow')"
            />
          </section>
          <section
            v-if="paramsMounted"
            v-show="tab === 'params'"
            class="workbench-body wb-stack"
            :aria-label="w('params')"
          >
            <div v-if="source" class="tech-card wb-card wb-stack">
              <div class="wb-row">
                <strong class="font-mono-tech">{{ source.file }}:{{ source.line }}</strong
                ><button class="wb-button" @click="source = undefined">
                  {{ w('close') }}
                </button>
              </div>
              <pre class="wb-log font-mono-tech">{{ source.content }}</pre>
            </div>
            <WorkspaceDesignConfiguration
              v-if="showConfiguration"
              ref="configurationEditor"
              :configuration="configuration"
              :inputs="preflightInputs"
              :revision="revision"
              :disabled="busy"
              @saved="action('refresh')"
              @close="showConfiguration = false"
            />
            <WorkbenchParameters
              :key="workspaceSession.sessionId"
              :snapshot="snapshotToApply"
              :snapshots="snapshots"
              :sweep-available="Boolean(projectContext)"
              :workspace-handle="workspaceSession.workspaceId"
              :revision="revision"
              :steps="steps"
              :step="tab === 'params' ? stepId : undefined"
              :metrics="recipeMetrics"
              :config-key="configKey"
              :recipe="recipe"
              :apply-request="applyRequest"
              :busy="busy || experimentPending"
              @saved="recordParameterSave"
              @apply-snapshot="applySnapshot"
              @fork-snapshot="forkSnapshot"
              @snapshot-handled="snapshotToApply = undefined"
              @sweep="experiments.openSweep"
              @select="recipe = $event"
              @fork="forkRecipe"
              @select-step="navigate('params', undefined, $event)"
              @configuration="showConfiguration = !showConfiguration"
            />
            <DesignFilesManageDialog
              v-if="showConfiguration"
              v-model="showConfiguration"
              inline
            />
          </section>
          <section v-if="tab === 'signoff'" class="workbench-body">
            <InlineSignoffPanel
              ref="signoffPanel"
              :gates="gates"
              :workspace-path="workspacePath"
              :findings="findings"
              :steps="steps"
              :running="busy"
              @open-layout="openLayoutStep($event)"
              @analysis="navigate('analysis', $event)"
            />
          </section>
        </main>
        <LayoutSelectionBar :selection="selection" />
        <WorkspaceStatusDialogs
          v-model="statusPanel"
          :diagnosis="diagnosis"
          :readiness="readiness"
          :checking="checking"
          @check="checkReadiness"
          @jump="jump"
          @agent="ask"
          @bundle="bundle"
          @analysis="
            diagnosticAnalysis(diagnosis?.causeStep ?? diagnosis?.step ?? undefined)
          "
          @fix="fix"
          @inspect-step="inspectDiagnosticStep"
          @open-source="openSource"
        />
        <WorkspaceRepairDialog
          v-if="repair && diagnosticContext"
          :action="repair"
          :context="diagnosticContext"
          :existing-workspace-ids="existingWorkspaceIds"
          @close="repair = undefined"
          @repaired="refreshRepair"
          @open-workspace="openRepairedWorkspace"
          @repaired-and-run="applyRepairAndRun"
        />
        <Transition name="step-drawer-slide">
          <aside
            v-if="specPanelOpen"
            id="workspace-spec-panel"
            ref="specDrawerRef"
            class="workspace-spec-drawer"
            role="dialog"
            tabindex="-1"
            :aria-label="w('specNotes')"
          >
            <header class="workspace-spec-panel-bar">
              <strong>{{ w('specNotes') }}</strong>
              <div class="wb-row">
                <button
                  v-if="projectContext"
                  class="wb-button"
                  type="button"
                  @click="openProjectSpecConfig"
                >
                  {{ label('Edit in Spec & Config', '前往规格与配置编辑') }}
                </button>
                <button
                  class="wb-button spec-panel-close"
                  type="button"
                  @click="specPanelOpen = false"
                >
                  {{ w('close') }}
                </button>
              </div>
            </header>
            <template v-if="studioMetadata">
              <DesignSpecCard
                :key="workspacePath"
                readonly
                show-actions
                :targets="studioMetadata.specTargets"
                :metrics="specMetrics"
                :frequency-mhz="configuration?.frequencyMaxMhz"
                @navigate-action="navigateSpecAction"
              />
              <WorkspaceAnnotationEditor
                v-if="studioWorkspaceId"
                :key="studioWorkspaceId"
                compact
                :annotation="annotation"
                :disabled="savingAnnotation"
                @save="studio.saveAnnotation"
              />
            </template>
            <p v-else class="wb-muted">{{ w('specNotesUnavailable') }}</p>
          </aside>
        </Transition>
      </div>
    </template>
  </WorkspaceWorkbench>
  <ClockOverrideDialog
    v-if="clockOpen"
    :frequency="clockFrequency"
    :constraint="clockConstraint"
    :loading="clockLoading"
    :sources-available="Boolean(projectRoot)"
    :sweep-available="Boolean(projectContext && !busy && !experimentPending)"
    :verification-available="Boolean(manifest && studioWorkspaceId && !busy)"
    :project-root="projectRoot"
    :raw-content="clockContent"
    :mtime-ms="clockMtime"
    :readonly="clockReadonly"
    @close="clockOpen = false"
    @source="openClockSource"
    @params="tuneClock"
    @sweep="openFrequencySweep"
    @refresh="refreshClock"
    @verify="forkClockVerification"
  />
  <ParameterSweepModal
    v-if="sweep && studioWorkspaceId"
    :initial-kind="sweep === 'frequency' ? 'frequency' : 'parameter'"
    :recipe="recipeSweep"
    :source-id="studioWorkspaceId"
    :workspaces="[{ id: studioWorkspaceId }]"
    :occupied-ids="occupiedSweepIds"
    :busy="experimentPending"
    :error="sweepError"
    @close="sweep = undefined"
    @create="experiments.launchSweep"
  />
  <PreRunPreflightDialog
    :handle="dialog === 'reset' ? undefined : workspaceSession.workspaceId"
    :config="preflightInputs"
    :range="runOptions"
    :visible="dialog !== null"
    :issues="dialog === 'reset' ? [] : checks"
    :can-run="dialog !== 'inspect'"
    :title="dialog === 'reset' ? w('reset') : undefined"
    :description="confirmationDescription"
    :confirm-label="
      dialog === 'reset'
        ? w('reset')
        : fullRun
          ? undefined
          : runOptions.resume
            ? w('resume')
            : w('range')
    "
    @close="dialog = null"
    @fix="fixIssue"
    @run="confirmPreflight"
  />
  <RunRangeDialog
    :visible="rangeOpen"
    :steps="steps"
    :initial="stepId"
    @close="rangeOpen = false"
    @run="runRange"
  />
</template>

<script setup lang="ts">
import { SHELL_ACTIONS_KEY } from '@/shell/shellActions'
import {
  normalizeLocalPath,
  parsePersistedStepFailure,
  type RemediationAction,
} from '@ecos-studio/shared'
import {
  flowDiagnosticBadges,
  rootFailure,
} from '@/components/workbench-v2/flowDiagnostics'
import { stepShortLabel } from '@/components/workbench-v2/diagnosticCopy'
import type { RepairAndRunPayload } from '@/components/workbench-v2/StepDiagnosticPanel.vue'
import { buildFlowTopology } from '@/components/workspace-dashboard/flowTopology'
import { inject, computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { WorkspaceIterationSnapshot } from '@ecos-studio/shared'
import { resetFlowApi } from '@/api/flow'
import { CMDEnum, StepEnum, sameFlowStepName } from '@/api/type'
import { useWorkspace } from '@/composables/useWorkspace'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useBackendFlowStages } from '@/composables/useBackendFlowStages'
import { useFlowRunner, type FlowRunOptions } from '@/composables/useFlowRunner'
import { useChipViewerBridge } from '@/composables/useChipViewerBridge'
import { nextForkTargets, useStepForkAction } from '@/composables/useStepForkAction'
import { requestHomeRunArtifactReset } from '@/composables/homeRunArtifacts'
import { readProjectTextFile } from '@/utils/projectFiles'
import WorkspaceWorkbench from '@/components/workbench/WorkspaceWorkbench.vue'
import DesignFilesManageDialog from '@/components/DesignFilesManageDialog.vue'
import WorkspaceFlowDashboard from '@/components/workspace-dashboard/WorkspaceFlowDashboard.vue'
import { dashboardFlowSteps } from '@/components/workspace-dashboard/flowDashboardData'
import {
  isMacroPlacementLayoutStep,
  isUsableLayoutThumbnail,
} from '@/components/workspace-dashboard/layoutThumbnail'
import { workspaceResultFreshnessNotice } from '@/components/home/dashboardData'
import { hasChipViewerEdits } from '@/components/step-config/useStagedStepConfigSave'
import WorkspaceWorkbenchHeader from '@/components/workbench-v2/WorkspaceWorkbenchHeader.vue'
import LayoutSelectionBar from '@/components/workbench-v2/LayoutSelectionBar.vue'
import {
  readinessIssues,
  useWorkspaceReadiness,
} from '@/components/workbench-v2/useWorkspaceReadiness'
import WorkspaceRepairDialog from '@/components/workbench-v2/WorkspaceRepairDialog.vue'
import { useDiagnosticActions } from '@/components/workbench-v2/useDiagnosticActions'
import WorkspaceStatusDialogs from '@/components/workbench-v2/WorkspaceStatusDialogs.vue'
import ClockOverrideDialog from '@/components/workbench-v2/ClockOverrideDialog.vue'
import WorkbenchLogsTab from '@/components/workbench-v2/WorkbenchLogsTab.vue'
import {
  openClockVerificationBranch,
  useClockInspector,
} from '@/components/workbench-v2/useClockInspector'
import { useWorkbenchProject } from '@/components/workbench-v2/useWorkbenchProject'
import {
  projectSourcePath,
  type LogSourceLocation,
} from '@/components/workbench-v2/logSourceLinks'
import {
  specGapDestination,
  workbenchSpecScorecard,
} from '@/components/workbench-v2/workbenchSpecScorecard'
import StepDetailDrawer, {
  type StepRunAction,
} from '@/components/workbench-v2/StepDetailDrawer.vue'
import PreRunPreflightDialog from '@/components/workbench-v2/PreRunPreflightDialog.vue'
import RunRangeDialog from '@/components/workbench-v2/RunRangeDialog.vue'
import { useEngineeringAnalysis } from '@/composables/useEngineeringAnalysis'
import {
  findStepGdsStatus,
  launchGdsView,
  type StepGdsUnavailableReason,
} from '@/composables/useGdsViewLaunch'
import EngineeringAnalysisHub from '@/components/workbench-v2/EngineeringAnalysisHub.vue'
import WorkspaceDesignConfiguration from '@/components/workbench-v2/WorkspaceDesignConfiguration.vue'
import WorkbenchParameters from '@/components/workbench-v2/WorkbenchParameters.vue'
import InlineSignoffPanel from '@/components/workbench-v2/InlineSignoffPanel.vue'
import {
  buildWorkspaceJourney,
  isStoppedOperation,
  stepToken,
} from '@/components/workbench-v2/workspaceJourney'
import {
  analysisForStep,
  analysisTabFor,
  workbenchQuery,
  workbenchTabFor,
  workbenchTabs,
  type AnalysisTab,
  type WorkbenchTab,
} from '@/components/workbench-v2/workbenchNavigation'
import { useWorkbenchI18n } from '@/components/workbench-v2/workbenchV2I18n'
import {
  diagnoseFailure,
  type FailureAction,
} from '@/components/workbench-v2/failureDiagnosis'
import { useWorkbenchRuns } from '@/components/workbench-v2/useWorkbenchRuns'
import { useWorkbenchPreflight } from '@/components/workbench-v2/useWorkbenchPreflight'
import { useWorkbenchLayout } from '@/components/workbench-v2/useWorkbenchLayout'
import type { PreRunIssue } from '@/components/workbench-v2/preRunChecks'
import type { RecipeId } from '@/components/workbench-v2/ppaRecipes'
import {
  useWorkbenchOverview,
  sectionData,
} from '@/components/workbench-v2/useWorkbenchOverview'
import { useWorkbenchLogView } from '@/components/workbench-v2/useWorkbenchLogView'
import { useWorkbenchFork } from '@/components/workbench-v2/useWorkbenchFork'
import { rememberWorkspaceManagementReturnRoute } from '@/utils/workspaceNavigation'
import { invalidateProjectDiscovery } from '@/utils/projectManagementRead'
import { useCopilotStore } from '@/stores/copilotStore'
import { findActiveTuning } from '@/modules/ai/tools/activeTuning'
import { shouldRecommendClosure } from '@/modules/ai/closure/closureRecommendation'
import { isActiveAutopilotStatus, type AutopilotStatus } from '@ecos/ai-core/autopilot'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import BeginnerWorkspaceGuide from '@/modules/ai/experience/BeginnerWorkspaceGuide.vue'
import DesignSpecCard from '@/components/project-hub/DesignSpecCard.vue'
import ParameterSweepModal from '@/components/project-hub/ParameterSweepModal.vue'
import WorkspaceAnnotationEditor from '@/components/project-hub/WorkspaceAnnotationEditor.vue'
import type { SpecActionKind } from '@/components/project-hub/specContract'
import { useWorkbenchStudioMeta } from '@/components/workbench-v2/useWorkbenchStudioMeta'
import { useWorkbenchExperiments } from '@/components/workbench-v2/useWorkbenchExperiments'
import { workspaceParameterKey } from '@/components/step-config/stepConfigSession'
import '@/components/workbench-v2/workbench.css'
import '@/components/project-hub/projectHub.css'

const { w, label, sweepCreatedLabel } = useWorkbenchI18n()
const route = useRoute()
const router = useRouter()
const {
  currentProject,
  workspaceSession,
  invalidateWorkspaceResources,
  restoreActiveWorkspaceFileScope,
  showToast,
} = useWorkspace()
const session = useBackendWorkspaceSession()
const workspacePath = computed(() => currentProject.value?.path)
const copilot = useCopilotStore()
watch(
  workspacePath,
  () => {
    if (!copilot.status && !copilot.refreshing) void copilot.refresh()
  },
  { immediate: true, flush: 'post' },
)
const signoffPanel = ref<InstanceType<typeof InlineSignoffPanel>>()
async function reviewSignoff() {
  await navigate('signoff')
  await nextTick()
  await signoffPanel.value?.exportSignoffPackage()?.catch(report)
}
const overview = computed(() => session.projection.data)
const configuration = computed(() => sectionData(overview.value?.configuration))
const revision = computed(
  () =>
    sectionData(overview.value?.revision)?.workspaceRevision ??
    workspaceSession.value.workspaceRevision,
)
const freshness = computed(() => overview.value?.resultFreshness)
const name = computed(
  () =>
    overview.value?.identity.workspaceName ??
    currentProject.value?.name ??
    workspacePath.value?.split(/[/\\]/).filter(Boolean).pop() ??
    w('workspace'),
)
const { projectedSteps } = useBackendFlowStages()
const findings = computed(() => sectionData(overview.value?.checklist)?.findings ?? [])
const { forkFromStep } = useStepForkAction()
const tab = computed(() => workbenchTabFor(route.query))
const analysisTab = computed(() =>
  analysisTabFor(route.query.insight ?? route.query.analysisTab),
)
const {
  snapshot: analysisSnapshot,
  loading: analysisLoading,
  error: analysisError,
  refresh: refreshAnalysis,
} = useEngineeringAnalysis(workspacePath, revision, () => {
  if (tab.value === 'analysis')
    return analysisTab.value === 'quality' ? null : analysisTab.value
  return tab.value === 'signoff' ? 'timing' : null
})
const { comparison, telemetry, recipeMetrics, specMetrics, gates } = useWorkbenchOverview(
  overview,
  computed(() => analysisSnapshot.value?.timing),
)
const { isRunning, runFlow, runAllFlow } = useFlowRunner()
const viewer = useChipViewerBridge(workspacePath, undefined, {
  onResumeFlow: (event) => {
    void handleViewerResumeFlow(event.step).catch(report)
  },
})
const selection = viewer.selection

const {
  active,
  latest,
  runs,
  stoppable,
  selectedRun,
  historyLog,
  logLoading,
  refresh,
  stop,
  log,
  clearLog,
  report,
} = useWorkbenchRuns(workspacePath)
const {
  layouts,
  latestLayout,
  macroLayout,
  opening,
  openLayout: openSavedLayout,
  openLayoutStep,
  detectPreFloorplanMacroCount,
} = useWorkbenchLayout(workspacePath, report)
const nodes = computed(() =>
  dashboardFlowSteps(projectedSteps?.value ?? [], findings.value, layouts.value),
)
const steps = computed(() =>
  (projectedSteps?.value ?? []).map((step) => ({
    id: step.stepId,
    state: step.state,
    label: step.name,
  })),
)
const forkTargets = computed(() => nextForkTargets(nodes.value))
const stepId = computed(() =>
  typeof route.query.step === 'string' ? route.query.step : undefined,
)
const selectedIndex = computed(() =>
  nodes.value.findIndex((node) => node.id === stepId.value),
)
const selectedNode = computed(() => nodes.value[selectedIndex.value])
const recipe = ref<RecipeId>()
const applyRequest = ref(0)
const snapshotToApply = ref<WorkspaceIterationSnapshot>()
const specPanelOpen = ref(false)
const specDrawerRef = ref<HTMLElement | null>(null)

function isInsideSpecDrawerOrToggle(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (specDrawerRef.value?.contains(target)) return true
  if (target.closest('.workbench-spec-toggle')) return true
  if (target.closest('[aria-controls="workspace-spec-panel"]')) return true
  return false
}

watch(specPanelOpen, (open, _previous, onCleanup) => {
  if (!open) return
  void nextTick(() => {
    specDrawerRef.value?.focus({ preventScroll: true })
  })
  const handleOutsidePointerDown = (event: PointerEvent) => {
    if (!isInsideSpecDrawerOrToggle(event.target)) {
      specPanelOpen.value = false
    }
  }
  const handleOutsideFocusIn = (event: FocusEvent) => {
    if (!isInsideSpecDrawerOrToggle(event.target)) {
      specPanelOpen.value = false
    }
  }
  const handleEscape = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      specPanelOpen.value = false
    }
  }
  document.addEventListener('pointerdown', handleOutsidePointerDown, true)
  document.addEventListener('focusin', handleOutsideFocusIn, true)
  document.addEventListener('keydown', handleEscape, true)
  onCleanup(() => {
    document.removeEventListener('pointerdown', handleOutsidePointerDown, true)
    document.removeEventListener('focusin', handleOutsideFocusIn, true)
    document.removeEventListener('keydown', handleEscape, true)
  })
})
const analysisMounted = ref(false)
const paramsMounted = ref(false)
const macroAutoLaunchNotice = ref<string | null>(null)
const statusPanel = ref<'failure' | 'readiness'>()
let sawActiveRunForWorkspace = false
const autoOpenedMacroKeys = new Set<string>()
const showConfiguration = ref(false)
const configurationEditor = ref<InstanceType<typeof WorkspaceDesignConfiguration>>()
const source = ref<{ file: string; line: number; content: string }>()
const runOptions = ref<FlowRunOptions>({})
const dialog = ref<'run' | 'restart' | 'inspect' | 'reset' | null>(null)
const fullRun = computed(
  () =>
    !runOptions.value.fromStep && !runOptions.value.toStep && !runOptions.value.resume,
)
const confirmationDescription = computed(() =>
  dialog.value === 'reset'
    ? label(
        'Clear saved results and reset every step in this workspace?',
        '清除已保存的结果并重置工作区的所有步骤？',
      )
    : dialog.value === 'restart' ||
        (dialog.value === 'run' && fullRun.value && journey.value.state === 'finished')
      ? label('Rerunning will replace existing flow results.', '重跑将替换现有流程结果。')
      : undefined,
)
const rangeOpen = ref(false)
const actionPending = ref(false)
watch(
  tab,
  (value) => {
    if (value === 'analysis') analysisMounted.value = true
    if (value === 'params') paramsMounted.value = true
  },
  { immediate: true },
)
watch([workspacePath, () => workspaceSession.value.sessionId], () => {
  specPanelOpen.value = false
  analysisMounted.value = tab.value === 'analysis'
  paramsMounted.value = tab.value === 'params'
  macroAutoLaunchNotice.value = null
  statusPanel.value = undefined
  sawActiveRunForWorkspace = false
  autoOpenedMacroKeys.clear()
  dialog.value = null
  rangeOpen.value = false
  recipe.value = undefined
  applyRequest.value = 0
  snapshotToApply.value = undefined
  showConfiguration.value = false
  source.value = undefined
})
watch(
  () => route.query,
  (query) => {
    if (query.insight || query.tab === 'iterations' || query.analysisTab === 'checklist')
      void router
        .replace({
          path: route.path,
          query: workbenchQuery(query, tab.value, {
            analysis: analysisTab.value,
            step: stepId.value,
          }),
          hash: route.hash,
        })
        ?.catch(report)
  },
  { immediate: true },
)

const {
  flowLogView,
  logSteps,
  logText,
  logTail,
  currentWorkspaceFlowExecutionActive,
  loadFailedLog,
} = useWorkbenchLogView(workspacePath, stepId)
const {
  checks,
  manifest,
  inputs: preflightInputs,
  workspaceParams,
  read: readPreflight,
} = useWorkbenchPreflight(
  workspacePath,
  configuration,
  computed(() => freshness.value?.status),
  computed(() => false),
)
const studio = useWorkbenchStudioMeta({
  path: workspacePath,
  sessionId: () => workspaceSession.value.sessionId,
  identity: computed(() => overview.value?.identity),
  manifest,
  report,
})
const {
  context: projectContext,
  workspaceId: studioWorkspaceId,
  metadata: studioMetadata,
  saving: savingAnnotation,
  annotation,
  snapshots,
} = studio
const projectRoot = computed(
  () => projectContext.value?.projectRoot ?? manifest.value?.root_path,
)
const background = useBackgroundOperationStore()
const activeAutopilot = computed(() => {
  const workspace = studioWorkspaceId.value
  const normalizedRoot = projectRoot.value ? normalizeLocalPath(projectRoot.value) : ''
  if (!workspace || !normalizedRoot) return undefined
  const s = background.runnerSessions?.find(
    (item) =>
      item.kind === 'autopilot' &&
      normalizeLocalPath(item.projectRoot) === normalizedRoot &&
      item.workspaceId === workspace &&
      isActiveAutopilotStatus(item.status as AutopilotStatus),
  )
  return s && { ...s, status: s.status as AutopilotStatus }
})
const activeTuning = computed(() =>
  findActiveTuning(background.runnerSessions, projectRoot.value, studioWorkspaceId.value),
)
const autopilotExecuting = computed(() =>
  Boolean(
    activeAutopilot.value &&
    !['awaiting_decision', 'awaiting_credentials'].includes(activeAutopilot.value.status),
  ),
)
const tuningExecuting = computed(() =>
  Boolean(activeTuning.value && activeTuning.value.status !== 'awaiting_approval'),
)
const hasOngoingFlowStep = computed(() =>
  steps.value.some((step) => step.state === 'running'),
)
const running = computed(() =>
  Boolean(
    active.value ||
    isRunning.value ||
    currentWorkspaceFlowExecutionActive.value ||
    autopilotExecuting.value ||
    tuningExecuting.value ||
    hasOngoingFlowStep.value,
  ),
)
const workspaceBusy = computed(() => running.value || actionPending.value)
const busy = computed(() => workspaceBusy.value || hasChipViewerEdits(viewer))
const overviewSteps = computed(() => sectionData(overview.value?.flow)?.steps ?? [])
const persistedRoot = computed(() =>
  rootFailure(overviewSteps.value, latest.value?.error?.step),
)
const manualMacroBlocked = computed(
  () =>
    persistedRoot.value?.failure?.code === 'macro.manual_placement_required' ||
    findings.value.some(
      (finding) =>
        finding.id === 'manual.macro.placement.required' &&
        (finding.blocked || finding.state === 'failed' || finding.state === 'fail'),
    ) ||
    Boolean(
      latest.value?.flowBlock?.failedItems?.includes('manual.macro.placement.required'),
    ),
)
const journey = computed(() =>
  buildWorkspaceJourney(steps.value, {
    configured: Boolean(configuration.value?.pdk && configuration.value.topModule),
    running: running.value,
    manualMacros: Boolean(
      preflightInputs.value.manualMacroGate || manualMacroBlocked.value,
    ),
    manualMacroBlocked: manualMacroBlocked.value,
    failed:
      (latest.value?.state === 'failed' && !isStoppedOperation(latest.value)) ||
      (!latest.value && Boolean(persistedRoot.value)),
  }),
)
watch(
  [running, () => journey.value.state],
  ([isActive, state]) => {
    if (isActive || state === 'running') {
      sawActiveRunForWorkspace = true
      return
    }
    if (state !== 'awaiting_manual_macros') {
      macroAutoLaunchNotice.value = null
      return
    }
    const path = workspacePath.value
    const sessionId = workspaceSession.value.sessionId
    if (!sawActiveRunForWorkspace || !path) return
    const key = `${path}:${sessionId}:${latest.value?.operationId ?? revision.value ?? 0}`
    if (autoOpenedMacroKeys.has(key)) return
    autoOpenedMacroKeys.add(key)
    sawActiveRunForWorkspace = false
    void (async () => {
      const macroCount = await detectPreFloorplanMacroCount()
      if (
        workspacePath.value !== path ||
        workspaceSession.value.sessionId !== sessionId ||
        journey.value.state !== 'awaiting_manual_macros'
      )
        return
      if (macroCount === 0) {
        macroAutoLaunchNotice.value = label(
          'No hard macros detected in this design — you can resume the flow directly.',
          '当前设计未检测到硬宏单元，可直接继续运行流程。',
        )
        return
      }
      const opened = await openMacroLayout({ silent: true })
      if (workspacePath.value !== path || workspaceSession.value.sessionId !== sessionId)
        return
      macroAutoLaunchNotice.value = opened
        ? label(
            'Chip Viewer opened. Save the macro placements, close the viewer, then select Resume here.',
            '已自动打开版图视图。保存宏单元摆放并关闭窗口后，回到此处点击「继续运行」。',
          )
        : label(
            'Could not auto-open Chip Viewer. Click to launch manually.',
            '未能自动打开版图视图，请点击手动打开。',
          )
    })().catch(report)
  },
  { immediate: true },
)
const baselineId = computed(
  () =>
    manifest.value?.qor_baseline?.workspace_id ??
    comparison.value?.baselineWorkspaceId ??
    overview.value?.identity.baselineWorkspaceId,
)
const baselineWorkspacePath = computed(
  () =>
    manifest.value?.workspaces.find(
      ({ workspace_id }) => workspace_id === baselineId.value,
    )?.workspace_path,
)
const closureRecommended = computed(() =>
  shouldRecommendClosure(
    specMetrics.value,
    recipeMetrics.value.utilization,
    recipeMetrics.value.overflow,
  ),
)
function openAiTools() {
  const tuning = activeTuning.value?.sessionId
  void router
    .push({
      path: '/workspace/ai-tools',
      ...(tuning ? { query: { tuning } } : {}),
    })
    ?.catch(report)
}
function openAutopilot() {
  if (activeAutopilot.value)
    void router
      .push({
        path: '/workspace/autopilot',
        query: { session: activeAutopilot.value.sessionId },
      })
      ?.catch(report)
  else void router.push('/workspace/autopilot')?.catch(report)
}
const {
  result: readiness,
  busy: checking,
  check: checkReadiness,
  steps: preflightSteps,
} = useWorkspaceReadiness(
  () => ({ projectPath: projectRoot.value, workspacePath: workspacePath.value }),
  () =>
    JSON.stringify([
      workspaceSession.value.sessionId,
      revision.value,
      configuration.value,
      freshness.value,
    ]),
)
const {
  siblings,
  switching,
  switchWorkspace,
  isBaseline,
  canSetBaseline,
  settingBaseline,
  setBaseline,
} = useWorkbenchProject({
  manifest,
  metadata: studioMetadata,
  baselineId,
  workspaceId: studioWorkspaceId,
  workspacePath,
  refresh: async () => {
    await session.refresh()
  },
  report,
})
const score = computed(() =>
  workbenchSpecScorecard(studioMetadata.value?.specTargets, specMetrics.value),
)
const clockFrequency = computed(
  () => configuration.value?.frequencyMaxMhz ?? preflightInputs.value.frequencyMhz,
)
const {
  visible: clockOpen,
  loading: clockLoading,
  constraint: clockConstraint,
  rawContent: clockContent,
  mtimeMs: clockMtime,
  readonly: clockReadonly,
  refresh: refreshClock,
} = useClockInspector(
  projectRoot,
  computed(() => manifest.value?.base_design.sdc),
)
watch([workspacePath, () => workspaceSession.value.sessionId], () => {
  clockOpen.value = false
})
const experiments = useWorkbenchExperiments({
  studio,
  manifest,
  busy,
  report,
  refresh: readPreflight,
})
const {
  sweep,
  completion: sweepCompletion,
  pending: experimentPending,
  occupiedIds: occupiedSweepIds,
  sweepError,
} = experiments
watch(sweepCompletion, (completion) => {
  if (!completion) return
  showToast({
    severity: completion.created === completion.total ? 'success' : 'warn',
    summary: sweepCreatedLabel(completion.created, completion.total),
    detail: label(
      `Project Hub · Analysis · ${completion.batchId}`,
      `项目中心 · 分析 · ${completion.batchId}`,
    ),
  })
})
const recipeSweep = computed(() => {
  const current = sweep.value
  if (!current || current === 'frequency') return undefined
  return {
    prefix: current.id,
    fromStep: current.earliestAffectedStep,
    changes: current.changes.map((change) => ({
      ...change,
      key: workspaceParameterKey(change.step, change.key),
    })),
  }
})

const { forkWorkspace, forkRecipe, canForkSuggestion, forkSuggestion } = useWorkbenchFork(
  {
    nodes,
    forkTargets,
    manifest,
    readPreflight,
    busy,
    openProjectHub,
    report,
    forkFromStep,
  },
)
const canRunStep = computed(() => {
  const selected = stepToken(selectedNode.value?.id ?? '')
  if (selected === 'harden' || selected === 'signoff') {
    return ['lvs', 'drc', 'postroutelec', 'rcx', 'sta', 'poweranalysis'].every((id) =>
      nodes.value.some(
        (step) =>
          stepToken(step.id) === id &&
          step.status === 'succeeded' &&
          step.checkState === 'passed',
      ),
    )
  }
  return (
    !journey.value.awaitingMacros ||
    selected === 'macroplacement' ||
    selectedIndex.value <
      nodes.value.findIndex(({ id }) => stepToken(id) === 'macroplacement')
  )
})
const diagnosis = computed(() => {
  if (journey.value.state !== 'failed' && !journey.value.awaitingMacros) return undefined
  const failure = latest.value?.state === 'failed' ? latest.value : undefined
  const root = persistedRoot.value
  const liveError = failure?.error
  const eventFailure = parsePersistedStepFailure(liveError)
  const persisted = root?.failure?.code ? root.failure : (eventFailure ?? root?.failure)
  const step =
    persisted?.cause_step ||
    root?.stepId ||
    failure?.error?.step ||
    failure?.flowBlock?.step ||
    failure?.currentStep ||
    failure?.step ||
    journey.value.failed?.id ||
    (journey.value.awaitingMacros ? 'macroPlacement' : '')
  return diagnoseFailure(
    {
      step,
      persistedFailure: persisted,
      code:
        persisted?.code ??
        (liveError?.code === 'flow_failed' ? undefined : liveError?.code),
      hint: failure?.error?.hint,
      message:
        failure?.error?.message ??
        (journey.value.awaitingMacros ? w('awaiting_manual_macros') : undefined),
      flowGate: Boolean(failure?.flowBlock) || journey.value.awaitingMacros,
      logs: logText(step),
    },
    label,
  )
})
watch(
  () => diagnosis.value?.step,
  (step) => {
    if (step) loadFailedLog(step)
  },
  { immediate: true },
)
const existingWorkspaceIds = computed(
  () => manifest.value?.workspaces.map((item) => item.workspace_id) ?? [],
)
const flowBadges = computed(() =>
  flowDiagnosticBadges(
    projectedSteps?.value ?? [],
    buildFlowTopology(nodes.value).edges,
    journey.value.awaitingMacros,
    preflightSteps.value,
  ),
)
const selectedStepDiagnosis = computed(() => {
  const node = selectedNode.value
  if (!node) return undefined
  const workspaceDiag = diagnosis.value
  if (
    workspaceDiag &&
    sameFlowStepName(node.id, workspaceDiag.causeStep ?? workspaceDiag.step ?? '')
  ) {
    return workspaceDiag
  }
  if (node.failure) {
    const cause = node.failure.cause_step
    if (cause && !sameFlowStepName(cause, node.id)) return undefined
    return diagnoseFailure(
      {
        step: node.id,
        persistedFailure: node.failure,
        logs: logText(node.id),
      },
      label,
    )
  }
  if (node.status === 'failed') {
    return diagnoseFailure(
      {
        step: node.id,
        logs: logText(node.id),
      },
      label,
    )
  }
  return undefined
})
const selectedStepBlockedBy = computed(() => {
  const node = selectedNode.value
  if (!node || selectedStepDiagnosis.value) return undefined
  const badge = flowBadges.value.get(node.id)
  if (badge?.state !== 'blocked') return undefined
  const causeNode = nodes.value.find((candidate) =>
    sameFlowStepName(candidate.id, badge.cause),
  )
  const causeStepId = causeNode?.id ?? badge.cause
  const causeLabel = causeNode?.label ?? stepShortLabel(causeStepId)
  const rootDiag =
    diagnosis.value &&
    sameFlowStepName(causeStepId, diagnosis.value.causeStep ?? diagnosis.value.step ?? '')
      ? diagnosis.value
      : causeNode?.failure
        ? diagnoseFailure(
            {
              step: causeStepId,
              persistedFailure: causeNode.failure,
            },
            label,
          )
        : undefined
  return { stepId: causeStepId, label: causeLabel, diagnosis: rootDiag }
})
const selectedStepReadinessDiagnostics = computed(() => {
  const node = selectedNode.value
  if (!node || !readiness.value || readiness.value.availability !== 'checked') return []
  return readiness.value.diagnostics.filter(
    (item) =>
      ['blocker', 'warning'].includes(item.severity) &&
      item.cause_step &&
      sameFlowStepName(item.cause_step, node.id) &&
      item.code !== selectedStepDiagnosis.value?.code,
  )
})
const freshnessNotice = computed(() =>
  workspaceResultFreshnessNotice(freshness.value, running.value),
)
const stopped = computed(
  () => isStoppedOperation(latest.value) || Boolean(journey.value.stopped),
)
const resumable = computed(() => {
  const { state, completed, total, failed, awaitingMacros } = journey.value
  return (
    state !== 'running' &&
    (stopped.value ||
      Boolean(failed) ||
      awaitingMacros ||
      (completed > 0 && completed < total))
  )
})
const headerStatus = computed(() => {
  if (journey.value.state === 'running') return 'running'
  if (latest.value?.state === 'cancelled' || journey.value.stopped) return 'cancelled'
  if (journey.value.awaitingMacros) return 'awaiting_manual_macros'
  if (stopped.value) return 'stopped'
  if (journey.value.state === 'failed') return 'failed'
  if (freshness.value?.status === 'stale' || freshness.value?.status === 'mixed')
    return 'stale'
  return undefined
})
const issues = computed(() => readinessIssues(readiness.value, diagnosis.value))
watch([headerStatus, issues], ([status, currentIssues]) => {
  if (
    status === 'running' ||
    (statusPanel.value === 'failure' && status !== 'failed') ||
    (statusPanel.value === 'readiness' && !currentIssues.length)
  )
    statusPanel.value = undefined
})
const statusStep = computed(() =>
  headerStatus.value === 'stopped' || headerStatus.value === 'cancelled'
    ? journey.value.stopped?.id || latest.value?.currentStep || latest.value?.step
    : diagnosis.value?.causeStep || diagnosis.value?.step,
)
const statusNode = computed(() =>
  nodes.value.find((node) => sameFlowStepName(node.id, statusStep.value || '')),
)
const statusStepLabel = computed(
  () => statusNode.value?.label || stepShortLabel(statusStep.value),
)
const statusDetail = computed(() => {
  switch (headerStatus.value) {
    case 'awaiting_manual_macros':
      return (
        macroAutoLaunchNotice.value ||
        label(
          'Save the macro placements in Chip Viewer, close it, then select Resume here.',
          '在版图视图中保存宏单元摆放并关闭窗口后，回到此处点击「继续运行」。',
        )
      )
    case 'failed':
      return [label('Inspect failure', '查看失败原因'), statusStepLabel.value]
        .filter(Boolean)
        .join(' · ')
    case 'stopped':
    case 'cancelled':
      return [
        statusStepLabel.value,
        latest.value?.error?.message,
        statusNode.value ? label('Inspect step', '查看步骤') : w('logsShort'),
      ]
        .filter(Boolean)
        .join(' · ')
    case 'stale':
      return freshnessNotice.value?.detail || w('refresh')
    default:
      return undefined
  }
})
function inspectStatus() {
  if (headerStatus.value === 'awaiting_manual_macros') void openMacroLayout()
  else if (statusNode.value) inspectDiagnosticStep(statusNode.value.id)
  else if (headerStatus.value === 'failed') statusPanel.value = 'failure'
  else navigate('logs')
}
function openAnalysisParameters(step: string) {
  const name = step === 'timing_opt' ? 'timing_optimization' : step
  return navigate(
    'params',
    undefined,
    nodes.value.find((node) => sameFlowStepName(node.id, name))?.id ?? name,
  )
}
function navigate(next: WorkbenchTab, analysis?: AnalysisTab, step?: string) {
  if (next !== 'logs') clearLog()
  return router
    .push({
      path: route.path,
      query: workbenchQuery(route.query, next, { analysis, step }),
      hash: route.hash,
    })
    ?.catch(report)
}
const drawerDismissExclusions =
  '.step-inspector-drawer, .flow-step-card, dialog[open], [role="dialog"], .p-dialog, .p-popover, .p-component-overlay'
let drawerPointer:
  | { id: number; startX: number; startY: number; dragged: boolean }
  | undefined

function trackDrawerPointer(event: PointerEvent) {
  if (event.button !== 0 || !event.isPrimary) return
  drawerPointer =
    tab.value === 'flow' && selectedNode.value
      ? {
          id: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          dragged: false,
        }
      : undefined
}
function updateDrawerPointer(event: PointerEvent) {
  if (
    drawerPointer?.id === event.pointerId &&
    Math.hypot(
      event.clientX - drawerPointer.startX,
      event.clientY - drawerPointer.startY,
    ) > 6
  ) {
    drawerPointer.dragged = true
  }
}
function cancelDrawerPointer(event: PointerEvent) {
  if (drawerPointer?.id === event.pointerId) drawerPointer = undefined
}
function dismissDrawerOnClick(event: MouseEvent) {
  const dragged = drawerPointer?.dragged
  drawerPointer = undefined
  if (
    (event.detail > 0 && dragged) ||
    tab.value !== 'flow' ||
    !selectedNode.value ||
    !(event.target instanceof Element) ||
    event.target.closest(drawerDismissExclusions)
  )
    return
  void navigate('flow')
}
function dismissDrawerOnEscape(event: KeyboardEvent) {
  if (
    event.key === 'Escape' &&
    !event.defaultPrevented &&
    tab.value === 'flow' &&
    selectedNode.value &&
    !document.querySelector('dialog[open], [role="dialog"]:not(.p-popover), .p-dialog')
  ) {
    event.preventDefault()
    void navigate('flow')
  }
}
let isViewActive = true
let recoveredOnMount = false
let externalSyncInFlight = false
function syncExternalWorkspaceProgress(): void {
  if (!isViewActive || externalSyncInFlight) return
  const path = workspacePath.value
  if (!path || currentProject.value?.designTool === 'frontend') return
  const status = session.projection?.status
  if (status === 'loading') return
  externalSyncInFlight = true
  const runSync = async () => {
    if (!isViewActive || workspacePath.value !== path) return
    if (status === 'idle' || status === 'error' || status === 'stale') {
      if (typeof session.start === 'function') {
        await session.start(path, { forceRefresh: true })
        return
      }
    }
    await session.refresh?.({ silent: true })
  }
  void (
    typeof restoreActiveWorkspaceFileScope === 'function'
      ? restoreActiveWorkspaceFileScope()
          .catch(() => undefined)
          .then(runSync)
      : runSync()
  )
    .catch(report)
    .finally(() => {
      externalSyncInFlight = false
    })
}
function recoverBackendWorkspaceSession(): void {
  if (!isViewActive || recoveredOnMount) return
  const path = workspacePath.value
  if (!path || currentProject.value?.designTool === 'frontend') return
  const status = session.projection?.status
  const needsRecovery = status === 'idle' || status === 'error' || status === 'stale'
  const shouldSyncActiveAutopilot = status === 'ready' && Boolean(activeAutopilot.value)
  if (!needsRecovery && !shouldSyncActiveAutopilot) return
  recoveredOnMount = true
  const startRecovery = () => {
    if (!isViewActive || workspacePath.value !== path) return
    const latestStatus = session.projection?.status
    if (latestStatus === 'loading' || latestStatus === 'refreshing') return
    if (typeof session.start === 'function') {
      void session.start(path, { forceRefresh: true })
      return
    }
    void session.refresh?.()
  }
  if (typeof restoreActiveWorkspaceFileScope === 'function') {
    void restoreActiveWorkspaceFileScope().catch(report).finally(startRecovery)
    return
  }
  startRecovery()
}
watch(
  [
    () => activeAutopilot.value?.sessionId,
    () => activeAutopilot.value?.status,
    () => activeAutopilot.value?.round,
    () => activeAutopilot.value?.seq,
    () => activeTuning.value?.sessionId,
    () => activeTuning.value?.status,
    () => activeTuning.value?.round,
  ],
  (
    [
      nextAutoId,
      nextAutoStatus,
      nextAutoRound,
      nextAutoSeq,
      nextTuneId,
      nextTuneStatus,
      nextTuneRound,
    ],
    [
      prevAutoId,
      prevAutoStatus,
      prevAutoRound,
      prevAutoSeq,
      prevTuneId,
      prevTuneStatus,
      prevTuneRound,
    ],
  ) => {
    if (!isViewActive) return
    if (nextAutoId && !prevAutoId && !recoveredOnMount) {
      if (session.projection?.status === 'ready') {
        recoverBackendWorkspaceSession()
        return
      }
    }
    const changed =
      nextAutoId !== prevAutoId ||
      nextAutoStatus !== prevAutoStatus ||
      nextAutoRound !== prevAutoRound ||
      nextAutoSeq !== prevAutoSeq ||
      nextTuneId !== prevTuneId ||
      nextTuneStatus !== prevTuneStatus ||
      nextTuneRound !== prevTuneRound
    if (!changed) return
    if (
      prevAutoId === undefined &&
      prevTuneId === undefined &&
      nextAutoId === undefined &&
      nextTuneId === undefined
    )
      return
    syncExternalWorkspaceProgress()
    void readPreflight()
  },
)
watch(revision, (next, previous) => {
  if (next && previous && next !== previous) void readPreflight()
})
const externalFlowActive = computed(
  () =>
    autopilotExecuting.value ||
    tuningExecuting.value ||
    (hasOngoingFlowStep.value && !active.value && !isRunning.value),
)
watch(
  [externalFlowActive, workspacePath],
  ([activeExternal, path], _, onCleanup) => {
    if (!activeExternal || !path || currentProject.value?.designTool === 'frontend')
      return
    const timer = setInterval(() => {
      if (!isViewActive || (typeof document !== 'undefined' && document.hidden)) return
      void background.refreshRunnerSessions?.()
      syncExternalWorkspaceProgress()
    }, 3000)
    onCleanup(() => clearInterval(timer))
  },
  { immediate: true },
)
onMounted(() => {
  isViewActive = true
  recoveredOnMount = false
  void background.refreshRunnerSessions?.()
  void nextTick(() => {
    recoverBackendWorkspaceSession()
  })
  document.addEventListener('pointerdown', trackDrawerPointer, true)
  document.addEventListener('pointermove', updateDrawerPointer, true)
  document.addEventListener('pointerup', updateDrawerPointer, true)
  document.addEventListener('pointercancel', cancelDrawerPointer, true)
  document.addEventListener('click', dismissDrawerOnClick, true)
  document.addEventListener('keydown', dismissDrawerOnEscape)
})
onUnmounted(() => {
  isViewActive = false
  document.removeEventListener('pointerdown', trackDrawerPointer, true)
  document.removeEventListener('pointermove', updateDrawerPointer, true)
  document.removeEventListener('pointerup', updateDrawerPointer, true)
  document.removeEventListener('pointercancel', cancelDrawerPointer, true)
  document.removeEventListener('click', dismissDrawerOnClick, true)
  document.removeEventListener('keydown', dismissDrawerOnEscape)
})
function selectStep(step: string) {
  const matched = nodes.value.find((node) => sameFlowStepName(node.id, step))
  navigate('flow', undefined, matched?.id ?? step)
}
function inspectDiagnosticStep(step: string) {
  selectStep(step)
}
function selectLogStep(step: string) {
  clearLog()
  navigate('logs', undefined, step || undefined)
}
async function tuneClock() {
  clockOpen.value = false
  showConfiguration.value = true
  await navigate('params', undefined, 'Synthesis')
  await nextTick()
  configurationEditor.value?.focusClock()
}
function applyTiming() {
  recipe.value = 'timing'
  applyRequest.value++
  navigate('params')
}
function openMacroLayout(options?: { silent?: boolean; macroEdit?: boolean }) {
  if (journey.value.state === 'awaiting_manual_macros') {
    // The gated step has no published output. Edit its completed input.
    return openLayoutStep(StepEnum.PRE_FLOORPLAN, { ...options, macroEdit: true })
  }
  if (options?.macroEdit) return openLayoutStep('macro_placement', options)
  const step =
    macroLayout.value?.step ??
    steps.value.find(({ id }) => stepToken(id) === 'prefloorplan')?.id ??
    StepEnum.PRE_FLOORPLAN
  return openLayoutStep(step, options)
}
function openLayout(thumbnail = latestLayout.value) {
  if (
    journey.value.state === 'awaiting_manual_macros' &&
    thumbnail &&
    isMacroPlacementLayoutStep(thumbnail.step)
  )
    return openMacroLayout()
  return openSavedLayout(thumbnail)
}
function openSelectedLayout() {
  const step = selectedNode.value
  if (isUsableLayoutThumbnail(step?.thumbnail)) void openLayout(step.thumbnail)
  else if (isUsableLayoutThumbnail(step?.macroPlacementSource))
    void openLayout(step.macroPlacementSource)
}
const hardenGdsPath = ref<string | null>(null)
const hardenGdsUnavailableReason = ref<StepGdsUnavailableReason | null>(null)
const gdsOpening = ref(false)
let hardenGdsLookupToken = 0
watch(
  [
    workspacePath,
    revision,
    () => workspaceSession.value.state,
    () => selectedNode.value?.id,
    () => selectedNode.value?.path,
    () => selectedNode.value?.status,
  ],
  ([path, , sessionState, selectedStepId, selectedStepPath]) => {
    const token = ++hardenGdsLookupToken
    const isHarden =
      selectedStepId?.trim().toLowerCase() === 'harden' ||
      selectedStepPath?.trim().toLowerCase() === 'harden'
    if (!path || !isHarden || sessionState !== 'active') {
      hardenGdsPath.value = null
      hardenGdsUnavailableReason.value = null
      return
    }
    void findStepGdsStatus(path, 'harden')
      .then((resolved) => {
        if (token === hardenGdsLookupToken) {
          hardenGdsPath.value = resolved.gdsPath
          hardenGdsUnavailableReason.value = resolved.unavailableReason
        }
      })
      .catch((error) => {
        if (token !== hardenGdsLookupToken) return
        hardenGdsPath.value = null
        hardenGdsUnavailableReason.value = 'error'
        report(error)
      })
  },
  { immediate: true },
)
async function openSelectedHardenGds() {
  const path = workspacePath.value
  if (!path || gdsOpening.value) return
  gdsOpening.value = true
  try {
    await launchGdsView(
      {
        gdsPath: hardenGdsPath.value ?? undefined,
        workspacePath: path,
        step: 'harden',
      },
      {
        showToast: (toast) => {
          if (typeof showToast === 'function') showToast(toast)
          else report(toast.detail ?? toast.summary)
        },
      },
    )
  } catch (error) {
    report(error)
  } finally {
    gdsOpening.value = false
  }
}
function waitForChipViewerEditRelease(timeoutMs = 5000): Promise<boolean> {
  if (!hasChipViewerEdits(viewer)) return Promise.resolve(true)
  return new Promise((resolve) => {
    let stop: (() => void) | undefined
    const timer = setTimeout(() => {
      stop?.()
      resolve(!hasChipViewerEdits(viewer))
    }, timeoutMs)
    stop = watch(
      () => hasChipViewerEdits(viewer),
      (editing) => {
        if (editing) return
        clearTimeout(timer)
        stop?.()
        resolve(true)
      },
    )
  })
}
async function handleViewerResumeFlow(step: string) {
  const targetPath = workspacePath.value
  const targetSessionId = workspaceSession.value.sessionId
  if (!targetPath) return
  const released = await waitForChipViewerEditRelease()
  if (
    workspacePath.value !== targetPath ||
    workspaceSession.value.sessionId !== targetSessionId
  )
    return
  if (isMacroPlacementLayoutStep(step))
    recordParameterSave(['macro.placements'], 'manual')
  await Promise.allSettled([session.refresh(), readPreflight(), refresh()])
  if (
    !released ||
    busy.value ||
    workspacePath.value !== targetPath ||
    workspaceSession.value.sessionId !== targetSessionId
  )
    return
  const refreshed = revision.value
  if (
    typeof refreshed === 'number' &&
    Number.isInteger(refreshed) &&
    refreshed > (workspaceSession.value.workspaceRevision ?? -1)
  )
    workspaceSession.value.workspaceRevision = refreshed
  await runAllFlow({ resume: true })
}
async function check(mode: 'run' | 'restart' | 'inspect', options: FlowRunOptions = {}) {
  if ((busy.value && mode !== 'inspect') || actionPending.value) return
  const target = workspacePath.value
  const sessionId = workspaceSession.value.sessionId
  actionPending.value = true
  try {
    await readPreflight()
    if (target !== workspacePath.value || sessionId !== workspaceSession.value.sessionId)
      return
    runOptions.value = options
    dialog.value = mode
  } catch (error) {
    report(error)
  } finally {
    actionPending.value = false
  }
}
async function confirmPreflight() {
  const mode = dialog.value
  if (
    busy.value ||
    mode === 'inspect' ||
    !mode ||
    (mode !== 'reset' && checks.value.some((issue) => issue.severity === 'error'))
  )
    return
  dialog.value = null
  actionPending.value = true
  try {
    if (mode === 'reset') {
      const directory = workspacePath.value
      if (!directory) return
      const sessionId = workspaceSession.value.sessionId
      const result = await resetFlowApi({
        cmd: CMDEnum.reset_flow,
        data: {
          directory,
          workspaceHandle: workspaceSession.value.workspaceId,
          workspaceRevision: revision.value,
        },
      })
      if (result.response !== 'success')
        throw new Error(result.message?.[0] ?? w('reset'))
      if (
        sessionId !== workspaceSession.value.sessionId ||
        directory !== workspacePath.value
      )
        return
      if (typeof result.data?.workspaceRevision === 'number')
        workspaceSession.value.workspaceRevision = result.data.workspaceRevision
      requestHomeRunArtifactReset(directory)
      invalidateWorkspaceResources('all')
      void refresh()
      return
    }
    await runAllFlow({
      ...runOptions.value,
      ...(mode === 'restart' || (journey.value.state === 'finished' && fullRun.value)
        ? { rerun: true }
        : {}),
      ...(checks.value.some(({ id }) => id === 'stale')
        ? { allowStaleResources: true }
        : {}),
    })
  } catch (error) {
    report(error)
  } finally {
    actionPending.value = false
  }
}
function fixIssue(issue: PreRunIssue) {
  dialog.value = null
  if (
    issue.id === 'rtl' ||
    issue.id === 'pdk' ||
    issue.id === 'top' ||
    issue.id === 'clock'
  ) {
    if (projectContext.value) {
      openProjectConfig(issue.id === 'rtl')
      return
    }
    if (issue.id !== 'clock') showConfiguration.value = true
  }
  navigate(issue.targetTab)
}
const shell = inject(SHELL_ACTIONS_KEY, null)
function diagnosticAnalysis(step?: string) {
  return navigate('analysis', step ? analysisForStep(step) : 'verification', step)
}
const {
  context: diagnosticContext,
  repair,
  configKey,
  ask,
  bundle,
  jump,
} = useDiagnosticActions({
  project: projectRoot,
  workspace: workspacePath,
  id: studioWorkspaceId,
  diagnosis,
  params: (step) => navigate('params', undefined, step),
  analysis: diagnosticAnalysis,
  layout: (step) => openLayoutStep(step, { silent: true }),
  macros: () => openMacroLayout({ macroEdit: true }),
  createWorkspace: () => shell?.openNewBackendWizard(),
  resources: () => router.push('/tools'),
  doctor: () => shell?.openDoctor(),
  design: () => fix('open_config'),
  source: openSource,
  report,
})
async function refreshRepair() {
  invalidateProjectDiscovery()
  await Promise.all([session.refresh(), checkReadiness('fast'), readPreflight()]).catch(
    report,
  )
}
async function openRepairedWorkspace(id: string, signoff = false) {
  try {
    const original = workspacePath.value
    await readPreflight()
    if (original !== workspacePath.value) return
    await switchWorkspace(id)
    if (signoff && studioWorkspaceId.value === id) await navigate('signoff')
  } catch (error) {
    report(error)
  }
}
function openCustomizedRepair(action: RemediationAction) {
  if (!diagnosticContext.value) return
  repair.value = action
}
async function applyRepairAndRun(payload: RepairAndRunPayload) {
  invalidateProjectDiscovery()
  try {
    repair.value = undefined
    const originalPath = workspacePath.value
    if (payload.workspaceId) {
      await readPreflight()
      if (originalPath !== workspacePath.value) return
      await switchWorkspace(payload.workspaceId)
      const activeName =
        studioWorkspaceId.value ?? workspacePath.value?.split(/[/\\]/).pop()
      if (activeName !== payload.workspaceId) return
      await Promise.allSettled([session.refresh(), refresh()])
      await nextTick()
    } else {
      await Promise.allSettled([
        session.refresh(),
        checkReadiness('fast'),
        readPreflight(),
        refresh(),
      ])
      await nextTick()
      if (originalPath !== workspacePath.value) return
      const refreshed = revision.value
      if (
        typeof refreshed === 'number' &&
        Number.isInteger(refreshed) &&
        refreshed > (workspaceSession.value.workspaceRevision ?? -1)
      ) {
        workspaceSession.value.workspaceRevision = refreshed
      }
    }
    if (busy.value) return
    if (selectedNode.value) void navigate('flow')
    if (payload.actionId === 'rerun_step' && payload.rerunFromStep) {
      await runFlow({ step: payload.rerunFromStep, rerun: true })
    } else if (payload.rerunFromStep) {
      await runAllFlow({ fromStep: payload.rerunFromStep })
    } else {
      await runAllFlow({ resume: true })
    }
  } catch (error) {
    report(error)
  }
}
function fix(hint: FailureAction) {
  if (hint === 'open_doctor') shell?.openDoctor()
  else if (hint === 'open_checklist') navigate('signoff')
  else if (hint === 'resume') action('resume')
  else if (hint === 'open_macros') void openMacroLayout({ macroEdit: true })
  else if (hint === 'open_logs')
    navigate('logs', undefined, diagnosis.value?.step ?? undefined)
  else {
    if (hint === 'open_config') {
      if (projectContext.value) {
        openProjectConfig()
        return
      }
      showConfiguration.value = true
    }
    navigate('params', undefined, diagnosis.value?.step ?? undefined)
  }
}
function openClockSource(file: string, line?: number) {
  clockOpen.value = false
  openProjectSource(file, line)
}
async function forkClockVerification() {
  const project = manifest.value
  const id = studioWorkspaceId.value
  const workspace = workspacePath.value
  if (!project || !id || busy.value) return
  clockOpen.value = false
  try {
    await openClockVerificationBranch(
      project,
      id,
      () =>
        workspacePath.value === workspace &&
        projectRoot.value === project.root_path &&
        !busy.value,
    )
  } catch (error) {
    report(error)
  }
}
function openFrequencySweep() {
  clockOpen.value = false
  void experiments.openSweep('frequency')?.catch(report)
}
async function openSource(location: LogSourceLocation) {
  const root = projectRoot.value
  const file = root && projectSourcePath(location.file, root, workspacePath.value)
  if (file && openProjectSource(file, location.line)) return
  const path = workspacePath.value
  if (!path) return
  navigate('params', undefined, diagnosis.value?.step ?? undefined)
  const roots = [
    ...new Set(
      [path, manifest.value?.root_path].filter((root): root is string => Boolean(root)),
    ),
  ]
  for (const root of roots) {
    try {
      const content = await readProjectTextFile(location.file, { projectPath: root })
      if (workspacePath.value !== path) return
      const start = Math.max(0, location.line - 7)
      source.value = {
        ...location,
        content: content
          .split('\n')
          .slice(start, location.line + 5)
          .map(
            (line, index) =>
              `${start + index + 1 === location.line ? '▶' : ' '} ${start + index + 1}  ${line}`,
          )
          .join('\n'),
      }
      return
    } catch {
      /* Try the owning project directory if the file is relative. */
    }
  }
  if (workspacePath.value === path)
    source.value = {
      ...location,
      content: label('Source file could not be opened.', '无法打开源文件。'),
    }
}
function action(
  id: 'run' | 'resume' | 'range' | 'fork' | 'viewer' | 'preflight' | 'refresh' | 'reset',
) {
  if (id === 'run') void check(stopped.value ? 'restart' : 'run')
  if (id === 'preflight') void check('inspect')
  if (id === 'resume' && !busy.value) void check('run', { resume: true })
  if (id === 'range' && !busy.value) rangeOpen.value = true
  if (id === 'reset' && !busy.value) dialog.value = 'reset'
  if (id === 'fork' && !busy.value) void forkWorkspace()?.catch(report)
  if (id === 'viewer') void openLayout()?.catch(report)
  if (id === 'refresh') {
    void Promise.all([session.refresh(), readPreflight(), refresh()]).catch(report)
  }
}
function runStep(action: StepRunAction) {
  const step = selectedNode.value
  if (!step || busy.value || !canRunStep.value) return
  if (action === 'runOnly') void runFlow({ step: step.id })?.catch(report)
  else if (action === 'force') void runFlow({ step: step.id, rerun: true })?.catch(report)
  else if (action === 'runFrom') void check('run', { fromStep: step.id })
  else if (action === 'runTo') void check('run', { toStep: step.id })
}
function runRange(from: string, to: string) {
  rangeOpen.value = false
  if (busy.value) return
  const start = steps.value.findIndex(({ id }) => id === from)
  if (start < 0 || steps.value.findIndex(({ id }) => id === to) < start) return
  void check('run', { fromStep: from, toStep: to })
}
function forkSelected() {
  const step = selectedNode.value
  const next = step && forkTargets.value.get(step.id)
  if (step && next) void forkFromStep(step, next)?.catch(report)
}
function projectHubLocation(extra: Record<string, string> = {}) {
  const root = projectRoot.value
  const id = studioWorkspaceId.value
  return {
    path: '/workspace/projects',
    query: {
      projectRoot: root,
      workspaceId: id,
      ...(root && id
        ? { returnWs: id, returnWsPath: workspacePath.value }
        : { workspacePath: workspacePath.value }),
      ...extra,
    },
  }
}
function openProjectHub(extra?: Record<string, string>) {
  rememberWorkspaceManagementReturnRoute(route)
  void router.push(projectHubLocation(extra))?.catch(report)
}
function openProjectSource(file: string, line?: number) {
  const root = projectRoot.value
  const id = studioWorkspaceId.value
  const path = workspacePath.value
  if (!root || !id || !path) return false
  rememberWorkspaceManagementReturnRoute(route)
  void router
    .push({
      path: '/workspace/projects',
      query: {
        projectRoot: root,
        hubTab: 'sources',
        file,
        ...(line === undefined ? {} : { line: String(line) }),
        returnWs: id,
        returnWsPath: path,
      },
    })
    ?.catch(report)
  return true
}
function compareInProjectHub() {
  if (!baselineId.value || !studioWorkspaceId.value) return
  openProjectHub({
    hubTab: 'overview',
    compareA: baselineId.value,
    compareB: studioWorkspaceId.value,
  })
}
function openProjectConfig(sources = false) {
  openProjectHub(
    sources ? { hubTab: 'config', configView: 'sources' } : { hubTab: 'config' },
  )
}
function openProjectSpecConfig() {
  specPanelOpen.value = false
  openProjectConfig()
}
function navigateSpecAction(action: SpecActionKind) {
  specPanelOpen.value = false
  if (action === 'clock_tune') tuneClock()
  else if (action === 'area_tune') {
    recipe.value = 'area'
    navigate('params', undefined, 'preFloorplan')
  } else {
    navigate('analysis', specGapDestination[action].analysis)
  }
}
function recordParameterSave(
  sets: string[],
  source: NonNullable<WorkspaceIterationSnapshot['source']>,
) {
  const title = {
    manual: label('Parameter edit', '参数编辑'),
    recipe: label('PPA recipe', 'PPA 方案'),
    restore: label('Applied snapshot', '已应用快照'),
  }
  void studio.recordIteration(sets, source, title[source])?.catch(report)
}
function applySnapshot(snapshot: WorkspaceIterationSnapshot) {
  if (busy.value || experimentPending.value) return
  snapshotToApply.value = snapshot
  navigate('params')
}
async function forkSnapshot(snapshot: WorkspaceIterationSnapshot) {
  const id = await experiments.forkSnapshot(snapshot).catch(report)
  if (id) openProjectHub({ hubTab: 'details', workspaceId: id })
}
</script>

<style scoped>
.workbench-v2-shell {
  position: relative;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}
.workbench-v2 {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
  overflow: auto;
  padding: 0 8px 8px;
  color: var(--text-primary);
  font-size: 13px;
}
.workspace-spec-panel-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border-color);
}
.workspace-spec-drawer {
  position: absolute;
  inset-block: 0;
  inset-inline-end: 0;
  z-index: 25;
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: min(460px, 90%);
  padding: 12px 14px;
  overflow: auto;
  background: var(--bg-primary);
  border-inline-start: 1px solid var(--border-color);
  box-shadow: var(--shadow-popover, -8px 0 24px rgba(0, 0, 0, 0.18));
  outline: none;
}
.workbench-body {
  flex: 1 0 auto;
  min-width: 0;
}
.flow-body {
  position: relative;
  display: flex;
  flex: 1 1 0;
  min-height: 300px;
  overflow: hidden;
}
.flow-body > :first-child {
  flex: 1;
  min-width: 0;
}
.flow-body > :deep(.step-inspector-drawer) {
  position: absolute;
  inset-block: 0;
  inset-inline-end: 0;
  width: min(540px, 84%);
  background: var(--bg-primary);
  border-inline-start: 1px solid var(--border-color);
  box-shadow: var(--shadow-popover);
  z-index: 10;
}
.step-drawer-slide-enter-active,
.step-drawer-slide-leave-active {
  transition: transform 180ms cubic-bezier(0.2, 0, 0, 1);
}
.step-drawer-slide-leave-active {
  pointer-events: none;
}
.step-drawer-slide-enter-from,
.step-drawer-slide-leave-to {
  transform: translateX(100%);
}
@media (prefers-reduced-motion: reduce) {
  .step-drawer-slide-enter-active,
  .step-drawer-slide-leave-active {
    transition: none;
  }
}
</style>
