<template>
  <WorkspaceWorkbench
    flow-title="Flow status"
    :loading="flowLoading"
    :nodes="[]"
    agent-only
  >
    <template #left>
      <main
        class="home-dashboard"
        :class="{ 'has-stale': staleRevision !== null }"
        aria-label="Workspace dashboard"
      >
        <div
          v-if="staleResultNotice"
          class="home-dashboard-stale"
          role="status"
          :title="staleResultNotice.detail"
          :aria-description="staleResultNotice.detail"
        >
          <i class="ri-history-line" aria-hidden="true" />
          <span>{{ staleResultNotice.message }}</span>
        </div>
        <WorkspaceFlowDashboard
          :live-log-open="liveLogOpen"
          :log="flowLogView"
          @layout="requestLayoutThumbnail"
          @fork="forkFromStep"
          @toggle-log="liveLogOpen = !liveLogOpen"
        >
          <template #overview>
            <FlowKpiRibbon :items="flowKpis" @open="openFlowKpi" />
          </template>
        </WorkspaceFlowDashboard>
        <BackendLiveLogDock v-if="liveLogOpen" v-bind="flowLogView" />
      </main>
      <FlowInsightsPanel
        dialog-only
        :selected-module="selectedInsight"
        @close="closeInsight"
        :steps="flowInsightSteps"
        :workspace-path="currentProject?.path"
        @chip-viewer-error="showChipViewerProbeError"
        :step-resources="flowInsightResources"
        :db-trends="flowInsightDbTrends"
        :instance-composition="flowInsightComposition"
        :drc="flowInsightDrc"
        :drc-related="flowInsightDrcRelated"
        :sta="flowInsightSta"
        :power-summary="powerSummary"
        :power-summary-loading="powerSummaryLoading"
        :power-summary-error="powerSummaryError"
        :emir-summary="emirSummary"
        :lvs-summary="lvsSummary"
        :lvs-summary-loading="lvsSummaryLoading"
        :lvs-summary-error="lvsSummaryError"
        :antenna-summary="antennaSummary"
        :antenna-summary-loading="antennaSummaryLoading"
        :antenna-summary-error="antennaSummaryError"
        :sta-critical-paths="flowInsightStaPaths"
        :timing-artifacts="flowInsightTimingArtifacts"
        :timing-issues-artifact="flowInsightTimingIssuesArtifact"
        :loading="flowInsightsLoading"
      />
    </template>
  </WorkspaceWorkbench>

  <MacroPlacementOpenDialog
    v-model:visible="showMacroPlacementOpen"
    @edit="void openPendingLayout('edit')"
    @view="void openPendingLayout('view')"
  />

  <Dialog
    v-model:visible="showChecklist"
    modal
    header="Checklist Details"
    :style="{ width: 'min(920px, calc(100vw - 32px))' }"
    :draggable="false"
  >
    <div v-if="resolvedChecklistItems.length" class="checklist-detail-list">
      <section
        v-for="item in resolvedChecklistItems"
        :key="item.id"
        :class="`is-${item.state}`"
      >
        <div>
          <strong>{{ item.title }}</strong
          ><span>{{ item.step }}</span>
        </div>
        <p>{{ item.summary }}</p>
        <p v-if="item.reconciled" class="checklist-reconciled">
          Reconciled with the committed flow: {{ item.reconciled.previousState }} → pass
          ({{ item.reconciled.committedFlowState }})
        </p>
        <button
          type="button"
          class="checklist-evidence-toggle"
          @click="toggleChecklistEvidence(item.id)"
        >
          {{ expandedEvidenceId === item.id ? 'Hide evidence' : 'View evidence' }}
        </button>
        <template v-if="expandedEvidenceId === item.id">
          <template v-if="expandedEvidence?.status === 'ready'">
            <ChecklistEvidenceValue
              v-if="structuredEvidence"
              :value="structuredEvidence"
            />
            <details v-if="structuredEvidence">
              <summary>{{ t('flowRawJson') }}</summary>
              <pre class="checklist-evidence-record">{{ expandedEvidence.text }}</pre>
            </details>
            <pre v-else class="checklist-evidence-record">{{
              expandedEvidence.text
            }}</pre>
          </template>
          <p v-else-if="evidenceErrorLabel(item.id)" class="dialog-empty">
            {{ evidenceErrorLabel(item.id) }}
          </p>
          <p v-else class="dialog-empty">Loading evidence…</p>
        </template>
      </section>
    </div>
    <p v-else class="dialog-empty">No checklist detail is available.</p>
  </Dialog>

  <HomeQorComparisonDialog
    v-model:visible="showQor"
    :detail="qorDetail"
    :empty-label="qorDetailsEmptyLabel"
  />
</template>

<script setup lang="ts">
import { useI18n } from '@/i18n'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Dialog from 'primevue/dialog'
import WorkspaceFlowDashboard from '@/components/workspace-dashboard/WorkspaceFlowDashboard.vue'
import MacroPlacementOpenDialog from '@/components/workspace-dashboard/MacroPlacementOpenDialog.vue'
import {
  isMacroPlacementLayoutStep,
  isUsableLayoutThumbnail,
} from '@/components/workspace-dashboard/layoutThumbnail'
import WorkspaceWorkbench from '@/components/workbench/WorkspaceWorkbench.vue'
import { isFlowInsightsModuleId } from '@/components/flow-insights/flowInsightsModule'
import FlowInsightsPanel from '@/components/flow-insights/FlowInsightsPanel.vue'
import FlowKpiRibbon from '@/components/workspace-dashboard/FlowKpiRibbon.vue'
import {
  buildFlowKpis,
  type FlowKpiTarget,
} from '@/components/workspace-dashboard/flowKpiData'
import ChecklistEvidenceValue from '@/components/workspace-dashboard/ChecklistEvidenceValue.vue'
import { parseChecklistEvidence } from '@/components/workspace-dashboard/checklistEvidenceFormat'
import BackendLiveLogDock from '@/components/workbench/BackendLiveLogDock.vue'
import { useStepForkAction } from '@/composables/useStepForkAction'
import { parseEmirChecklist } from '@/components/flow-insights/emirSummary'
import {
  checklistStatusSummary,
  workspaceResultFreshnessNotice,
} from '@/components/home/dashboardData'
import {
  checklistEvidenceLabel,
  useChecklistEvidence,
} from '@/composables/useChecklistEvidence'
import { buildHomeQorDetailModel } from '@/components/home/qorComparisonData'
import HomeQorComparisonDialog from '@/components/home/HomeQorComparisonDialog.vue'
import { useBackendFlowStages } from '@/composables/useBackendFlowStages'
import { useBackendFlowLogs } from '@/composables/useBackendFlowLogs'
import { type HomeLayoutThumbnail } from '@/composables/useHomeSnapshots'
import { useFlowInsights } from '@/composables/useFlowInsights'
import { usePowerSummary } from '@/composables/usePowerSummary'
import { useAntennaSummary, useLvsSummary } from '@/composables/useStepDetails'
import { useBackendWorkspaceQor } from '@/composables/useBackendWorkspaceQor'
import { useWorkspace } from '@/composables/useWorkspace'
import { beginChipViewerOpening } from '@/composables/chipViewerOpeningStatus'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { getDesktopApi } from '@/platform/desktop'
import {
  buildChipViewerOpenRequest,
  canOpenChipViewer,
  chipViewerLoadingMessage,
} from '@/components/drawingAreaChipViewer'

const route = useRoute()
const router = useRouter()
const selectedInsight = computed(() =>
  isFlowInsightsModuleId(route.query.insight) ? route.query.insight : null,
)

function closeInsight(): void {
  const { insight: _insight, ...query } = route.query
  void router.replace({ path: route.path, query })
}

const { currentProject, showToast } = useWorkspace()
const backendWorkspaceSession = useBackendWorkspaceSession()
const { forkFromStep } = useStepForkAction()
const liveLogOpen = ref(false)
watch(
  () => backendWorkspaceSession.workspaceContextId,
  () => {
    liveLogOpen.value = false
  },
)
const workspaceOverview = computed(() => backendWorkspaceSession.projection.data)
const resultFreshness = computed(() => workspaceOverview.value?.resultFreshness)
const staleRevision = computed(() => {
  const freshness = resultFreshness.value
  return freshness?.status === 'stale' || freshness?.status === 'mixed'
    ? (freshness.staleRevision ?? null)
    : null
})
const { isLoading: flowLoading } = useBackendFlowStages()
const {
  currentWorkspaceFlowExecutionActive,
  flowLogStepName,
  flowLogContentByKey,
  ensureFlowLogSegmentContentLoaded,
  flowLogError,
  flowLogLoading,
  flowLogSegments,
} = useBackendFlowLogs()
const flowLogView = computed(() => ({
  workspacePath: currentProject.value?.path,
  activeStepName: flowLogStepName.value,
  contentByKey: flowLogContentByKey.value,
  ensureContent: ensureFlowLogSegmentContentLoaded,
  error: flowLogError.value,
  executionActive: currentWorkspaceFlowExecutionActive.value,
  loading: flowLogLoading.value,
  segments: flowLogSegments.value,
}))
const staleResultNotice = computed(() => {
  return workspaceResultFreshnessNotice(
    resultFreshness.value,
    currentWorkspaceFlowExecutionActive.value,
  )
})
const checklistItems = computed(() => {
  const section = workspaceOverview.value?.checklist
  return section?.status === 'ready' || section?.status === 'partial'
    ? section.data.findings
    : []
})
const emirSummary = computed(() => parseEmirChecklist(checklistItems.value))
const {
  stepResources: flowInsightResources,
  dbTrends: flowInsightDbTrends,
  instanceComposition: flowInsightComposition,
  drc: flowInsightDrc,
  drcRelated: flowInsightDrcRelated,
  sta: flowInsightSta,
  timingArtifacts: flowInsightTimingArtifacts,
  staCriticalPaths: flowInsightStaPaths,
  timingIssuesArtifact: flowInsightTimingIssuesArtifact,
  loading: flowInsightsLoading,
} = useFlowInsights()
const {
  summary: powerSummary,
  loading: powerSummaryLoading,
  error: powerSummaryError,
} = usePowerSummary()
const {
  summary: lvsSummary,
  loading: lvsSummaryLoading,
  error: lvsSummaryError,
} = useLvsSummary()
const {
  summary: antennaSummary,
  loading: antennaSummaryLoading,
  error: antennaSummaryError,
} = useAntennaSummary()
const { t } = useI18n()
function showChipViewerProbeError(): void {
  showToast({
    severity: 'warn',
    summary: t('chipViewerHighlightFailed'),
    detail: t('chipViewerLayoutUnavailable'),
    life: 6000,
  })
}

const flowInsightSteps = computed(() => flowInsightResources.value?.steps ?? [])
const { state: qorComparisonState } = useBackendWorkspaceQor()
const showQor = ref(false)

const showChecklist = ref(false)
const openingLayoutStep = ref<string | null>(null)
const pendingLayoutThumbnail = ref<HomeLayoutThumbnail | null>(null)
const showMacroPlacementOpen = ref(false)
const resolvedChecklistItems = checklistItems
const {
  expandedFindingId: expandedEvidenceId,
  evidenceState,
  toggleFinding: toggleChecklistEvidence,
} = useChecklistEvidence()

const expandedEvidence = computed(() =>
  expandedEvidenceId.value ? evidenceState(expandedEvidenceId.value) : null,
)
const structuredEvidence = computed(() =>
  expandedEvidence.value?.status === 'ready'
    ? parseChecklistEvidence(expandedEvidence.value.text, t)
    : null,
)

function evidenceErrorLabel(findingId: string): string | null {
  const state = evidenceState(findingId)
  return state?.status === 'unavailable' ? checklistEvidenceLabel(state.code) : null
}
const flowKpis = computed(() =>
  buildFlowKpis({
    qor: qorComparisonState.value.comparison,
    checklist: checklistStatusSummary(resolvedChecklistItems.value),
    sta: flowInsightSta.value,
    drc: flowInsightDrc.value,
    lvs: lvsSummary.value,
    trends: flowInsightDbTrends.value,
  }),
)
const qorDetail = computed(() =>
  buildHomeQorDetailModel(qorComparisonState.value.comparison),
)
const qorDetailsEmptyLabel = 'No current QoR metrics are available.'

function openFlowKpi(target: FlowKpiTarget): void {
  if (target === 'qor') showQor.value = true
  else if (target === 'checklist') showChecklist.value = true
  else
    void router.replace({ path: route.path, query: { ...route.query, insight: target } })
}

function canOpenLayoutThumbnail(thumbnail: HomeLayoutThumbnail): boolean {
  if (!isUsableLayoutThumbnail(thumbnail)) return false
  return canOpenChipViewer({
    chipViewerBusy: openingLayoutStep.value !== null,
    chipViewerEditBusy: false,
    isDesktopRuntime: true,
    projectPath: currentProject.value?.path,
    step: thumbnail.step,
  })
}

function requestLayoutThumbnail(thumbnail: HomeLayoutThumbnail): void {
  if (isMacroPlacementLayoutStep(thumbnail.step)) {
    pendingLayoutThumbnail.value = thumbnail
    showMacroPlacementOpen.value = true
    return
  }
  void openLayoutThumbnail(thumbnail, 'view')
}

async function openPendingLayout(mode: 'view' | 'edit'): Promise<void> {
  const thumbnail = pendingLayoutThumbnail.value
  pendingLayoutThumbnail.value = null
  showMacroPlacementOpen.value = false
  if (thumbnail) await openLayoutThumbnail(thumbnail, mode)
}

async function openLayoutThumbnail(
  thumbnail: HomeLayoutThumbnail,
  mode: 'view' | 'edit',
): Promise<void> {
  const projectPath = currentProject.value?.path
  if (!projectPath || !canOpenLayoutThumbnail(thumbnail)) return

  const openingStatus = beginChipViewerOpening(
    chipViewerLoadingMessage(mode),
    thumbnail.step,
  )
  let started = false
  openingLayoutStep.value = thumbnail.step
  try {
    const desktopApi = getDesktopApi()
    await desktopApi.chipViewer.open(
      buildChipViewerOpenRequest(projectPath, thumbnail.step, mode),
    )
    openingStatus.complete()
    started = true
  } catch (error) {
    console.error(`Failed to open ChipView for ${thumbnail.step} from Home:`, error)
    showToast({
      severity: 'error',
      summary: 'Unable to open Chip Viewer',
      detail: error instanceof Error ? error.message : String(error),
      life: 8000,
    })
  } finally {
    if (!started) openingStatus.finish()
    if (openingLayoutStep.value === thumbnail.step) {
      openingLayoutStep.value = null
    }
  }
}
</script>

<style scoped>
.home-dashboard {
  box-sizing: border-box;
  display: grid;
  gap: 8px;
  grid-template-rows: minmax(min-content, 1fr) auto;
  height: 100%;
  min-height: 0;
  min-width: 0;
  overflow: auto;
  padding: 8px;
}

.home-dashboard.has-stale {
  grid-template-rows: auto minmax(min-content, 1fr) auto;
}

.home-dashboard-stale {
  align-items: center;
  background: var(--bg-secondary);
  border: 1px solid var(--warning-color, #b7791f);
  border-radius: 6px;
  color: var(--text-primary);
  display: flex;
  font-size: 12px;
  gap: 8px;
  min-width: 0;
  padding: 7px 10px;
}

.dialog-empty {
  color: var(--text-secondary);
  font-size: 12px;
  margin: 20px 0;
  text-align: center;
}

.checklist-detail-list {
  display: grid;
  gap: 8px;
}
.checklist-detail-list section {
  border-left: 3px solid var(--text-secondary);
  padding: 8px 10px;
}
.checklist-detail-list section.is-pass {
  border-left-color: var(--success-color);
}
.checklist-detail-list section.is-warning {
  border-left-color: var(--warn-color);
}
.checklist-detail-list section.is-failed {
  border-left-color: var(--danger-color);
}
.checklist-detail-list section > div {
  align-items: baseline;
  display: flex;
  gap: 8px;
  justify-content: space-between;
}
.checklist-detail-list strong {
  color: var(--text-primary);
  font-size: 12px;
}
.checklist-detail-list span,
.checklist-detail-list p,
.checklist-detail-list code {
  color: var(--text-secondary);
  font-size: 12px;
}
.checklist-detail-list p {
  margin: 4px 0;
}
.checklist-detail-list code {
  overflow-wrap: anywhere;
}
.checklist-reconciled {
  font-style: italic;
}
.checklist-evidence-toggle {
  background: none;
  border: none;
  color: var(--primary-color, var(--text-secondary));
  cursor: pointer;
  font-size: 12px;
  padding: 0;
  text-decoration: underline;
}
.checklist-evidence-record {
  background: var(--surface-ground, transparent);
  border: 1px solid var(--surface-border, var(--text-secondary));
  border-radius: 4px;
  color: var(--text-secondary);
  font-size: 11px;
  margin: 4px 0;
  max-height: 240px;
  overflow: auto;
  padding: 8px;
  white-space: pre-wrap;
}
</style>
