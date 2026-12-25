<template>
  <section
    class="flow-diagram"
    :class="{ 'workspace-flow-dashboard': !inlineDetails }"
    :aria-label="ui('Flow diagram')"
  >
    <FlowDiagramToolbar
      v-if="!minimalToolbar"
      :zoom="zoom"
      :minimum-zoom="minimumZoom"
      :live-log-open="liveLogOpen"
      @zoom="void setZoom($event)"
      @fit="fitDiagram"
      @toggle-log="emit('toggle-log')"
    />
    <slot name="overview" />
    <div class="flow-viewport">
      <p v-if="!steps.length && flowError" class="flow-empty" role="alert">
        {{ flowError }}
      </p>
      <p v-else-if="!steps.length" class="flow-empty" role="status">
        {{ isLoading ? ui('Loading flow…') : ui('No flow steps are available.') }}
      </p>
      <div
        v-else
        ref="flowScroll"
        class="flow-scroll"
        :class="{ 'is-panning': isPanning }"
        tabindex="0"
        :aria-label="ui('Scrollable flow diagram')"
        @wheel="onFlowWheel"
        @keydown.self="onFlowKeydown"
        @pointerdown="startPan"
        @pointermove="movePan"
        @pointerup="endPan"
        @pointercancel="cancelPan"
        @lostpointercapture="lostPanCapture"
        @click.capture="preventDragClick"
        @dragstart.prevent
      >
        <div
          class="flow-size"
          :style="{
            width: `${surfaceSize.width}px`,
            height: `${surfaceSize.height}px`,
          }"
        >
          <div
            class="flow-canvas"
            :style="{
              width: `${graphWidth}px`,
              height: `${graphHeight}px`,
              left: `${canvasOffset.x}px`,
              top: `${canvasOffset.y}px`,
              transform: `scale(${zoom})`,
              '--flow-step-width': `${layout.card.width}px`,
              '--flow-step-height': `${layout.card.height}px`,
            }"
          >
            <div
              v-for="lane in stageLanes"
              :key="lane.id"
              class="flow-lane"
              :class="{ 'is-active-lane': lane.running }"
              :data-lane="lane.id"
              :style="{
                left: `${lane.left}px`,
                width: `${lane.width}px`,
                top: `${lane.top}px`,
                height: `${lane.height}px`,
              }"
            >
              <div
                class="flow-lane-heading"
                :style="{
                  left: `${lane.heading.x - lane.left}px`,
                  top: `${lane.heading.y - lane.top}px`,
                  width: `${lane.heading.width}px`,
                  height: `${lane.heading.height}px`,
                }"
              >
                <span class="flow-lane-title" :title="t(lane.titleKey)">{{
                  t(lane.titleKey)
                }}</span>
                <span class="flow-lane-count"
                  >· {{ lane.completed }}/{{ lane.total }}</span
                >
              </div>
            </div>
            <svg
              class="flow-edges"
              :width="graphWidth"
              :height="graphHeight"
              :aria-label="ui('Flow dependencies')"
            >
              <defs>
                <marker
                  v-for="markerId in [arrowId, accentArrowId]"
                  :id="markerId"
                  :key="markerId"
                  :class="{ 'is-accent': markerId === accentArrowId }"
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="5.5"
                  markerHeight="5.5"
                  orient="auto"
                >
                  <path d="M 0 0 L 10 5 L 0 10 z" />
                </marker>
              </defs>
              <path
                v-for="edge in orderedEdges"
                :key="`${edge.from}:${edge.to}`"
                :d="edge.path"
                :class="{
                  'is-related': edge.related,
                  'is-flowing': runningSteps.has(edge.to),
                  'is-active': runningSteps.has(edge.from) || runningSteps.has(edge.to),
                }"
                :marker-end="`url(#${edge.related || runningSteps.has(edge.from) || runningSteps.has(edge.to) ? accentArrowId : arrowId})`"
              >
                <title>{{ edge.from }} → {{ edge.to }}</title>
              </path>
            </svg>
            <FlowStepCard
              v-for="node in positionedSteps"
              :key="node.step.id"
              :step="node.step"
              :diagnostic="badges.get(node.step.id)"
              v-bind="liveTelemetry.get(node.step.id)"
              :inline-details="inlineDetails"
              :selected="node.step.id === selectedStepId"
              :runtime-ratio="
                runtime.max > 0 ? (runtime.byId.get(node.step.id) ?? 0) / runtime.max : 0
              "
              @mouseenter="inlineDetails && (hoveredStepId = node.step.id)"
              @mouseleave="hoveredStepId = null"
              @details="emit('details', $event)"
              :configurable="canConfigure(node.step.path)"
              class="positioned-step"
              :style="{ left: `${node.x}px`, top: `${node.y}px` }"
              @run="openDetails('run', $event)"
              @checklist="openDetails('checklist', $event)"
              @reports="openDetails('reports', $event)"
              @log="openDetails('log', $event)"
              :has-next-step="nextForkSteps.has(node.step.id)"
              @layout="openLayout"
              @configure="configure($event)"
              @fork="emit('fork', $event, nextForkSteps.get($event.id) ?? '')"
            />
            <FlowSignoffCard
              v-if="signoffPosition"
              class="positioned-step"
              :style="{ left: `${signoffPosition.x}px`, top: `${signoffPosition.y}px` }"
              :inline-review="inlineDetails"
              @review="emit('signoff')"
              :eligible="checksPassed && steps[steps.length - 1]?.status === 'succeeded'"
            />
          </div>
        </div>
      </div>
      <div v-if="steps.length && flowError" class="flow-stale-banner" role="alert">
        <i class="ri-error-warning-line" aria-hidden="true" />
        <span class="flow-stale-message">{{ flowError }}</span>
        <button class="flow-stale-refresh" type="button" @click="refreshFlow">
          {{ t('refresh') }}
        </button>
      </div>
      <div v-if="inlineDetails && steps.length" class="flow-status-pill">
        <span class="flow-status-progress" role="status">
          <i
            v-if="runningSteps.size"
            class="flow-status-live ri-circle-fill"
            :title="t('flowStepRunning')"
            aria-hidden="true"
          />
          <i
            v-else-if="completedSteps.size === steps.length"
            class="flow-status-done ri-checkbox-circle-fill"
            :title="t('flowStepSucceeded')"
            aria-hidden="true"
          />
          {{ completedSteps.size }}/{{ steps.length }}
        </span>
        <span class="flow-status-runtime" :title="t('flowSummaryRuntime')">
          <i class="ri-time-line" aria-hidden="true" /> {{ runtime.total }}
        </span>
        <button
          v-if="issues.length"
          class="flow-status-issue"
          :class="{ 'has-failure': failedCount > 0 }"
          type="button"
          @click="selectNextIssue"
        >
          <i
            :class="failedCount ? 'ri-close-circle-fill' : 'ri-alert-fill'"
            aria-hidden="true"
          />
          {{ issueLabel }}
        </button>
      </div>
      <FlowDiagramToolbar
        v-if="minimalToolbar"
        :zoom="zoom"
        :minimum-zoom="minimumZoom"
        minimal-toolbar
        @zoom="void setZoom($event)"
        @fit="fitDiagram"
      />
    </div>
    <StepChecklistDialog
      v-if="selectedStep && detailKind === 'checklist'"
      :key="selectedStep.id"
      :step="selectedStep"
      @close="closeDetails"
    />
    <StepReportsDialog
      v-if="selectedStep && detailKind === 'reports'"
      :key="selectedStep.id"
      :step="selectedStep"
      @close="closeDetails"
    />
    <StepLogDialog
      :log="log"
      v-if="selectedStep && detailKind === 'log'"
      :key="selectedStep.id"
      :step="selectedStep"
      @close="closeDetails"
    />
    <Dialog
      v-if="!inlineDetails"
      :visible="Boolean(selectedStep && detailKind === 'run')"
      modal
      :header="ui('Run {0}', selectedStep?.label ?? 'step')"
      :style="{ width: 'min(440px, calc(100vw - 32px))' }"
      :draggable="false"
      @update:visible="closeDetails"
    >
      <p
        v-if="selectedStep && isFinalizationStep(selectedStep) && !checksPassed"
        role="status"
      >
        {{
          ui(
            'Harden and Signoff require mandatory verification steps and their checklists to pass.',
          )
        }}
      </p>
      <div v-else-if="selectedStep && detailKind === 'run'" class="step-run-action">
        <span
          >{{ ui('Run') }} {{ selectedStep.label }}
          {{ ui('using the current workspace configuration.') }}</span
        >
        <FlowRunControl
          :key="selectedStep.id"
          :step="selectedStep.path"
          :status="selectedStep.status"
        />
      </div>
    </Dialog>
  </section>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed, nextTick, ref, useId, watch } from 'vue'
import type { EccRuntimeOperation } from '@ecos-studio/shared'
import { useRunningStepTelemetry } from './useRunningStepTelemetry'
import Dialog from 'primevue/dialog'
import { useI18n } from '@/i18n'
import {
  configurableFlowStep,
  openStepConfigDialog,
} from '@/composables/stepConfigDialogState'
import { flowEdgePath } from './flowEdgeGeometry'
import { nextForkTargets } from '@/composables/useStepForkAction'
import { sameFlowStepName } from '@/api/type'
import FlowRunControl from '@/components/workbench/FlowRunControl.vue'
import FlowDiagramToolbar from './FlowDiagramToolbar.vue'
import type { FlowLogViewProps } from '@/composables/useBackendFlowLogs'
import { useConfigurableFlowSteps } from '@/composables/useConfigurableFlowSteps'
import { useBackendFlowStages } from '@/composables/useBackendFlowStages'
import {
  useHomeSnapshots,
  type HomeLayoutThumbnail,
} from '@/composables/useHomeSnapshots'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import {
  buildFlowTopology,
  withSignoffMilestone,
  SIGNOFF_MILESTONE_ID,
  type FlowEdge,
} from './flowTopology'
import { dashboardFlowSteps, type DashboardFlowStep } from './flowDashboardData'
import { isUsableLayoutThumbnail } from './layoutThumbnail'
import FlowStepCard from './FlowStepCard.vue'
import StepChecklistDialog from './StepChecklistDialog.vue'
import StepReportsDialog from './StepReportsDialog.vue'
import StepLogDialog from './StepLogDialog.vue'
import FlowSignoffCard from './FlowSignoffCard.vue'
import { useFlowDiagramPan } from './useFlowDiagramPan'
import { FLOW_ZOOM, useCenteredFlowViewport } from './useCenteredFlowViewport'
import { flowDiagnosticBadges } from '../workbench-v2/flowDiagnostics'
import { flowGraphLayout } from './flowGraphLayout'

const props = withDefaults(
  defineProps<{
    preflightSteps?: string[]
    awaitingMacros?: boolean
    operation?: EccRuntimeOperation
    liveLogOpen?: boolean
    log: FlowLogViewProps
    inlineDetails?: boolean
    selectedStepId?: string
    minimalToolbar?: boolean
    snapshots?: HomeLayoutThumbnail[]
  }>(),
  { minimalToolbar: false },
)
const emit = defineEmits<{
  layout: [thumbnail: HomeLayoutThumbnail]
  fork: [step: DashboardFlowStep, nextStep: string]
  'toggle-log': []
  details: [step: DashboardFlowStep]
  configure: [step: DashboardFlowStep]
  signoff: []
}>()
const { t } = useI18n()
const { projectedSteps, dynamicFlowStages, isLoading, error, refreshFlowStages } =
  useBackendFlowStages()
const flowError = computed(() => error?.value ?? null)
const { configurableSteps } = useConfigurableFlowSteps(dynamicFlowStages)
function canConfigure(path: string): boolean {
  const step = configurableFlowStep(path)
  return configurableSteps.value.some((entry) => entry.step === step)
}
const snapshots = props.snapshots === undefined ? useHomeSnapshots() : undefined
const layoutThumbnails = computed(
  () => props.snapshots ?? snapshots?.layoutThumbnails.value ?? [],
)
const session = useBackendWorkspaceSession()
const arrowId = `flow-arrow-${useId()}`
const accentArrowId = `${arrowId}-accent`
const zoom = ref(0.75)
const flowScroll = ref<HTMLElement | null>(null)
const {
  isPanning,
  startPan,
  movePan,
  endPan,
  cancelPan,
  lostPanCapture,
  preventDragClick,
} = useFlowDiagramPan(flowScroll)
const selectedId = ref<string | null>(null)
const hoveredStepId = ref<string | null>(null)
const focusedNodeId = computed(() => hoveredStepId.value ?? props.selectedStepId ?? null)
const lastIssueId = ref<string | null>(null)
const detailKind = ref<'run' | 'checklist' | 'reports' | 'log' | null>(null)
const findings = computed(() => {
  const section = session.projection.data?.checklist
  return section?.status === 'ready' || section?.status === 'partial'
    ? section.data.findings
    : []
})
const activeOperation = computed(() =>
  props.operation?.state === 'running' ? props.operation : undefined,
)
const steps = computed(() => {
  const ongoing = activeOperation.value?.ongoingSteps ?? []
  const projected = projectedSteps.value.map((step) =>
    ongoing.some((id) => sameFlowStepName(step.stepId, id))
      ? { ...step, state: 'running' as const }
      : step,
  )
  return dashboardFlowSteps(projected, findings.value, layoutThumbnails.value)
})
const completedSteps = computed(
  () =>
    new Set(
      steps.value
        .filter((step) => step.status === 'succeeded' || step.status === 'warning')
        .map((step) => step.id),
    ),
)
const issues = computed(() =>
  steps.value.filter((step) => {
    if (step.status === 'cancelled') return false
    const diagnostic = badges.value.get(step.id)
    if (diagnostic) return diagnostic.state !== 'blocked'
    return (
      step.status === 'failed' ||
      step.status === 'warning' ||
      step.checkState === 'warning' ||
      step.checkState === 'blocked' ||
      Boolean(step.notices?.length)
    )
  }),
)
const failedCount = computed(
  () =>
    issues.value.filter((step) => badges.value.get(step.id)?.state === 'failed').length,
)
const issueLabel = computed(() => {
  const count = issues.value.length - failedCount.value
  return [
    failedCount.value ? t('flowSummaryFailed', { count: failedCount.value }) : '',
    count ? t(count === 1 ? 'flowSummaryWarning' : 'flowSummaryWarnings', { count }) : '',
  ]
    .filter(Boolean)
    .join(' · ')
})
const runtime = computed(() => {
  const byId = new Map<string, number>()
  let max = 0
  let total = 0
  for (const { stepId, runtimeSeconds } of projectedSteps.value) {
    if (
      runtimeSeconds === undefined ||
      !Number.isFinite(runtimeSeconds) ||
      runtimeSeconds < 0
    )
      continue
    byId.set(stepId, runtimeSeconds)
    max = Math.max(max, runtimeSeconds)
    total += runtimeSeconds
  }
  const seconds = Math.round(total)
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const duration = `${hours ? `${hours}h ` : ''}${hours || minutes ? `${minutes}m ` : ''}${seconds % 60}s`
  return { byId, max, total: byId.size ? duration : '--' }
})
const runningSteps = computed(
  () =>
    new Set(
      steps.value.filter((step) => step.status === 'running').map((step) => step.id),
    ),
)
const liveTelemetry = useRunningStepTelemetry(
  runningSteps,
  session,
  () => activeOperation.value,
  (id) => runtime.value.byId.get(id),
)
const topology = computed(() =>
  withSignoffMilestone(buildFlowTopology(steps.value), steps.value),
)
const badges = computed(() =>
  flowDiagnosticBadges(
    projectedSteps.value,
    topology.value.edges,
    !!props.awaitingMacros,
    props.preflightSteps,
  ),
)
const nextForkSteps = computed(() => nextForkTargets(steps.value))
const layout = computed(() => flowGraphLayout(topology.value, props.inlineDetails))
const stageLanes = computed(() =>
  layout.value.lanes.map((lane) => {
    const nodes = topology.value.nodes.filter(
      (node) =>
        node.row >= lane.rowStart &&
        node.row < lane.rowStart + lane.rowSpan &&
        node.id !== SIGNOFF_MILESTONE_ID,
    )
    return {
      ...lane,
      running: nodes.some((node) => runningSteps.value.has(node.id)),
      completed: nodes.filter((node) => completedSteps.value.has(node.id)).length,
      total: nodes.length,
    }
  }),
)
const positions = computed(() => layout.value.positions)
const signoffPosition = computed(() => positions.value.get(SIGNOFF_MILESTONE_ID))
const positionedSteps = computed(() =>
  steps.value.flatMap((step) => {
    const position = positions.value.get(step.id)
    return position ? [{ step, ...position }] : []
  }),
)
const graphWidth = computed(() => layout.value.width)
const graphHeight = computed(() => layout.value.height)
const drawnEdges = computed(() =>
  topology.value.edges.flatMap((edge) => {
    const path = edgePath(edge)
    return path ? [{ ...edge, path }] : []
  }),
)
const orderedEdges = computed(() =>
  drawnEdges.value
    .map((edge) => ({
      ...edge,
      related: edge.from === focusedNodeId.value || edge.to === focusedNodeId.value,
    }))
    .sort((a, b) => Number(a.related) - Number(b.related)),
)
const flowContentReady = computed(
  () => Boolean(session.workspaceContextId) && !isLoading.value && steps.value.length > 0,
)
const { surfaceSize, canvasOffset, minimumZoom, fitToViewport, markUserZoomed } =
  useCenteredFlowViewport(
    flowScroll,
    graphWidth,
    graphHeight,
    zoom,
    computed(() => session.workspaceContextId),
    flowContentReady,
    props.inlineDetails ? 12 : undefined,
  )
const selectedStep = computed(
  () => steps.value.find((step) => step.id === selectedId.value) ?? null,
)
const checksPassed = computed(() =>
  ['lvs', 'drc', 'postRouteLec', 'RCX', 'sta', 'powerAnalysis'].every((id) =>
    steps.value.some(
      (step) =>
        sameFlowStepName(step.id, id) &&
        step.status === 'succeeded' &&
        step.checkState === 'passed',
    ),
  ),
)

function isFinalizationStep(step: DashboardFlowStep): boolean {
  return sameFlowStepName(step.id, 'Harden') || sameFlowStepName(step.id, 'Signoff')
}
function edgePath(edge: FlowEdge): string {
  const from = positions.value.get(edge.from)
  const to = positions.value.get(edge.to)
  if (!from || !to) return ''
  const heading = layout.value.lanes.find(
    (lane) => lane.rowTop > from.y && lane.rowTop <= to.y,
  )?.heading
  return flowEdgePath(
    from,
    to,
    edge.route,
    layout.value.collectorY,
    heading,
    layout.value.card,
  )
}
function refreshFlow(): void {
  if (typeof refreshFlowStages === 'function') void refreshFlowStages()
  else void session.refresh?.()
}
function selectNextIssue(): void {
  const current = issues.value.findIndex(
    (step) => step.id === (props.selectedStepId ?? lastIssueId.value),
  )
  const next = issues.value[(current + 1) % issues.value.length]
  if (!next) return
  lastIssueId.value = next.id
  emit('details', next)
}
function openDetails(kind: typeof detailKind.value, step: DashboardFlowStep): void {
  if (props.inlineDetails) {
    emit('details', step)
    return
  }
  selectedId.value = step.id
  detailKind.value = kind
}
function configure(step: DashboardFlowStep): void {
  if (props.inlineDetails) emit('configure', step)
  else openStepConfigDialog(configurableFlowStep(step.path))
}
function closeDetails(): void {
  selectedId.value = null
  detailKind.value = null
}
function fitDiagram(): void {
  cancelPan()
  void fitToViewport()
}
function openLayout(step: DashboardFlowStep): void {
  if (isUsableLayoutThumbnail(step.thumbnail)) {
    emit('layout', step.thumbnail)
    return
  }
  if (isUsableLayoutThumbnail(step.macroPlacementSource)) {
    emit('layout', step.macroPlacementSource)
  }
}
async function setZoom(value: number, pointer?: { x: number; y: number }): Promise<void> {
  const zoomSteps = 1 / FLOW_ZOOM.step
  const nextZoom = Math.max(
    minimumZoom.value,
    Math.min(FLOW_ZOOM.max, Math.round(value * zoomSteps) / zoomSteps),
  )
  if (!Number.isFinite(nextZoom)) return
  markUserZoomed()
  if (nextZoom === zoom.value) return
  cancelPan()
  const viewport = flowScroll.value
  const anchor = pointer ?? {
    x: (viewport?.clientWidth ?? 0) / 2,
    y: (viewport?.clientHeight ?? 0) / 2,
  }
  const originX =
    ((viewport?.scrollLeft ?? 0) + anchor.x - canvasOffset.value.x) / zoom.value
  const originY =
    ((viewport?.scrollTop ?? 0) + anchor.y - canvasOffset.value.y) / zoom.value
  zoom.value = nextZoom
  await nextTick()
  if (viewport && viewport === flowScroll.value) {
    viewport.scrollLeft = Math.max(
      0,
      originX * nextZoom + canvasOffset.value.x - anchor.x,
    )
    viewport.scrollTop = Math.max(0, originY * nextZoom + canvasOffset.value.y - anchor.y)
  }
}
function onFlowKeydown(event: KeyboardEvent): void {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
  if (event.key === '0') fitDiagram()
  else if (event.key === '+' || event.key === '=')
    void setZoom(zoom.value + FLOW_ZOOM.step)
  else if (event.key === '-') void setZoom(zoom.value - FLOW_ZOOM.step)
  else return
  event.preventDefault()
}
function onFlowWheel(event: WheelEvent): void {
  if (!event.ctrlKey) return
  event.preventDefault()
  const viewport = flowScroll.value
  if (!viewport || !event.deltaY) return
  const bounds = viewport.getBoundingClientRect()
  void setZoom(zoom.value + (event.deltaY < 0 ? FLOW_ZOOM.step : -FLOW_ZOOM.step), {
    x: event.clientX - bounds.left,
    y: event.clientY - bounds.top,
  })
}
watch(
  () => session.workspaceContextId,
  () => {
    closeDetails()
    cancelPan()
    hoveredStepId.value = null
    lastIssueId.value = null
  },
)
watch(selectedStep, (step) => {
  if (!step) closeDetails()
})
</script>

<style scoped>
.flow-diagram {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  background: var(--bg-primary);
}

.flow-viewport {
  position: relative;
  flex: 1;
  min-height: 240px;
  min-width: 0;
  overflow: hidden;
  background-image: radial-gradient(
    color-mix(in srgb, var(--text-secondary) 16%, transparent) 1px,
    transparent 1px
  );
  background-size: 20px 20px;
}
.flow-scroll {
  position: absolute;
  inset: 0;
  overflow: auto;
  scrollbar-gutter: stable both-edges;
  cursor: grab;
}
.flow-lane {
  position: absolute;
  box-sizing: border-box;
  border-radius: 10px;
  background: color-mix(in srgb, var(--bg-secondary) 55%, var(--bg-primary));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--border-subtle) 85%, transparent);
  --lane-accent: var(--accent-color);
}
.flow-lane::before {
  position: absolute;
  inset: 6px auto 6px 0;
  width: 3px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--lane-accent) 55%, var(--bg-secondary));
  content: '';
}
.flow-lane[data-lane='floorplan'] {
  --lane-accent: var(--text-secondary);
}
.flow-lane[data-lane='routing'] {
  --lane-accent: var(--warning-color);
}
.flow-lane[data-lane='verification'] {
  --lane-accent: var(--success-color);
}
.flow-lane-heading {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--text-secondary);
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  white-space: nowrap;
}
.flow-lane-title {
  overflow: hidden;
  text-overflow: ellipsis;
}
.flow-lane-count {
  opacity: 0.75;
  font-variant-numeric: tabular-nums;
}
.flow-scroll.is-panning,
.flow-scroll.is-panning :deep(*) {
  cursor: grabbing;
  user-select: none;
}
.flow-canvas {
  position: absolute;
  transform-origin: top left;
}

.flow-size {
  position: relative;
  overflow: hidden;
}
.positioned-step {
  position: absolute;
  cursor: default;
}
.positioned-step.flow-step-card--compact {
  cursor: pointer;
}
.flow-edges {
  position: absolute;
  inset: 0;
  pointer-events: none;
  color: color-mix(in srgb, var(--text-secondary) 55%, transparent);
}
.flow-edges > path {
  fill: none;
  stroke: currentColor;
  stroke-width: 1.4px;
}
.flow-edges > path.is-active {
  color: var(--accent-color);
  stroke-dasharray: 6 5;
}
.flow-edges > path.is-related {
  stroke: var(--accent-color);
  stroke-width: 2px;
  stroke-dasharray: none;
  opacity: 1;
}

.flow-lane.is-active-lane::before {
  width: 4px;
  background: var(--accent-color);
}
.is-active-lane .flow-lane-heading {
  color: var(--accent-ink);
}
.flow-edges > path.is-flowing {
  stroke-width: 2px;
  stroke-dasharray: 6 5;
  animation: flow-edge-stream 0.9s linear infinite;
}
@keyframes flow-edge-stream {
  from {
    stroke-dashoffset: 22;
  }
  to {
    stroke-dashoffset: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .flow-edges > path.is-flowing {
    animation: none;
    stroke-dasharray: none;
  }
}
.flow-edges marker path {
  fill: currentColor;
}
.flow-edges marker.is-accent {
  color: var(--accent-color);
}
.flow-status-pill {
  position: absolute;
  bottom: 12px;
  left: 14px;
  z-index: 6;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 35px;
  box-sizing: border-box;
  padding: 4px 8px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
  color: var(--text-secondary);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.14);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.flow-status-progress,
.flow-status-runtime {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.flow-status-progress {
  color: var(--text-primary);
  font-weight: 650;
}
.flow-status-runtime {
  border-inline-start: 1px solid var(--border-subtle);
  padding-inline-start: 8px;
}
.flow-status-live {
  color: var(--accent-ink);
  font-size: 8px;
}
.flow-status-done {
  color: var(--success-color);
}
.flow-status-issue {
  --issue-color: var(--warning-color, #f59e0b);
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border: 1px solid color-mix(in srgb, var(--issue-color) 30%, var(--border-color));
  border-radius: 4px;
  color: var(--issue-color);
  background: color-mix(in srgb, var(--issue-color) 10%, var(--bg-secondary));
  cursor: pointer;
}
.flow-status-issue.has-failure {
  --issue-color: var(--error-color);
}
.flow-status-issue:hover {
  border-color: var(--issue-color);
}
.flow-status-issue:focus-visible {
  outline: 2px solid var(--accent-color);
}
@container (max-width: 520px) {
  .flow-status-pill {
    bottom: 53px;
  }
}
.flow-stale-banner {
  position: absolute;
  top: 10px;
  left: 14px;
  z-index: 6;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: min(560px, calc(100% - 28px));
  padding: 6px 10px;
  border: 1px solid
    color-mix(in srgb, var(--warning-color, #f59e0b) 45%, var(--border-color));
  border-radius: 8px;
  background: color-mix(in srgb, var(--warning-color, #f59e0b) 12%, var(--bg-secondary));
  color: var(--text-primary);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.14);
  font-size: 11.5px;
}
.flow-stale-banner > i {
  flex: none;
  color: var(--warning-color, #f59e0b);
  font-size: 14px;
}
.flow-stale-message {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.flow-stale-refresh {
  flex: none;
  padding: 2px 8px;
  border: 1px solid var(--border-color);
  border-radius: 5px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}
.flow-stale-refresh:hover {
  border-color: var(--accent-color);
}
.flow-empty {
  padding: 12px;
  font-size: 12px;
  color: var(--text-secondary);
}
.step-run-action {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  color: var(--text-primary);
  font-size: 13px;
}
</style>
