<template>
  <div class="flow-minimap">
    <button
      type="button"
      class="minimap-toggle"
      :aria-controls="expanded ? mapId : undefined"
      :aria-expanded="expanded"
      :aria-label="expanded ? 'Collapse flow minimap' : 'Expand flow minimap'"
      :title="expanded ? 'Collapse flow minimap' : 'Expand flow minimap'"
      @click="expanded = !expanded"
    >
      <i :class="expanded ? 'ri-subtract-line' : 'ri-map-2-line'" aria-hidden="true" />
    </button>
    <button
      v-if="expanded"
      :id="mapId"
      type="button"
      class="minimap-map"
      aria-label="Pan flow diagram with the minimap"
      title="Click, drag, or use the arrow keys to pan the flow diagram"
      @click="onMapClick"
      @pointerdown="startDrag"
      @pointermove="drag"
      @pointerup="endDrag"
      @pointercancel="endDrag"
      @lostpointercapture="endDrag"
      @keydown="panWithArrowKey"
    >
      <svg ref="mapSvg" :viewBox="`0 0 ${width} ${height}`" aria-hidden="true">
        <rect
          v-for="node in nodes"
          :key="node.id"
          class="minimap-node"
          :class="[
            `is-status-${node.status}`,
            `is-lineage-${node.lineageState}`,
            { 'is-selected': node.selected },
          ]"
          :data-minimap-step="node.id"
          :x="node.x"
          :y="node.y"
          :width="node.width"
          :height="node.height"
          vector-effect="non-scaling-stroke"
        />
        <rect
          v-if="viewportOutline.width > 0 && viewportOutline.height > 0"
          class="minimap-viewport"
          :x="viewportOutline.x"
          :y="viewportOutline.y"
          :width="viewportOutline.width"
          :height="viewportOutline.height"
          vector-effect="non-scaling-stroke"
        />
      </svg>
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import type { FlowNodeStatus } from '@/components/workbench/flowStatus'
import type { ElkPositionedNode } from './elkFlowLayout'
import type { FlowLineageState } from './flowLineage'

const props = defineProps<{
  width: number
  height: number
  nodes: readonly (ElkPositionedNode & {
    status: FlowNodeStatus
    lineageState: FlowLineageState
    selected: boolean
  })[]
  viewport: { x: number; y: number; width: number; height: number }
}>()
const emit = defineEmits<{ pan: [canvasX: number, canvasY: number] }>()
const mapId = `flow-minimap-${useId()}`
const expanded = ref(true)
const mapSvg = ref<SVGSVGElement | null>(null)
let dragPointerId: number | null = null
const viewportOutline = computed(() => {
  const viewport = props.viewport
  const x = Math.max(0, viewport.x)
  const y = Math.max(0, viewport.y)
  return {
    x,
    y,
    width: Math.min(props.width, viewport.x + viewport.width) - x,
    height: Math.min(props.height, viewport.y + viewport.height) - y,
  }
})

function panToPoint(event: MouseEvent): void {
  const bounds = mapSvg.value?.getBoundingClientRect()
  if (!bounds?.width || !bounds.height) return
  // Match the SVG's centered, aspect-ratio-preserving viewBox.
  const scale = Math.min(bounds.width / props.width, bounds.height / props.height)
  const left = bounds.left + (bounds.width - props.width * scale) / 2
  const top = bounds.top + (bounds.height - props.height * scale) / 2
  emit(
    'pan',
    Math.max(0, Math.min(props.width, (event.clientX - left) / scale)),
    Math.max(0, Math.min(props.height, (event.clientY - top) / scale)),
  )
}

function onMapClick(event: MouseEvent): void {
  if (event.detail === 0) {
    emit('pan', props.width / 2, props.height / 2)
    return
  }
  panToPoint(event)
}

function startDrag(event: PointerEvent): void {
  if (event.button !== 0 || event.isPrimary === false) return
  dragPointerId = event.pointerId
  const button = event.currentTarget as HTMLButtonElement
  button.setPointerCapture?.(event.pointerId)
}

function drag(event: PointerEvent): void {
  if (event.pointerId === dragPointerId) panToPoint(event)
}

function endDrag(event: PointerEvent): void {
  if (event.pointerId === dragPointerId) dragPointerId = null
}

function panWithArrowKey(event: KeyboardEvent): void {
  const directions: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  }
  const direction = directions[event.key]
  if (!direction) return
  event.preventDefault()
  const { x, y, width, height } = props.viewport
  emit('pan', x + (width / 2) * (1 + direction[0]), y + (height / 2) * (1 + direction[1]))
}
</script>

<style scoped>
.flow-minimap {
  display: flex;
  align-items: stretch;
  overflow: hidden;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-secondary);
}
button {
  border: 0;
  background: transparent;
  color: var(--text-secondary);
}
button:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: -2px;
}
.minimap-toggle {
  display: grid;
  place-items: center;
  width: 28px;
  min-height: 25px;
  flex: none;
  cursor: pointer;
}
.minimap-toggle:hover {
  color: var(--text-primary);
}
.minimap-map {
  display: block;
  width: 132px;
  min-width: 0;
  height: 36px;
  border-inline-start: 1px solid var(--border-color);
  padding: 4px;
  cursor: grab;
  touch-action: none;
}
.minimap-map:active {
  cursor: grabbing;
}
svg {
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
  pointer-events: none;
}
.minimap-node {
  fill: var(--text-secondary);
}
.minimap-node.is-status-succeeded {
  fill: var(--success-color);
}
.minimap-node.is-status-running {
  fill: var(--accent-color);
}
.minimap-node.is-status-warning {
  fill: var(--warning-color, #f59e0b);
}
.minimap-node.is-status-failed {
  fill: var(--error-color, #ef4444);
}
.minimap-node.is-status-skipped {
  fill: color-mix(in srgb, var(--text-secondary) 55%, var(--bg-secondary));
}
.minimap-node.is-lineage-upstream,
.minimap-node.is-lineage-downstream {
  stroke: var(--accent-color);
  stroke-width: 1px;
}
.minimap-node.is-lineage-focus,
.minimap-node.is-selected {
  stroke: var(--text-primary);
  stroke-width: 1.5px;
}
.minimap-node.is-lineage-dimmed {
  opacity: 0.48;
}
.minimap-node.is-selected {
  opacity: 1;
}
.minimap-viewport {
  fill: color-mix(in srgb, var(--accent-color) 12%, transparent);
  stroke: var(--accent-color);
  stroke-width: 1px;
}
</style>
