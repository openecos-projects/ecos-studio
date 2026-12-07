<template>
  <section
    class="flow-diagram"
    :class="{ 'workspace-flow-dashboard': !inlineDetails }"
    aria-label="Flow diagram"
  >
    <FlowDiagramToolbar
      :zoom="zoom"
      :minimum-zoom="minimumZoom"
      :live-log-open="liveLogOpen"
      :minimal-toolbar="minimalToolbar"
      @zoom="void setZoom($event)"
      @fit="fitDiagram"
      @toggle-log="emit('toggle-log')"
    />
    <slot name="overview" />
    <div class="flow-viewport">
      <p v-if="error" class="flow-empty" role="alert">{{ error }}</p>
      <p v-else-if="!steps.length" class="flow-empty" role="status">
        {{ isLoading ? 'Loading flow…' : 'No flow steps are available.' }}
      </p>
      <div
        v-else
        ref="flowScroll"
        class="flow-scroll"
        :class="{ 'is-panning': isPanning }"
        tabindex="0"
        aria-label="Scrollable flow diagram"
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
              v-for="lane in layout.lanes"
              :key="lane.id"
              class="flow-lane"
              :data-lane="lane.id"
              :style="{ top: `${lane.top}px`, height: `${lane.height}px` }"
            >
              <span
                :style="{
                  maxWidth: `${lane.heading.width}px`,
                  height: `${lane.heading.height}px`,
                }"
              >
                {{ t(lane.titleKey) }}
              </span>
            </div>
            <svg
              class="flow-edges"
              :width="graphWidth"
              :height="graphHeight"
              aria-label="Flow dependencies"
            >
              <defs>
                <marker
                  :id="arrowId"
                  viewBox="0 0 10 10"
                  refX="9"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto"
                >
                  <path d="M 0 0 L 10 5 L 0 10 z" />
                </marker>
              </defs>
              <path
                v-for="edge in topology.edges"
                :key="`${edge.from}:${edge.to}`"
                :d="edgePath(edge)"
                :class="{
                  'is-active': runningSteps.has(edge.from) || runningSteps.has(edge.to),
                }"
                :marker-end="`url(#${arrowId})`"
              >
                <title>{{ edge.from }} → {{ edge.to }}</title>
              </path>
            </svg>
            <FlowStepCard
              v-for="node in positionedSteps"
              :key="node.step.id"
              :step="node.step"
              :inline-details="inlineDetails"
              :selected="node.step.id === selectedStepId"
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
      :header="`Run ${selectedStep?.label ?? 'step'}`"
      :style="{ width: 'min(440px, calc(100vw - 32px))' }"
      :draggable="false"
      @update:visible="closeDetails"
    >
      <p
        v-if="selectedStep && isFinalizationStep(selectedStep) && !checksPassed"
        role="status"
      >
        Harden and Signoff require mandatory verification steps and their checklists to
        pass.
      </p>
      <div v-else-if="selectedStep && detailKind === 'run'" class="step-run-action">
        <span
          >Run {{ selectedStep.label }} using the current workspace configuration.</span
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
import { computed, nextTick, ref, useId, watch } from 'vue'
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
import { flowGraphLayout } from './flowGraphLayout'

const props = withDefaults(
  defineProps<{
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
const { projectedSteps, dynamicFlowStages, isLoading, error } = useBackendFlowStages()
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
const detailKind = ref<'run' | 'checklist' | 'reports' | 'log' | null>(null)
const findings = computed(() => {
  const section = session.projection.data?.checklist
  return section?.status === 'ready' || section?.status === 'partial'
    ? section.data.findings
    : []
})
const steps = computed(() =>
  dashboardFlowSteps(projectedSteps.value, findings.value, layoutThumbnails.value),
)
const runningSteps = computed(
  () =>
    new Set(
      steps.value.filter((step) => step.status === 'running').map((step) => step.id),
    ),
)
const topology = computed(() =>
  withSignoffMilestone(buildFlowTopology(steps.value), steps.value),
)
const nextForkSteps = computed(() => nextForkTargets(steps.value))
const layout = computed(() => flowGraphLayout(topology.value, props.inlineDetails))
const positions = computed(() => layout.value.positions)
const signoffPosition = computed(() => positions.value.get(SIGNOFF_MILESTONE_ID))
const positionedSteps = computed(() =>
  steps.value.map((step) => ({ step, ...positions.value.get(step.id)! })),
)
const graphWidth = computed(() => layout.value.width)
const graphHeight = computed(() => layout.value.height)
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
  const from = positions.value.get(edge.from)!
  const to = positions.value.get(edge.to)!
  const heading = layout.value.lanes.find((lane) => lane.rowTop === to.y)?.heading
  return flowEdgePath(
    from,
    to,
    edge.route,
    layout.value.collectorY,
    heading,
    layout.value.card,
  )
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
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-tertiary);
}

.flow-viewport {
  position: relative;
  flex: 1;
  min-height: 240px;
  min-width: 0;
  overflow: hidden;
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
  inset-inline: 8px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: color-mix(in srgb, var(--accent-color) 4%, var(--bg-secondary));
}
.flow-lane span {
  display: block;
  width: max-content;
  box-sizing: border-box;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 16px;
  margin: 3px 8px;
  padding: 2px 8px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 600;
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
  color: var(--text-secondary);
}
.flow-edges > path {
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5px;
}
.flow-edges > path.is-active {
  color: var(--accent-color);
  stroke-dasharray: 6 5;
}

.flow-edges marker path {
  fill: currentColor;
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
