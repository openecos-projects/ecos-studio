<script setup lang="ts">
import LayoutInspectButton from '@/components/LayoutInspectButton.vue'
import { useI18n } from '@/i18n'
import { localizedStatus } from '@/i18n/statusLabel'
import { layoutSelectionKey } from '../layoutProbe'
import { provide, computed, onBeforeUnmount, ref, watch } from 'vue'
import type {
  ChecklistFinding,
  EccQorSnapshotExtension,
  WorkspaceFlowInsightsSummary,
} from '@ecos-studio/shared'
import type { BackendWorkspaceQorComparison } from '@/composables/useBackendWorkspaceQor'
import { useFlowInsights } from '@/composables/useFlowInsights'
import { usePowerSummary } from '@/composables/usePowerSummary'
import { useAntennaSummary, useLvsSummary } from '@/composables/useStepDetails'
import { formatQorScore, formatQorValue } from '@/components/home/qorComparisonData'
import StaPanel from '@/components/flow-insights/StaPanel.vue'
import DrcPanel from '@/components/flow-insights/DrcPanel.vue'
import StepDetailsPanel from '@/components/flow-insights/StepDetailsPanel.vue'
import DbTrendsPanel from '@/components/flow-insights/DbTrendsPanel.vue'
import StepResourcesPanel from '@/components/flow-insights/StepResourcesPanel.vue'
import EmirPanel from '@/components/flow-insights/EmirPanel.vue'
import { parseEmirChecklist } from '@/components/flow-insights/emirSummary'
import PowerSummaryPanel from '@/components/flow-insights/PowerSummaryPanel.vue'
import RuleLayerMatrix from './RuleLayerMatrix.vue'
import StageDelayTimeline from './StageDelayTimeline.vue'
import ClockTreeTopologyPanel from './ClockTreeTopologyPanel.vue'
import PowerBreakdownCard from './PowerBreakdownCard.vue'
import QorRadarChart from './QorRadarChart.vue'
import InlineChecklist from './InlineChecklist.vue'
import { analysisTabs, type AnalysisTab } from './workbenchNavigation'
import type { JourneyStep } from './workspaceJourney'
import { useWorkbenchI18n } from './workbenchV2I18n'
import { getOptionalDesktopApi } from '@/platform/desktop'
import { useBackendProjectComparisonSession } from '@/stores/backendProjectComparisonSession'
import { useWorkbenchStepMetrics } from './useWorkbenchStepMetrics'
import { stepToken } from './workspaceJourney'
import { exportCsv } from './workbenchExport'

const { t } = useI18n()
const props = defineProps<{
  active?: boolean
  tab: AnalysisTab
  selection?: import('@ecos-studio/shared').ChipViewerSelectionEvent
  workspacePath?: string
  busy?: boolean
  projectRoot?: string
  projectId?: string
  comparison: BackendWorkspaceQorComparison | null
  insights?: WorkspaceFlowInsightsSummary
  findings: ChecklistFinding[]
  steps: JourneyStep[]
}>()
provide(
  layoutSelectionKey,
  computed(() => props.selection),
)
const emit = defineEmits<{
  tab: [tab: AnalysisTab]
  recipe: []
  drc: [rule: string, layer: string]
  congestion: [step: string, map: string, direction: string]
  'locate-clock': [name: string]
  viewerError: []
}>()
const { w, label } = useWorkbenchI18n()
const staPanel = ref<InstanceType<typeof StaPanel>>()
const {
  sta,
  drc,
  drcRelated,
  staCriticalPaths,
  timingArtifacts,
  timingIssuesArtifact,
  dbTrends,
  instanceComposition,
  stepResources,
  loading,
} = useFlowInsights()
const isHubActive = computed(() => props.active ?? true)
const {
  summary: power,
  loading: powerLoading,
  error: powerError,
} = usePowerSummary(() => isHubActive.value && props.tab === 'power')
const {
  summary: lvs,
  loading: lvsLoading,
  error: lvsError,
} = useLvsSummary(() => isHubActive.value && props.tab === 'lvs')
const {
  summary: antenna,
  loading: antennaLoading,
  error: antennaError,
} = useAntennaSummary(() => isHubActive.value && props.tab === 'antenna')
const worstPath = computed(() => {
  const paths = staCriticalPaths.value
  return (
    [...(paths?.setup.length ? paths.setup : (paths?.hold ?? []))].sort(
      (a, b) => (a.slackNs ?? Infinity) - (b.slackNs ?? Infinity),
    )[0] ?? null
  )
})
const physicalSteps = computed(() =>
  props.steps.filter(({ id }) => ['rcx', 'emir'].includes(stepToken(id))),
)
const rcxMetrics = useWorkbenchStepMetrics(() =>
  props.tab === 'power'
    ? physicalSteps.value.find(({ id }) => stepToken(id) === 'rcx')?.id
    : undefined,
)
const emirSummary = computed(() => parseEmirChecklist(props.findings))
const emirMetrics = useWorkbenchStepMetrics(() =>
  props.tab === 'power'
    ? physicalSteps.value.find(({ id }) => stepToken(id) === 'emir')?.id
    : undefined,
)
const metrics = computed(() => props.comparison?.metrics ?? [])
const congestionRows = computed(() => props.insights?.congestion ?? [])
const project = useBackendProjectComparisonSession()
let ownsProjection = false
watch(
  () =>
    [
      props.tab,
      props.projectRoot,
      props.projectId,
      props.comparison?.baselineWorkspaceId,
    ] as const,
  ([tab, root, id, baseline]) => {
    if (
      tab !== 'qor' ||
      !root ||
      !baseline ||
      !getOptionalDesktopApi()?.backendProjectComparison
    )
      return
    if (project.projection.data?.identity.projectId === id) return
    ownsProjection = true
    void project.selectProject(root)
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  if (ownsProjection) project.dispose()
})
function dimensions(extension?: EccQorSnapshotExtension | null) {
  return Object.fromEntries(
    Object.entries(extension?.qphys ?? {}).map(([name, axis]) => [name, axis.value]),
  )
}
const radarCurrent = computed(() => dimensions(props.comparison?.qorSnapshotExtension))
const radarBaseline = computed(() => {
  const data = project.projection.data
  if (!data || data.identity.projectId !== props.projectId) return null
  const trend = data.trend
  if (trend.status !== 'ready' && trend.status !== 'partial') return null
  const baseline = trend.data.workspaces.find(
    ({ workspaceId }) => workspaceId === props.comparison?.baselineWorkspaceId,
  )
  const axes = dimensions(baseline?.qorSnapshotExtension)
  return Object.keys(radarCurrent.value).filter(
    (key) => axes[key] != null && radarCurrent.value[key] != null,
  ).length >= 3
    ? axes
    : null
})
const gate = computed(() => props.comparison?.qorSnapshotExtension?.feasibility)
function trendsCsv() {
  const db = dbTrends.value
  if (db?.rows.length)
    exportCsv('database-trends.csv', [
      ['Metric', 'Unit', ...db.steps.map(({ name }) => name)],
      ...db.rows.map((row) => [row.label, row.unit, ...row.values]),
    ])
  if (stepResources.value?.steps.length)
    exportCsv('step-resources.csv', [
      ['Step', 'Tool', 'Runtime (s)', 'Peak memory (MB)'],
      ...stepResources.value.steps.map((step) => [
        step.name,
        step.tool,
        step.runtimeSeconds,
        step.peakMemoryMb,
      ]),
    ])
}
</script>
<template>
  <section class="wb-stack" :aria-label="w('analysis')">
    <nav class="wb-row tab-strip" :aria-label="w('analysis')">
      <button
        v-for="id in analysisTabs"
        :key="id"
        class="wb-button"
        :aria-current="id === tab ? 'page' : undefined"
        @click="emit('tab', id)"
      >
        {{ w(id) }}
      </button>
    </nav>
    <p v-if="loading" role="status" class="wb-muted">
      {{ label('Refreshing analysis…', '正在刷新分析…') }}
    </p>
    <section v-if="tab === 'qor'" class="tech-card wb-card wb-stack">
      <div v-if="comparison" class="wb-row">
        <strong class="wb-pill"
          >{{ comparison.workspaceName }} · QoR
          {{ comparison.score == null ? '—' : formatQorValue(comparison.score) }}</strong
        >
        <span
          v-if="
            comparison.score == null &&
            comparison.qorSnapshotExtension?.interimScore != null
          "
          class="wb-pill"
        >
          {{ label('Interim', '阶段进度') }} ·
          {{ formatQorScore(comparison.qorSnapshotExtension.interimScore) }}
          {{ label('(unverified)', '(未签核)') }}
        </span>
        <span class="wb-pill"
          >{{ w('baseline') }} · {{ comparison.baselineWorkspaceName ?? '—' }} ·
          {{ formatQorValue(comparison.baselineScore) }}</span
        >
        <span v-if="gate" class="wb-pill"
          >{{ w('signoff') }} · {{ localizedStatus(gate.status) }}</span
        >
      </div>
      <QorRadarChart
        v-if="Object.values(radarCurrent).filter((value) => value != null).length >= 3"
        :current="radarCurrent"
        :baseline="radarBaseline"
      />
      <p v-if="!metrics.length" class="wb-muted">{{ w('empty') }}</p>
      <div v-else class="wb-table-wrap">
        <table class="wb-table tabular-nums">
          <thead>
            <tr>
              <th>{{ w('stepCol') }}</th>
              <th>{{ w('metric') }}</th>
              <th>{{ w('current') }}</th>
              <th>{{ w('baseline') }}</th>
              <th>Δ</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="metric in metrics" :key="`${metric.step}:${metric.metricName}`">
              <td>{{ metric.step }}</td>
              <th scope="row">{{ metric.displayName }}</th>
              <td>{{ formatQorValue(metric.currentValue, metric.unit) }}</td>
              <td>{{ formatQorValue(metric.baselineValue, metric.unit) }}</td>
              <td
                :class="{
                  'wb-good': metric.state === 'improvement',
                  'wb-bad': metric.state === 'regression',
                }"
              >
                {{ formatQorValue(metric.absoluteDelta, metric.unit) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="congestionRows.length" class="wb-table-wrap">
        <table class="wb-table tabular-nums">
          <caption>
            {{
              w('congestion')
            }}
          </caption>
          <thead>
            <tr>
              <th>{{ w('stepCol') }}</th>
              <th>{{ w('metric') }}</th>
              <th>{{ label('Maximum', '最大值') }}</th>
              <th>{{ w('total') }}</th>
              <th>{{ w('locate') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in congestionRows"
              :key="`${row.stepId}:${row.mapKind}:${row.direction}`"
            >
              <td>{{ row.stepId }}</td>
              <td>{{ row.mapKind }} {{ row.direction }}</td>
              <td>{{ row.max ?? '—' }}</td>
              <td>{{ row.total ?? '—' }}</td>
              <td>
                <button
                  class="wb-button"
                  @click="emit('congestion', row.stepId, row.mapKind, row.direction)"
                >
                  {{ w('locate') }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    <template v-else-if="tab === 'timing'">
      <div class="wb-row">
        <button class="wb-button wb-primary" @click="emit('recipe')">
          {{ w('timingRecipe') }}
        </button>
      </div>
      <StageDelayTimeline
        :workspace-path="workspacePath"
        :path="worstPath"
        :can-locate="Boolean(workspacePath)"
        @locate="staPanel?.focusTimingPath($event)"
      />
      <ClockTreeTopologyPanel
        :workspace-path="workspacePath"
        :step-state="steps.find(({ id }) => stepToken(id) === 'cts')?.state"
        :busy="busy"
        @locate-clock="emit('locate-clock', $event)"
      />
      <StaPanel
        ref="staPanel"
        inline
        :model="sta"
        :workspace-path="workspacePath"
        :critical-paths="staCriticalPaths"
        :timing-artifacts="timingArtifacts"
        :timing-issues-artifact="timingIssuesArtifact"
        @chip-viewer-error="emit('viewerError')"
      />
    </template>
    <template v-else-if="tab === 'drc'">
      <RuleLayerMatrix
        :selected-layer="selection?.layerName"
        :model="drc"
        :can-locate="Boolean(workspacePath)"
        @locate="(rule, layer) => emit('drc', rule, layer)"
      />
      <DrcPanel
        :selected-layer="selection?.layerName"
        inline
        :model="drc"
        :related="drcRelated"
        :workspace-path="workspacePath"
        @chip-viewer-error="emit('viewerError')"
      />
    </template>
    <template v-else-if="tab === 'lvs'">
      <StepDetailsPanel
        title="LVS"
        kind="lvs"
        :workspace-path="workspacePath"
        :selection="selection"
        :source="t('lvsVerificationStep')"
        :summary="lvs"
        :loading="lvsLoading"
        :error="lvsError"
      />
    </template>
    <template v-else-if="tab === 'antenna'">
      <StepDetailsPanel
        kind="antenna"
        :workspace-path="workspacePath"
        :selection="selection"
        :title="label('Antenna', '天线效应')"
        :source="t('antennaVerificationStep')"
        :summary="antenna"
        :loading="antennaLoading"
        :error="antennaError"
      />
    </template>
    <template v-else-if="tab === 'power'">
      <LayoutInspectButton
        v-if="power && !powerLoading && !powerError"
        :workspace-path="workspacePath"
        step="powerAnalysis"
        overlay="power"
        >{{
          label('Inspect Power Map in Chip Viewer', '在 Chip Viewer 中查看功耗热图')
        }}</LayoutInspectButton
      >
      <PowerBreakdownCard v-if="power && !powerLoading && !powerError" :summary="power" />
      <PowerSummaryPanel
        :workspace-path="workspacePath"
        v-else
        :summary="power"
        :loading="powerLoading"
        :error="powerError"
      />
      <EmirPanel :workspace-path="workspacePath" :summary="emirSummary" />
      <section
        v-for="step in physicalSteps"
        :key="step.id"
        class="tech-card wb-card wb-stack"
      >
        <div class="wb-row">
          <h3>{{ step.label ?? step.id }}</h3>
          <span class="wb-pill">{{ localizedStatus(step.state) }}</span>
        </div>
        <dl class="wb-row tabular-nums">
          <div
            v-for="metric in stepToken(step.id) === 'rcx' ? rcxMetrics : emirMetrics"
            :key="`${metric.id}:${metric.corner}`"
            class="wb-pill"
          >
            <dt>{{ metric.display_name }}</dt>
            <dd>{{ Number(metric.value.toPrecision(5)) }} {{ metric.unit }}</dd>
          </div>
        </dl>
      </section>
    </template>
    <InlineChecklist
      :workspace-path="workspacePath"
      v-else-if="tab === 'checklist'"
      :findings="findings"
      :steps="steps"
    />
    <template v-else>
      <div>
        <button
          class="wb-button"
          :disabled="!dbTrends?.rows.length && !stepResources?.steps.length"
          @click="trendsCsv"
        >
          {{ w('exportCsv') }}
        </button>
      </div>
      <DbTrendsPanel :model="dbTrends" :composition="instanceComposition" />
      <StepResourcesPanel :model="stepResources" />
    </template>
  </section>
</template>
