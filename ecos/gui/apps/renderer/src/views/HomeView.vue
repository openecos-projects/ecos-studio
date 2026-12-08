<template>
  <div class="home-view-root">
    <WorkspaceWorkbench>
      <template #left>
        <Splitter
          layout="vertical"
          class="home-flow-splitter"
          :class="{ 'is-inspector-collapsed': !selectedStep }"
          :gutter-size="7"
          @resizeend="saveInspectorSizes($event.sizes)"
          :pt="{ gutterHandle: { 'aria-label': 'Resize step inspector' } }"
        >
          <SplitterPanel
            :size="inspectorSizes[0]"
            :min-size="MIN_PANEL_SIZE"
            class="home-flow-canvas"
          >
            <main
              class="home-dashboard"
              :class="{ 'has-stale': staleResultNotice }"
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
                ref="flowDashboard"
                v-model:selected-step-id="selectedStepId"
                @layout="requestLayoutThumbnail"
                @inspect-step="inspectorTab = $event.tab"
              >
                <template #overview>
                  <section
                    class="dashboard-section status-card qor-card flow-status-card"
                  >
                    <header class="dashboard-section-header">
                      <div><h2>Quality of Results</h2></div>
                    </header>
                    <div class="qor-overview">
                      <div class="qor-score-hero" :class="`is-${qorScoreTone}`">
                        <span>QoR v3 score</span>
                        <div class="motion-tabular">
                          <strong>{{ qorScoreValue }}</strong>
                          <small v-if="qorScoreValue !== 'NR'">/ 100</small>
                        </div>
                      </div>
                      <button
                        type="button"
                        class="status-detail-link"
                        title="View QoR details"
                        @click="void openQorDetails()"
                      >
                        QoR details
                        <i class="ri-arrow-right-up-line" aria-hidden="true" />
                      </button>
                    </div>
                  </section>

                  <section
                    class="dashboard-section status-card flow-status-card signoff-overview-card"
                  >
                    <header class="dashboard-section-header">
                      <div><h2>Signoff Checklist</h2></div>
                    </header>
                    <div class="status-card-content">
                      <StatusPieChart
                        label="Checklist status distribution"
                        :slices="checklistSlices"
                        :center-primary="checklistCenterPrimary"
                        :center-secondary="checklistCenterSecondary"
                      />
                      <div
                        class="status-summary-content"
                        :class="`is-${checklistStatusTone}`"
                      >
                        <div>
                          <strong class="status-summary-title">{{
                            checklistTitle
                          }}</strong>
                          <p :title="checklistSummaryLabel">
                            {{ checklistSummaryLabel }}
                          </p>
                        </div>
                        <dl class="status-count-list motion-tabular">
                          <div v-if="checklistSummary.total" class="is-pass">
                            <dt>Passing</dt>
                            <dd>
                              {{ checklistSummary.passed }}/{{ checklistSummary.total }}
                            </dd>
                          </div>
                          <div v-if="checklistSummary.total" class="is-blocked">
                            <dt>Blocked</dt>
                            <dd>
                              {{ checklistSummary.blocked }}/{{ checklistSummary.total }}
                            </dd>
                          </div>
                          <div v-if="checklistSummary.total" class="is-warning">
                            <dt>Warning</dt>
                            <dd>
                              {{ checklistSummary.warning }}/{{ checklistSummary.total }}
                            </dd>
                          </div>
                          <div v-if="checklistSummary.unavailable" class="is-unavailable">
                            <dt>Unavailable</dt>
                            <dd>
                              {{ checklistSummary.unavailable }}/{{
                                checklistSummary.total
                              }}
                            </dd>
                          </div>
                        </dl>
                        <button
                          type="button"
                          class="status-detail-link"
                          title="View checklist details"
                          @click="showChecklist = true"
                        >
                          Sign-off details
                          <i class="ri-arrow-right-up-line" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </section>
                </template>
              </WorkspaceFlowDashboard>
            </main>
          </SplitterPanel>
          <SplitterPanel
            :size="inspectorSizes[1]"
            :min-size="MIN_PANEL_SIZE"
            class="home-flow-inspector"
          >
            <FlowRunControl
              v-if="selectedStep"
              :key="selectedStep.id"
              :step="selectedStep.id"
              :status="selectedStep.status"
              v-slot="actions"
            >
              <StepInspectorDock
                :step="selectedStep"
                :workspace-path="currentProject?.path ?? ''"
                :workspace-revision="workspaceRevision"
                v-model:active-tab="inspectorTab"
                :run-disabled="actions.disabled"
                :can-cancel="actions.canCancel"
                :cancelling="actions.cancelling"
                @close="closeInspector"
                @run-step="actions.run()"
                @run-from-step="actions.runFrom()"
                @cancel-run="actions.cancel()"
                @open-layout="requestStepLayout"
                @ask-agent="askAgentAboutStep"
              />
            </FlowRunControl>
          </SplitterPanel>
        </Splitter>
        <FlowInsightsPanel
          dialog-only
          :selected-module="selectedInsight"
          @close="closeInsight"
          :steps="flowInsightSteps"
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
            <pre
              v-if="evidenceText(item.id) !== null"
              class="checklist-evidence-record"
              >{{ evidenceText(item.id) }}</pre
            >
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
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Dialog from 'primevue/dialog'
import Splitter from 'primevue/splitter'
import SplitterPanel from 'primevue/splitterpanel'
import FlowRunControl from '@/components/workbench/FlowRunControl.vue'
import StepInspectorDock from '@/components/workspace-dashboard/StepInspectorDock.vue'
import { isAdvisoryFinding } from '@/components/workspace-dashboard/advisoryAcknowledgements'
import {
  STEP_INSPECTOR_TABS,
  type InspectorTab,
} from '@/components/workspace-dashboard/stepInspectorTabs'
import type { DashboardFlowStep } from '@/components/workspace-dashboard/flowDashboardData'
import WorkspaceFlowDashboard from '@/components/workspace-dashboard/WorkspaceFlowDashboard.vue'
import MacroPlacementOpenDialog from '@/components/workspace-dashboard/MacroPlacementOpenDialog.vue'
import {
  isMacroPlacementLayoutStep,
  isUsableLayoutThumbnail,
} from '@/components/workspace-dashboard/layoutThumbnail'
import WorkspaceWorkbench from '@/components/workbench/WorkspaceWorkbench.vue'
import FlowInsightsPanel from '@/components/flow-insights/FlowInsightsPanel.vue'
import { parseEmirChecklist } from '@/components/flow-insights/emirSummary'
import StatusPieChart from '@/components/home/StatusPieChart.vue'
import {
  checklistPieSlices,
  checklistStatusSummary,
  workspaceResultFreshnessNotice,
} from '@/components/home/dashboardData'
import {
  checklistEvidenceLabel,
  useChecklistEvidence,
} from '@/composables/useChecklistEvidence'
import {
  buildHomeQorDetailModel,
  formatQorScore,
  qorScoreTone as getQorScoreTone,
} from '@/components/home/qorComparisonData'
import HomeQorComparisonDialog from '@/components/home/HomeQorComparisonDialog.vue'
import { isFlowExecutionActiveForWorkspace } from '@/composables/useFlowRunner'
import { type HomeLayoutThumbnail } from '@/composables/useHomeSnapshots'
import { useFlowInsights } from '@/composables/useFlowInsights'
import { usePowerSummary } from '@/composables/usePowerSummary'
import { useAntennaSummary, useLvsSummary } from '@/composables/useStepDetails'
import { useBackendWorkspaceQor } from '@/composables/useBackendWorkspaceQor'
import { useWorkspace } from '@/composables/useWorkspace'
import { beginChipViewerOpening } from '@/composables/chipViewerOpeningStatus'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useAgentShellStore } from '@/stores/agentShellStore'
import { getDesktopApi } from '@/platform/desktop'
import {
  buildChipViewerOpenRequest,
  canOpenChipViewer,
  chipViewerLoadingMessage,
} from '@/components/drawingAreaChipViewer'

const route = useRoute()
const router = useRouter()
const inspectorTab = ref<InspectorTab>('overview')
const MIN_PANEL_SIZE = 25
const INSPECTOR_SIZES_KEY = 'ecos-studio.workspace.inspector-sizes'
const inspectorSizes = readInspectorSizes()

function readInspectorSizes(): [number, number] {
  if (typeof window !== 'undefined') {
    try {
      const saved: unknown = JSON.parse(
        window.localStorage.getItem(INSPECTOR_SIZES_KEY) ?? 'null',
      )
      if (Array.isArray(saved)) {
        const sizes = normalizeInspectorSizes(saved)
        if (sizes) return sizes
      }
    } catch {
      // Storage may be unavailable or contain invalid JSON.
    }
  }
  return [58, 42]
}

function normalizeInspectorSizes(sizes: readonly unknown[]): [number, number] | null {
  const [canvas, inspector] = sizes
  if (
    sizes.length !== 2 ||
    typeof canvas !== 'number' ||
    !Number.isFinite(canvas) ||
    canvas <= 0 ||
    typeof inspector !== 'number' ||
    !Number.isFinite(inspector) ||
    inspector <= 0
  )
    return null
  const canvasPercent = Math.min(
    100 - MIN_PANEL_SIZE,
    Math.max(MIN_PANEL_SIZE, (canvas / (canvas + inspector)) * 100),
  )
  return [canvasPercent, 100 - canvasPercent]
}

function saveInspectorSizes(sizes: number[]): void {
  if (typeof window === 'undefined') return
  const normalized = normalizeInspectorSizes(sizes)
  if (!normalized) return
  try {
    window.localStorage.setItem(INSPECTOR_SIZES_KEY, JSON.stringify(normalized))
  } catch {
    // The splitter remains usable when storage is unavailable.
  }
}
const selectedStepId = computed<string | null>({
  get: () => (typeof route.query.step === 'string' ? route.query.step : null),
  set: (step) => {
    const { step: _step, ...query } = route.query
    void router.replace({
      path: route.path,
      query: step === null ? query : { ...query, step },
      hash: route.hash,
    })
  },
})
const flowDashboard = useTemplateRef('flowDashboard')
const selectedStep = computed(() => flowDashboard.value?.selectedFlowStep ?? null)
function closeInspector(): void {
  const focused = document.activeElement
  if (focused?.closest('.home-flow-inspector')) flowDashboard.value?.focusCanvas()
  selectedStepId.value = null
}

function onWorkspaceKeydown(event: KeyboardEvent): void {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return

  const blockedTarget =
    'input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"]), [role="dialog"], [role="alertdialog"]'
  if (
    (event.target instanceof Element && event.target.closest(blockedTarget)) ||
    document.activeElement?.closest(blockedTarget) ||
    document.querySelector('dialog[open], [aria-modal="true"]')
  )
    return

  const dashboard = flowDashboard.value
  if (!dashboard) return
  switch (event.key.toLowerCase()) {
    case 'arrowleft':
    case 'arrowright':
      dashboard.selectAdjacentStep(event.key === 'ArrowLeft' ? -1 : 1)
      break
    case 'escape':
      if (!selectedStep.value) return
      closeInspector()
      break
    case 'f':
    case '0':
      dashboard.fitDiagram()
      break
    default: {
      if (!selectedStep.value || !/^[1-5]$/.test(event.key)) return
      const tab = STEP_INSPECTOR_TABS[Number(event.key) - 1]
      if (!tab) return
      inspectorTab.value = tab.id
    }
  }
  event.preventDefault()
}

onMounted(() => window.addEventListener('keydown', onWorkspaceKeydown))
onUnmounted(() => window.removeEventListener('keydown', onWorkspaceKeydown))

const selectedInsight = computed(() =>
  typeof route.query.insight === 'string' ? route.query.insight : null,
)

function closeInsight(): void {
  const { insight: _insight, ...query } = route.query
  void router.replace({ path: route.path, query })
}

const { currentProject, showToast } = useWorkspace()
const agentShell = useAgentShellStore()
const backendWorkspaceSession = useBackendWorkspaceSession()
const workspaceOverview = computed(() => backendWorkspaceSession.projection.data)
const workspaceRevision = computed(() => {
  const revision = workspaceOverview.value?.revision
  return revision?.status === 'ready' || revision?.status === 'partial'
    ? revision.data.workspaceRevision
    : undefined
})

function askAgentAboutStep(payload: {
  step: DashboardFlowStep
  failedChecklistItems: string[]
}): void {
  const checklistItemIds = new Set(payload.failedChecklistItems)
  const checklistLines = payload.step.checklist
    .filter((finding) => checklistItemIds.has(finding.id))
    .map(
      (finding) => '- [' + finding.state + '] ' + finding.title + ': ' + finding.summary,
    )
  const prompt = [
    'Can you help me investigate this workspace flow step?',
    '',
    'Step: ' + payload.step.label + ' (' + payload.step.id + ')',
    'State: ' + payload.step.status,
    ...(payload.step.failureMessage ? ['Failure: ' + payload.step.failureMessage] : []),
    ...(checklistLines.length
      ? ['Checklist items needing attention:', ...checklistLines]
      : []),
  ].join('\n')

  agentShell.requestWorkspaceAgentPrompt({
    prompt,
    workspacePath: currentProject.value?.path,
    stepId: payload.step.id,
    autoSend: false,
  })
}
const resultFreshness = computed(() => workspaceOverview.value?.resultFreshness)
const staleResultNotice = computed(() => {
  return workspaceResultFreshnessNotice(
    resultFreshness.value,
    isFlowExecutionActiveForWorkspace(currentProject.value?.path),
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

function evidenceText(findingId: string): string | null {
  const state = evidenceState(findingId)
  return state?.status === 'ready' ? state.text : null
}

function evidenceErrorLabel(findingId: string): string | null {
  const state = evidenceState(findingId)
  return state?.status === 'unavailable' ? checklistEvidenceLabel(state.code) : null
}
const checklistStatusItems = computed(() =>
  resolvedChecklistItems.value.map((finding) => {
    if (finding.blocked) return { state: 'failed' }
    if (isAdvisoryFinding(finding)) return { state: 'warning' }
    const state = finding.state.trim().toLowerCase()
    return { state: state === 'fail' ? 'failed' : state }
  }),
)
const checklistSlices = computed(() => checklistPieSlices(checklistStatusItems.value))
const checklistSummary = computed(() =>
  checklistStatusSummary(checklistStatusItems.value),
)
const qorDetail = computed(() =>
  buildHomeQorDetailModel(qorComparisonState.value.comparison),
)
async function openQorDetails(): Promise<void> {
  showQor.value = true
}

const checklistStatusTone = computed(() => statusTone(checklistSummary.value))
const checklistCenterPrimary = computed(() =>
  checklistSummary.value.passingPercent === null
    ? '--'
    : `${checklistSummary.value.passingPercent}%`,
)
const checklistCenterSecondary = computed(() =>
  checklistSummary.value.total ? 'passing' : 'no data',
)
const qorScoreValue = computed(() => {
  return formatQorScore(qorComparisonState.value.comparison?.score)
})
const qorScoreTone = computed<'green' | 'yellow' | 'orange' | 'red' | 'unrated'>(() => {
  const comparison = qorComparisonState.value.comparison
  return getQorScoreTone(comparison?.scalarStatus)
})
const qorDetailsEmptyLabel = 'No current QoR metrics are available.'
const checklistTitle = computed(() => {
  if (!checklistSummary.value.total) return 'Checklist pending'
  if (checklistSummary.value.blocked) return 'Sign-off blocked'
  if (checklistSummary.value.warning) return 'Sign-off attention'
  if (checklistSummary.value.unavailable) return 'Sign-off unavailable'
  return 'Sign-off ready'
})
const checklistSummaryLabel = computed(() => {
  if (!checklistSummary.value.total) return 'Run a flow step to populate checks'
  if (checklistSummary.value.blocked) return 'Blocking checklist items need review'
  if (checklistSummary.value.warning) return 'Checklist has warning items'
  if (checklistSummary.value.unavailable) return 'Some checklist items are unavailable'
  return 'All checklist items passed'
})

function statusTone(summary: {
  total: number
  blocked: number
  warning: number
  unavailable: number
}): 'pass' | 'warning' | 'blocked' | 'unavailable' {
  if (!summary.total) return 'unavailable'
  if (summary.blocked) return 'blocked'
  if (summary.warning) return 'warning'
  if (summary.unavailable) return 'unavailable'
  return 'pass'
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

function requestStepLayout(step: DashboardFlowStep): void {
  if (isUsableLayoutThumbnail(step.thumbnail)) requestLayoutThumbnail(step.thumbnail)
  else if (isUsableLayoutThumbnail(step.macroPlacementSource)) {
    requestLayoutThumbnail(step.macroPlacementSource)
  }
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
.home-view-root {
  display: flex;
  flex: 1 1 0%;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}

.home-flow-splitter {
  width: 100%;
  height: 100%;
  min-height: 0;
  min-width: 0;
  border: 0;
  background: var(--bg-primary);
}
.home-flow-canvas,
.home-flow-inspector {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.home-flow-splitter > :deep(.p-splitter-gutter) {
  background: var(--border-color);
  cursor: row-resize;
}
.home-flow-splitter > :deep(.p-splitter-gutter:hover),
.home-flow-splitter > :deep(.p-splitter-gutter:focus-within) {
  background: var(--accent-color);
}
.home-flow-splitter > :deep(.p-splitter-gutter > .p-splitter-gutter-handle) {
  width: 42px;
}
.is-inspector-collapsed .home-flow-canvas {
  flex-basis: 100% !important;
}
.is-inspector-collapsed .home-flow-inspector,
.is-inspector-collapsed > :deep(.p-splitter-gutter) {
  display: none;
}
.home-dashboard {
  --dashboard-surface: color-mix(in srgb, var(--bg-primary) 94%, var(--bg-secondary));
  --dashboard-soft-surface: color-mix(
    in srgb,
    var(--bg-secondary) 74%,
    var(--bg-primary)
  );
  --dashboard-border: color-mix(in srgb, var(--border-color) 88%, transparent);
  box-sizing: border-box;
  display: grid;
  gap: 8px;
  grid-template-rows: minmax(0, 1fr);
  height: 100%;
  min-height: 0;
  min-width: 0;
  overflow: auto;
  padding: 8px;
}

.home-dashboard.has-stale {
  grid-template-rows: auto minmax(0, 1fr);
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

.dashboard-section {
  background: var(--dashboard-surface);
  border: 1px solid var(--dashboard-border);
  border-radius: 7px;
  box-shadow: 0 1px 2px color-mix(in srgb, var(--text-primary) 7%, transparent);
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  position: relative;
}

.dashboard-section-header {
  align-items: center;
  background: color-mix(in srgb, var(--accent-color) 3%, var(--dashboard-surface));
  border-bottom: 1px solid var(--dashboard-border);
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
  justify-content: space-between;
  min-height: 33px;
  padding: 6px 9px;
}

.flow-status-card {
  --dashboard-surface: var(--bg-primary);
  --dashboard-soft-surface: var(--bg-secondary);
  --dashboard-border: var(--border-color);
  box-shadow: none;
}

.flow-status-card .dashboard-section-header {
  min-height: 28px;
  padding: 5px 7px;
}

.flow-status-card .dashboard-section-header h2 {
  font-size: 12px;
}

.flow-status-card .status-summary-content {
  gap: 4px;
  padding: 6px 7px;
}

.flow-status-card .status-summary-title {
  font-size: 12px;
}

.flow-status-card .status-summary-content p {
  font-size: 10px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.flow-status-card .status-count-list > div,
.flow-status-card .status-count-list dd {
  font-size: 10px;
  line-height: 1.2;
}

.flow-status-card .status-detail-link {
  font-size: 11px;
  flex-shrink: 0;
}

.dashboard-section-header > div {
  align-items: center;
  color: var(--text-primary);
  display: flex;
  gap: 6px;
  min-width: 0;
}

.dashboard-section-header h2 {
  font-size: 12px;
  font-weight: 720;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status-card-content,
.qor-overview {
  display: grid;
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  padding: 0;
}

.status-card-content {
  grid-template-columns: minmax(64px, 0.45fr) minmax(0, 1fr);
  overflow: visible;
}

.status-card-content > .status-pie {
  align-self: stretch;
  border-right: 1px solid var(--dashboard-border);
  height: 100%;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  padding: 4px;
}

.status-card-content :deep(.status-pie-center strong) {
  font-size: 12px;
}

.status-card-content :deep(.status-pie-center span) {
  font-size: 8px;
}

.qor-score-hero {
  align-items: center;
  border-bottom: 1px solid var(--dashboard-border);
  display: flex;
  flex-direction: column;
  gap: 1px;
  justify-content: center;
  min-height: 0;
  padding: 5px 8px;
  text-align: center;
}

.qor-score-hero > span,
.qor-score-hero em {
  color: var(--text-secondary);
  font-size: 11px;
  font-style: normal;
  font-weight: 700;
  line-height: 1.2;
}

.qor-score-hero > div {
  align-items: baseline;
  display: flex;
  gap: 3px;
}

.qor-score-hero strong {
  color: var(--text-primary);
  font-size: 24px;
  font-variant-numeric: tabular-nums;
  font-weight: 800;
  line-height: 1;
}

.qor-score-hero small {
  color: var(--text-secondary);
  font-size: 11px;
}

.qor-score-hero.is-green strong,
.qor-score-hero.is-green em {
  color: var(--success-color);
}

.qor-score-hero.is-yellow strong,
.qor-score-hero.is-yellow em {
  color: var(--warn-color);
}

.qor-score-hero.is-orange strong,
.qor-score-hero.is-orange em {
  color: color-mix(in srgb, var(--warn-color) 50%, var(--danger-color));
}

.qor-score-hero.is-red strong,
.qor-score-hero.is-red em {
  color: var(--danger-color);
}

.status-summary-content {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 0;
  min-width: 0;
  padding: 9px 11px;
}

.status-summary-title {
  color: var(--text-primary);
  display: block;
  font-size: 14px;
  font-weight: 700;
  line-height: 1.25;
}

.status-summary-content p {
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.4;
  margin: 4px 0 0;
}

.status-count-list {
  display: grid;
  gap: 3px;
  margin: 0;
  min-width: 0;
}

.status-count-list > div {
  color: var(--text-secondary);
  display: flex;
  font-size: 12px;
  justify-content: space-between;
  min-width: 0;
}

.status-count-list dt,
.status-count-list dd {
  margin: 0;
}

.status-count-list dd {
  color: var(--text-primary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  white-space: nowrap;
}

.status-summary-content.is-pass .status-summary-title {
  color: var(--success-color);
}
.status-summary-content.is-warning .status-summary-title {
  color: var(--warn-color);
}
.status-summary-content.is-blocked .status-summary-title {
  color: var(--danger-color);
}
.status-count-list > .is-blocked dt,
.status-count-list > .is-blocked dd {
  color: var(--danger-color);
}
.status-count-list > .is-pass dt,
.status-count-list > .is-pass dd {
  color: var(--success-color);
}
.status-count-list > .is-warning dt,
.status-count-list > .is-warning dd {
  color: var(--warn-color);
}
.status-count-list > .is-unavailable dt,
.status-count-list > .is-unavailable dd {
  color: var(--text-secondary);
}

.status-detail-link {
  align-items: center;
  align-self: flex-end;
  background: transparent;
  border: 0;
  color: var(--accent-color);
  cursor: pointer;
  display: inline-flex;
  font-size: 12px;
  gap: 3px;
  margin-top: auto;
  padding: 0;
}

.status-detail-link:hover {
  color: var(--text-primary);
}

.qor-overview {
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr) auto;
  overflow: visible;
}

.status-card .dashboard-section-header h2 {
  font-size: 13px;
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
.checklist-detail-list div {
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
