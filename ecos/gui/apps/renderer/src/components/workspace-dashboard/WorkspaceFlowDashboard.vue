<template>
  <section class="workspace-flow-dashboard" aria-label="Flow diagram">
    <header class="flow-header">
      <h2><i class="ri-node-tree" aria-hidden="true" /> Flow</h2>
      <span class="flow-execution-summary" role="status">{{ executionSummary }}</span>
      <label
        >Zoom
        <input
          type="range"
          :value="zoom"
          min="0.5"
          max="1.8"
          step="0.01"
          aria-label="Flow diagram zoom"
          :aria-valuetext="`${Math.round(zoom * 100)}%`"
          @input="void setZoom(Number(($event.target as HTMLInputElement).value))"
        />
        <output class="motion-tabular">{{ Math.round(zoom * 100) }}%</output></label
      >
      <FlowRunControl />
      <ReplayControl />
      <button
        type="button"
        class="flow-fit"
        aria-label="Fit flow diagram"
        title="Fit flow diagram"
        @click="fitDiagram"
      >
        <i class="ri-aspect-ratio-line" aria-hidden="true" />
      </button>
    </header>
    <div
      v-if="topologyStatus === 'fallback-linear'"
      class="flow-topology-warning"
      role="status"
    >
      <i class="ri-error-warning-line" aria-hidden="true" />
      <p>
        {{
          topologyMessage ||
          'The planned flow topology is unavailable. Steps are shown in a linear fallback order.'
        }}
      </p>
      <button type="button" @click="void session.refresh()">Retry</button>
    </div>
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
        @pointerdown="onCanvasPointerDown"
        @pointermove="movePan"
        @pointerup="endPan"
        @pointercancel="cancelPan"
        @lostpointercapture="lostPanCapture"
        @click.capture="onCanvasClick"
        @dragstart.prevent
      >
        <div
          ref="flowSize"
          class="flow-size"
          :style="{
            width: `${surfaceSize.width}px`,
            height: `${surfaceSize.height}px`,
          }"
        >
          <div
            ref="flowCanvas"
            class="flow-canvas"
            :style="{
              width: `${graphWidth}px`,
              height: `${graphHeight}px`,
              left: `${canvasOffset.x}px`,
              top: `${canvasOffset.y}px`,
              transform: `scale(${zoom})`,
              '--flow-step-width': `${FLOW_CARD.width}px`,
              '--flow-step-height': `${FLOW_CARD.height}px`,
            }"
          >
            <svg
              class="flow-edges"
              :width="graphWidth"
              :height="graphHeight"
              aria-hidden="true"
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
                <marker
                  :id="activeArrowId"
                  class="flow-active-arrow"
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
                v-for="edge in orderedEdges"
                :key="edge.id"
                :d="edge.path"
                :class="{
                  'is-advisory': edge.advisory,
                  'is-lineage-active': lineage.activeEdges.has(edge.id),
                  'is-lineage-dimmed':
                    lineage.focusId && !lineage.activeEdges.has(edge.id),
                }"
                :marker-end="`url(#${lineage.activeEdges.has(edge.id) ? activeArrowId : arrowId})`"
              >
                <title>{{ edge.from }} → {{ edge.to }}</title>
              </path>
            </svg>
            <div
              v-for="group in layout.groups"
              :key="`${group.stage}:${group.stepIds[0]}`"
              class="flow-parallel-group"
              :style="{
                left: `${group.x}px`,
                top: `${group.y}px`,
                width: `${group.width}px`,
                height: `${group.height}px`,
              }"
            >
              <span>Stage {{ group.stage }} · {{ group.stepIds.length }} steps</span>
            </div>
            <FlowStepCard
              v-for="node in positionedSteps"
              :key="node.step.id"
              :step="node.step"
              :max-runtime-seconds="maxRuntimeSeconds"
              :advisory="isAdvisoryStep(node.step.id)"
              :waiting="waitingIds.has(node.step.id)"
              :zoom-tier="zoomTier"
              :selected="selectedNodeId === node.step.id"
              :lineage-state="lineageStateFor(node.step.id)"
              class="positioned-step"
              :style="{ left: `${node.x}px`, top: `${node.y}px` }"
              @mouseenter="!isPanning && (hoveredStepId = node.step.id)"
              @mouseleave="!isPanning && (hoveredStepId = null)"
              @select="selectStep"
              @run="openRunConfirmation"
              @checklist="inspectChecklist"
              @layout="openLayout"
              :can-cancel="canCancelRunningSteps"
              :cancelling="cancellingFlowRun"
              @cancel="void cancelActiveRun()"
            />
            <FlowSignoffCard
              v-if="signoffPosition"
              class="positioned-step"
              :class="`is-lineage-${lineageStateFor(signoffPosition.id)}`"
              :style="{ left: `${signoffPosition.x}px`, top: `${signoffPosition.y}px` }"
              :eligible="signoffEligible"
            />
          </div>
        </div>
      </div>
      <div v-if="$slots.overview" class="flow-overview" aria-label="Flow status overview">
        <slot name="overview" />
      </div>
      <FlowMinimap
        v-if="!error && steps.length"
        class="flow-minimap"
        :width="graphWidth"
        :height="graphHeight"
        :nodes="minimapNodes"
        :viewport="viewportRect"
        @pan="panTo"
      />
    </div>
    <Dialog
      :visible="Boolean(selectedStep && detailKind === 'run')"
      modal
      :header="`Run ${selectedStep?.label ?? 'step'}`"
      :style="{ width: 'min(440px, calc(100vw - 32px))' }"
      :draggable="false"
      @update:visible="closeDetails"
    >
      <div v-if="selectedStep && detailKind === 'run'" class="step-run-action">
        <dl v-if="selectedInputs.length" class="step-inputs">
          <div v-for="[input, source] in selectedInputs" :key="input">
            <dt>{{ input.replace(/_/g, ' ') }}</dt>
            <dd>{{ source }}</dd>
          </div>
        </dl>
        <FlowRunControl
          :key="selectedStep.id"
          :step="selectedStep.id"
          :status="selectedStep.status"
          show-step-actions
        />
      </div>
    </Dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, shallowRef, useId, watch } from 'vue'
import Dialog from 'primevue/dialog'
import { eccFlowStepKey } from '@ecos-studio/shared'
import FlowRunControl from '@/components/workbench/FlowRunControl.vue'
import ReplayControl from '@/components/workbench/ReplayControl.vue'
import { useBackendFlowStages } from '@/composables/useBackendFlowStages'
import {
  useHomeSnapshots,
  type HomeLayoutThumbnail,
} from '@/composables/useHomeSnapshots'
import { useBackendWorkspaceSession } from '@/stores/backendWorkspaceSession'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { isAdvisoryStep, SIGNOFF_MILESTONE_ID } from './flowTopology'
import {
  computeLineageSets,
  resolveFlowZoomTier,
  type FlowLineageState,
} from './flowLineage'
import { dashboardFlowSteps, type DashboardFlowStep } from './flowDashboardData'
import { isUsableLayoutThumbnail } from './layoutThumbnail'
import FlowStepCard from './FlowStepCard.vue'
import FlowMinimap from './FlowMinimap.vue'
import FlowSignoffCard from './FlowSignoffCard.vue'
import { useFlowDiagramPan } from './useFlowDiagramPan'
import { useCenteredFlowViewport } from './useCenteredFlowViewport'
import { FLOW_CARD } from './flowGraphLayout'
import { computeElkFlowLayout, createFallbackFlowLayout } from './elkFlowLayout'

const selectedStepId = defineModel<string | null>('selectedStepId', { default: null })
const emit = defineEmits<{
  layout: [thumbnail: HomeLayoutThumbnail]
  'select-step': [step: DashboardFlowStep]
  'inspect-step': [payload: { stepId: string; tab: 'checklist' }]
}>()
const {
  projectedSteps,
  activeOperation,
  activeRun,
  topologyStatus,
  topologyMessage,
  isLoading,
  error,
} = useBackendFlowStages()
const { layoutThumbnails } = useHomeSnapshots()
const session = useBackendWorkspaceSession()
const backgroundOperations = useBackgroundOperationStore()
const arrowId = `flow-arrow-${useId()}`
const activeArrowId = `${arrowId}-active`
const zoom = ref(0.75)
const zoomTier = computed(() => resolveFlowZoomTier(zoom.value))
const hoveredStepId = ref<string | null>(null)
const flowScroll = ref<HTMLElement | null>(null)
const flowSize = ref<HTMLElement | null>(null)
const flowCanvas = ref<HTMLElement | null>(null)
let panAnimation: Animation | undefined
let zoomSyncVersion = 0
const {
  isPanning,
  startPan,
  movePan,
  endPan,
  cancelPan,
  lostPanCapture,
  preventDragClick,
} = useFlowDiagramPan(flowScroll)
const detailStepId = ref<string | null>(null)
const detailKind = ref<'run' | null>(null)
const findings = computed(() => {
  const section = session.projection.data?.checklist
  return section?.status === 'ready' || section?.status === 'partial'
    ? section.data.findings
    : []
})
const steps = computed(() =>
  dashboardFlowSteps(projectedSteps.value, findings.value, layoutThumbnails.value),
)
const maxRuntimeSeconds = computed(() =>
  steps.value.reduce((max, { runtimeSeconds }) => {
    const seconds = runtimeSeconds ?? 0
    return Number.isFinite(seconds) ? Math.max(max, seconds) : max
  }, 0),
)
const topologySteps = computed(() =>
  steps.value.map(({ id, stage, category, inputProducers, designSource }) => ({
    id,
    stage,
    category,
    inputProducers,
    designSource,
  })),
)
const layout = shallowRef(createFallbackFlowLayout(topologySteps.value))
const layoutPending = ref(false)
let layoutVersion = 0
watch(
  () => JSON.stringify(topologySteps.value),
  async (_signature, previousSignature) => {
    const version = ++layoutVersion
    const currentSteps = topologySteps.value
    if (previousSignature !== undefined)
      layout.value = createFallbackFlowLayout(currentSteps)
    layoutPending.value = currentSteps.length > 0
    if (!layoutPending.value) return

    try {
      const result = await computeElkFlowLayout(currentSteps)
      if (version === layoutVersion) layout.value = result
    } catch (error) {
      if (version === layoutVersion)
        console.warn('Unable to lay out the flow with ELK.', error)
    } finally {
      if (version === layoutVersion) layoutPending.value = false
    }
  },
  { immediate: true },
)
onScopeDispose(() => {
  layoutVersion += 1
})
const positions = computed(
  () => new Map(layout.value.nodes.map((node) => [node.id, node])),
)
const selectedNodeId = computed(() => {
  const requestedId = selectedStepId.value
  if (requestedId === null) return null
  if (steps.value.some((step) => step.id === requestedId)) return requestedId
  const key = eccFlowStepKey(requestedId)
  return steps.value.find((step) => eccFlowStepKey(step.id) === key)?.id ?? null
})
const selectedFlowStep = computed(
  () => steps.value.find((step) => step.id === selectedNodeId.value) ?? null,
)
const selectedCenter = computed(() => {
  const id = selectedNodeId.value
  const node = id === null ? undefined : positions.value.get(id)
  return node ? { x: node.x + node.width / 2, y: node.y + node.height / 2 } : null
})
defineExpose({ selectedFlowStep, selectAdjacentStep, fitDiagram, focusCanvas })

const lineage = computed(() => {
  const hoveredId = hoveredStepId.value
  const focusId =
    hoveredId !== null && positions.value.has(hoveredId)
      ? hoveredId
      : selectedNodeId.value
  return computeLineageSets(layout.value.edges, focusId)
})
// Keep solid primary edges above dashed advisory edges without reordering DOM on hover.
const orderedEdges = computed(() =>
  [...layout.value.edges].sort((a, b) => Number(b.advisory) - Number(a.advisory)),
)
const runningCount = computed(
  () => steps.value.filter((step) => step.status === 'running').length,
)
const waitingIds = computed(() => {
  const scope = activeOperation.value?.flowScope
  if (!scope) return new Set<string>()
  const start = scope.fromStep
    ? steps.value.findIndex((step) => step.id === scope.fromStep)
    : 0
  const end = scope.throughStep
    ? steps.value.findIndex((step) => step.id === scope.throughStep)
    : steps.value.length - 1
  if (start < 0 || end < start) return new Set<string>()
  return new Set(
    steps.value
      .slice(start, end + 1)
      .filter((step) => step.status === 'queued')
      .map((step) => step.id),
  )
})
const executionSummary = computed(() => {
  const waiting = waitingIds.value.size
  const failed = steps.value.filter((step) => step.status === 'failed').length
  if (runningCount.value || waiting)
    return `${runningCount.value} running${waiting ? ` · ${waiting} waiting` : ''}`
  if (failed) return `${failed} failed`
  return ''
})
const canCancelRunningSteps = computed(
  () => activeRun.value?.cancellable === true || activeRun.value?.state === 'cancelling',
)
const cancellingFlowRun = computed(() => activeRun.value?.state === 'cancelling')
const signoffPosition = computed(() => positions.value.get(SIGNOFF_MILESTONE_ID))
const signoffEligible = computed(
  () => steps.value[steps.value.length - 1]?.status === 'succeeded',
)
const positionedSteps = computed(() =>
  steps.value.map((step) => ({ step, ...positions.value.get(step.id)! })),
)
const minimapNodes = computed(() => {
  const statuses = new Map(steps.value.map((step) => [step.id, step.status]))
  const milestoneStatus = signoffEligible.value ? 'succeeded' : 'queued'
  return layout.value.nodes.map((node) => ({
    ...node,
    status: statuses.get(node.id) ?? milestoneStatus,
    lineageState: lineageStateFor(node.id),
    selected: selectedNodeId.value === node.id,
  }))
})
const graphWidth = computed(() => layout.value.width)
const graphHeight = computed(() => layout.value.height)
const flowContentReady = computed(
  () =>
    Boolean(session.workspaceContextId) &&
    !isLoading.value &&
    !layoutPending.value &&
    steps.value.length > 0,
)
const {
  surfaceSize,
  canvasOffset,
  viewportRect,
  fitToViewport,
  panTo,
  syncViewportScroll,
} = useCenteredFlowViewport(
  flowScroll,
  graphWidth,
  graphHeight,
  zoom,
  computed(() => session.workspaceContextId),
  flowContentReady,
  { selectedCenter, stopPanAnimation, animatePan },
)
const selectedStep = computed(
  () => steps.value.find((step) => step.id === detailStepId.value) ?? null,
)
const selectedInputs = computed(() => {
  const step = selectedStep.value
  if (!step) return []
  if (step.inputProducers) {
    const stepLabel = (id: string) =>
      steps.value.find((candidate) => candidate.id === id)?.label ?? id
    const inputs = Object.entries(step.inputProducers).map(([input, source]) => [
      input,
      source ? stepLabel(source) : 'No upstream step',
    ])
    if (step.designSource !== undefined) {
      inputs.unshift([
        'Design input',
        step.designSource ? stepLabel(step.designSource) : 'Workspace origin',
      ])
    }
    return inputs
  }
  return step.inputStep ? [['Input step', step.inputStep]] : []
})
function lineageStateFor(id: string): FlowLineageState {
  const { focusId, upstream, downstream } = lineage.value
  if (focusId === null) return 'none'
  if (id === focusId) return 'focus'
  if (upstream.has(id)) return 'upstream'
  if (downstream.has(id)) return 'downstream'
  return 'dimmed'
}
function selectStep(step: DashboardFlowStep): void {
  selectedStepId.value = step.id
  emit('select-step', step)
}
function selectAdjacentStep(direction: -1 | 1): void {
  const index = steps.value.findIndex((step) => step.id === selectedNodeId.value)
  const next =
    steps.value[
      index < 0 && direction === -1 ? steps.value.length - 1 : index + direction
    ]
  if (next) selectStep(next)
}

function animatePan(x: number, y: number): void {
  if (isPanning.value || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
    return
  // Keep native scrolling and animate the canvas from its previous screen position.
  panAnimation = flowCanvas.value?.animate?.(
    [{ translate: `${x}px ${y}px` }, { translate: '0px 0px' }],
    { duration: 220, easing: 'ease-out' },
  )
}

function stopPanAnimation(): void {
  if (!panAnimation) return
  const viewport = flowScroll.value
  const canvas = flowCanvas.value
  if (viewport && canvas && panAnimation.playState === 'running') {
    const [x = 0, y = 0] = getComputedStyle(canvas).translate.split(' ').map(parseFloat)
    viewport.scrollLeft -= x || 0
    viewport.scrollTop -= y || 0
  }
  panAnimation.cancel()
  panAnimation = undefined
}

function focusCanvas(): void {
  flowScroll.value?.focus({ preventScroll: true })
}

function onCanvasPointerDown(event: PointerEvent): void {
  stopPanAnimation()
  hoveredStepId.value = null
  startPan(event)
}

function onCanvasClick(event: MouseEvent): void {
  preventDragClick(event)
  if (
    !event.defaultPrevented &&
    event.target instanceof Element &&
    !event.target.closest('.positioned-step')
  ) {
    selectedStepId.value = null
  }
}
function openRunConfirmation(step: DashboardFlowStep): void {
  detailStepId.value = step.id
  detailKind.value = 'run'
}
function inspectChecklist(step: DashboardFlowStep): void {
  selectedStepId.value = step.id
  emit('inspect-step', { stepId: step.id, tab: 'checklist' })
}
function closeDetails(): void {
  detailStepId.value = null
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
async function cancelActiveRun(): Promise<void> {
  const run = activeRun.value
  const operation = activeOperation.value
  if (!run?.cancellable || !operation || operation.operationId !== run.operationId) {
    return
  }
  try {
    await backgroundOperations.cancelOperation(operation)
  } catch (error) {
    console.error('Unable to cancel the active flow.', error)
  }
}
function setZoom(value: number, pointer?: { x: number; y: number }): void {
  const nextZoom = Math.max(0.5, Math.min(1.8, Math.round(value * 100) / 100))
  if (!Number.isFinite(nextZoom) || nextZoom === zoom.value) return
  cancelPan()
  stopPanAnimation()
  const viewport = flowScroll.value
  const anchor = pointer ?? {
    x: (viewport?.clientWidth ?? 0) / 2,
    y: (viewport?.clientHeight ?? 0) / 2,
  }
  const originX =
    ((viewport?.scrollLeft ?? 0) + anchor.x - canvasOffset.value.x) / zoom.value
  const originY =
    ((viewport?.scrollTop ?? 0) + anchor.y - canvasOffset.value.y) / zoom.value
  const version = ++zoomSyncVersion
  zoom.value = nextZoom
  if (!viewport) return
  // Apply surface size, scale, and anchored scroll in the same frame so rapid
  // wheel ticks never paint a mismatched scale + old scroll offset.
  if (flowSize.value) {
    flowSize.value.style.width = `${surfaceSize.value.width}px`
    flowSize.value.style.height = `${surfaceSize.value.height}px`
  }
  if (flowCanvas.value) {
    flowCanvas.value.style.transform = `scale(${nextZoom})`
  }
  const targetLeft = Math.max(0, originX * nextZoom + canvasOffset.value.x - anchor.x)
  const targetTop = Math.max(0, originY * nextZoom + canvasOffset.value.y - anchor.y)
  viewport.scrollLeft = targetLeft
  viewport.scrollTop = targetTop
  syncViewportScroll()
  void nextTick().then(() => {
    if (version !== zoomSyncVersion || viewport !== flowScroll.value) return
    viewport.scrollLeft = targetLeft
    viewport.scrollTop = targetTop
    syncViewportScroll()
  })
}
function onFlowWheel(event: WheelEvent): void {
  stopPanAnimation()
  if (event.shiftKey && !event.ctrlKey) return
  const viewport = flowScroll.value
  if (!viewport || !event.deltaY) return
  event.preventDefault()
  const bounds = viewport.getBoundingClientRect()
  const clampedDelta = Math.max(-120, Math.min(120, event.deltaY))
  const factor = Math.exp(-clampedDelta * 0.0012)
  void setZoom(zoom.value * factor, {
    x: event.clientX - bounds.left,
    y: event.clientY - bounds.top,
  })
}
watch(
  () => session.workspaceContextId,
  () => {
    hoveredStepId.value = null
    closeDetails()
    cancelPan()
    stopPanAnimation()
  },
)
onScopeDispose(() => panAnimation?.cancel())
watch(selectedStep, (step) => {
  if (!step) closeDetails()
})
</script>

<style scoped>
.workspace-flow-dashboard {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--border-color);
  border-radius: 7px;
  background: var(--bg-primary);
}

.flow-fit {
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  width: 25px;
  height: 25px;
}

.flow-fit:focus-visible {
  outline: 2px solid var(--accent-color);
}
.flow-header {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  border-bottom: 1px solid var(--border-color);
  padding: 5px 9px;
  min-height: 33px;
}
.flow-header h2 {
  flex: 1;
}
h2 {
  font-size: 12px;
  margin: 0;
  color: var(--text-primary);
}
h2 i {
  color: var(--accent-color);
}
label {
  display: flex;
  gap: 4px;
  font-size: 10px;
  color: var(--text-secondary);
  align-items: center;
}
input[type='range'] {
  width: 88px;
  accent-color: var(--accent-color);
}
output {
  min-width: 30px;
  font-variant-numeric: tabular-nums;
}
.flow-fit {
  flex: none;
}
.flow-viewport {
  position: relative;
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
.flow-overview {
  position: absolute;
  top: 8px;
  left: 8px;
  right: 180px;
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-start;
  align-items: stretch;
  gap: 8px;
  width: fit-content;
  max-width: calc(100% - 184px);
  box-sizing: border-box;
  pointer-events: none;
}
.flow-overview :deep(> *) {
  align-self: stretch;
  width: fit-content;
  max-width: 100%;
  pointer-events: auto;
}
.flow-viewport > .flow-minimap {
  position: absolute;
  right: 8px;
  bottom: 8px;
  z-index: 2;
}
.flow-scroll {
  position: absolute;
  inset: 0;
  overflow: auto;
  scrollbar-gutter: stable both-edges;
  cursor: grab;
}
.flow-scroll.is-panning,
.flow-scroll.is-panning :deep(*) {
  cursor: grabbing;
  user-select: none;
}
.flow-canvas {
  position: absolute;
  transform-origin: top left;
  will-change: transform;
  contain: layout style;
}

.flow-size {
  position: relative;
  overflow: hidden;
}
.positioned-step {
  position: absolute;
}
:deep(.flow-signoff-card.is-lineage-dimmed) {
  opacity: 0.55;
}
:deep(.flow-signoff-card.is-lineage-downstream) {
  border-color: color-mix(in srgb, var(--accent-color) 40%, var(--border-color));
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
.flow-edges > path.is-advisory {
  stroke-dasharray: 5 4;
  opacity: 0.78;
}
.flow-edges > path.is-lineage-active {
  color: var(--accent-color);
  stroke-width: 2.5px;
  opacity: 1;
}
.flow-edges > path.is-lineage-dimmed {
  opacity: 0.3;
}
.flow-active-arrow {
  color: var(--accent-color);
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
  flex-direction: column;
  gap: 16px;
  color: var(--text-primary);
  font-size: 13px;
}
.flow-topology-warning {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  border-bottom: 1px solid var(--border-color);
  padding: 6px 10px;
  background: color-mix(in srgb, var(--warning-color, #f59e0b) 10%, var(--bg-primary));
  color: var(--text-primary);
  font-size: 11px;
}
.flow-topology-warning > i {
  flex: 0 0 auto;
  color: var(--warning-color, #f59e0b);
}
.flow-topology-warning p {
  flex: 1;
  margin: 0;
}
.flow-topology-warning button {
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 3px 8px;
  background: var(--bg-primary);
  color: var(--text-primary);
  cursor: pointer;
}
.flow-topology-warning button:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: 2px;
}
.flow-parallel-group {
  position: absolute;
  box-sizing: border-box;
  border: 1px dashed color-mix(in srgb, var(--border-color) 65%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--text-secondary) 2.5%, transparent);
  pointer-events: none;
}
.flow-parallel-group span {
  position: absolute;
  top: 2px;
  left: 6px;
  padding: 0 4px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--bg-primary) 92%, transparent);
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 16px;
  opacity: 0.9;
  white-space: nowrap;
}
.flow-execution-summary {
  color: var(--text-secondary);
  font-size: 11px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.flow-execution-summary:empty {
  display: none;
}
.step-inputs {
  margin: 0;
}
.step-inputs div {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
  padding-block: 3px;
}
.step-inputs dt {
  color: var(--text-secondary);
}
.step-inputs dd {
  margin: 0;
}
</style>
