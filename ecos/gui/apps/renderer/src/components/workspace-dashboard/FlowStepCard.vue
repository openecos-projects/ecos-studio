<template>
  <article
    class="flow-step-card"
    :class="[
      `is-zoom-${zoomTier}`,
      `is-lineage-${lineageState}`,
      {
        'is-selected': selected,
        'has-layout': layoutAvailable,
        'is-category-pnr': step.category === 'PNR',
        'is-category-checker': step.category === 'CHECKER',
        'is-advisory': step.category === 'CHECKER' && advisory,
      },
    ]"
    :data-step="step.id"
    :data-status="step.status"
    :data-check-state="step.checkState"
    :data-stage="step.stage"
    @click="emit('select', step)"
  >
    <span class="step-status-rail" :class="`is-${step.status}`" aria-hidden="true" />
    <span class="step-port step-port-in" aria-hidden="true" />
    <span class="step-port step-port-out" aria-hidden="true" />

    <div class="step-body">
      <header class="step-header">
        <button
          type="button"
          class="step-title"
          :aria-pressed="selected"
          :title="step.label"
          @click.stop="emit('select', step)"
        >
          {{ step.label }}
        </button>
        <div class="step-subrow">
          <span v-if="tool" class="step-tool-pill" :title="tool">{{ tool }}</span>
          <div class="step-execution-actions">
            <button
              type="button"
              class="step-state"
              :class="`is-${step.status}`"
              :title="`${executionLabel} — run ${step.label}`"
              :aria-label="`${executionLabel} — run ${step.label}`"
              :disabled="step.status === 'running'"
              @click.stop="emit('run', step)"
            >
              <i
                :class="[
                  statusIcon(step.status),
                  { 'animate-spin': step.status === 'running' },
                ]"
                aria-hidden="true"
              />
              <span class="step-execution-state">{{ executionLabel }}</span>
            </button>
            <button
              v-if="step.status === 'running' && canCancel"
              type="button"
              class="step-cancel"
              :aria-label="cancelling ? 'Cancelling flow' : 'Cancel running flow'"
              :title="cancelling ? 'Cancellation requested' : 'Cancel running flow'"
              :disabled="cancelling"
              @click.stop="emit('cancel')"
            >
              {{ cancelling ? '…' : '✕' }}
            </button>
          </div>
        </div>
      </header>

      <p
        v-if="step.status === 'failed'"
        class="step-failure"
        :title="step.failureMessage"
      >
        {{ step.failureMessage || 'See step log' }}
      </p>

      <button
        v-if="layoutAvailable"
        type="button"
        class="step-layout"
        :aria-label="
          macroPlacementSourceAvailable
            ? 'Place macros from preFloorplan layout'
            : `Open ${step.label} layout`
        "
        :title="layoutTitle"
        @click.stop="emit('layout', step)"
      >
        <img v-if="ownLayout?.url" :src="ownLayout.url" :alt="`${step.label} layout`" />
        <span v-else-if="ownLayout" class="step-layout-action">
          <i class="ri-cpu-line" aria-hidden="true" /> Open layout
        </span>
        <span v-else-if="macroPlacementSourceAvailable" class="step-layout-action">
          <i class="ri-drag-move-2-line" aria-hidden="true" /> Place macros
        </span>
      </button>

      <div class="step-telemetry">
        <dl class="step-metrics">
          <div>
            <dt class="sr-only">Time</dt>
            <dd :title="step.runtime ? `Runtime: ${step.runtime}` : 'Runtime'">
              <i class="ri-time-line" aria-hidden="true" />
              {{ step.runtime || '--' }}
            </dd>
          </div>
          <div class="step-peak-memory">
            <dt class="sr-only">Peak</dt>
            <dd title="Peak memory">
              <i class="ri-cpu-line" aria-hidden="true" />
              {{ formatPeakMemory(step.peakMemoryMb) }}
            </dd>
          </div>
        </dl>
        <div v-if="runtimeBarWidth" class="step-runtime-bar" aria-hidden="true">
          <div class="step-runtime-fill" :style="{ width: runtimeBarWidth }" />
        </div>
      </div>
    </div>

    <button
      type="button"
      class="step-checklist"
      :class="`check-${step.checkState}`"
      :title="`Checklist: ${checkStateLabel}`"
      :aria-label="`${step.label} checklist details: ${checkStateLabel}`"
      @click.stop="emit('checklist', step)"
    >
      <i :class="checkIcon" aria-hidden="true" />
      <span class="step-checklist-label">{{ checkStateLabel }}</span>
      <i class="ri-arrow-right-s-line step-checklist-chevron" aria-hidden="true" />
    </button>
  </article>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import {
  formatPeakMemory,
  statusIcon,
  statusLabel,
} from '@/components/workbench/flowStatus'
import type { DashboardFlowStep } from './flowDashboardData'
import type { FlowLineageState, FlowZoomTier } from './flowLineage'
import { isUsableLayoutThumbnail } from './layoutThumbnail'

const props = withDefaults(
  defineProps<{
    step: DashboardFlowStep
    waiting?: boolean
    canCancel?: boolean
    cancelling?: boolean
    zoomTier?: FlowZoomTier
    selected?: boolean
    lineageState?: FlowLineageState
    maxRuntimeSeconds?: number
    advisory?: boolean
  }>(),
  {
    zoomTier: 'detailed',
    selected: false,
    lineageState: 'none',
    advisory: false,
  },
)

const tool = computed(() => props.step.tool?.trim() || '')

const runtimeBarWidth = computed(() => {
  const runtime = props.step.runtimeSeconds
  const maxRuntime = props.maxRuntimeSeconds
  if (
    runtime == null ||
    maxRuntime == null ||
    !Number.isFinite(runtime) ||
    !Number.isFinite(maxRuntime) ||
    runtime <= 0 ||
    maxRuntime <= 0
  ) {
    return null
  }
  const percent = Math.max(4, Math.min(100, (runtime / maxRuntime) * 100))
  return `${Number(percent.toFixed(2))}%`
})

const checkStateLabel = computed(() => {
  switch (props.step.checkState) {
    case 'passed':
      return 'Passed'
    case 'warning':
      return 'Warning'
    case 'blocked':
      return 'Blocked'
    default:
      return 'No checks'
  }
})

const checkIcon = computed(() => {
  switch (props.step.checkState) {
    case 'passed':
      return 'ri-checkbox-circle-fill'
    case 'warning':
      return 'ri-error-warning-fill'
    case 'blocked':
      return 'ri-close-circle-fill'
    default:
      return 'ri-checkbox-blank-circle-line'
  }
})

const executionLabel = computed(() => {
  if (props.step.status !== 'queued') return statusLabel(props.step.status)
  return props.waiting ? 'Waiting' : 'Not started'
})

const emit = defineEmits<{
  select: [step: DashboardFlowStep]
  run: [step: DashboardFlowStep]
  cancel: []
  layout: [step: DashboardFlowStep]
  checklist: [step: DashboardFlowStep]
}>()

const ownLayout = computed(() =>
  isUsableLayoutThumbnail(props.step.thumbnail) ? props.step.thumbnail : null,
)
const macroPlacementSourceAvailable = computed(
  () => !ownLayout.value && Boolean(props.step.macroPlacementSource?.hasGeometry),
)
const layoutAvailable = computed(
  () => Boolean(ownLayout.value) || macroPlacementSourceAvailable.value,
)
const layoutTitle = computed(() => {
  if (macroPlacementSourceAvailable.value) {
    return 'Open the preFloorplan layout to place macros'
  }
  return props.step.thumbnail?.reason ?? `Open ${props.step.label} in Chip Viewer`
})
</script>

<style scoped>
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

.flow-step-card {
  --step-status-color: var(--text-secondary);
  --step-check-color: var(--text-secondary);
  --step-frame-color: var(--border-color);
  --step-rail-color: color-mix(in srgb, var(--text-secondary) 32%, var(--border-color));
  --step-port-color: color-mix(in srgb, var(--text-secondary) 45%, var(--border-color));
  --step-surface: var(--bg-primary);
  position: relative;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: var(--flow-step-width, 168px);
  height: var(--flow-step-height, 174px);
  border: 1px solid var(--step-frame-color);
  border-radius: 8px;
  background: var(--step-surface);
  color: var(--text-primary);
  font-size: 13px;
  cursor: pointer;
  contain: layout style;
  box-shadow: 0 1px 2px color-mix(in srgb, var(--text-primary) 5%, transparent);
  transition:
    background-color var(--motion-duration-instant) var(--motion-ease-standard),
    border-color var(--motion-duration-instant) var(--motion-ease-standard),
    box-shadow var(--motion-duration-instant) var(--motion-ease-standard),
    opacity var(--motion-duration-fast) var(--motion-ease-standard);
}

.flow-step-card:hover {
  border-color: color-mix(in srgb, var(--accent-color) 48%, var(--border-color));
  box-shadow: 0 4px 12px color-mix(in srgb, var(--text-primary) 9%, transparent);
}

.step-status-rail {
  position: absolute;
  inset: 0 0 auto;
  height: 3px;
  overflow: hidden;
  border-radius: 7px 7px 0 0;
  background: var(--step-rail-color);
  pointer-events: none;
}
.step-status-rail.is-skipped {
  background: repeating-linear-gradient(
    120deg,
    var(--step-rail-color) 0 3px,
    transparent 3px 6px
  );
}
.step-status-rail.is-running::after {
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, transparent, var(--bg-primary), transparent);
  content: '';
  opacity: 0.7;
  animation: step-rail-shimmer 1.6s linear infinite;
}
@keyframes step-rail-shimmer {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(100%);
  }
}

.step-port {
  position: absolute;
  top: 50%;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--step-port-color);
  box-shadow: 0 0 0 1.5px var(--step-surface);
  transform: translateY(-50%);
  pointer-events: none;
}
.step-port-in {
  left: -4px;
}
.step-port-out {
  right: -4px;
}

.step-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-height: 0;
  padding: 8px 8px 5px;
}

.step-header {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.step-title {
  width: 100%;
  overflow: hidden;
  padding: 0;
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 700;
  line-height: 1.18;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.step-subrow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-width: 0;
}

.step-tool-pill {
  min-width: 0;
  overflow: hidden;
  color: var(--text-secondary);
  font:
    500 12px/1.15 ui-monospace,
    monospace;
  opacity: 0.9;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.step-execution-actions {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 3px;
  margin-inline-start: auto;
}

.step-state {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--step-status-color) 14%, transparent);
  color: var(--step-status-color);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.15;
  white-space: nowrap;
}
.step-state:hover:not(:disabled) {
  background: color-mix(in srgb, var(--step-status-color) 20%, transparent);
}
.step-state:disabled {
  opacity: 1;
}
.step-execution-state {
  max-width: 82px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.step-cancel {
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--danger-color) 12%, transparent);
  color: var(--danger-color);
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
}
.step-cancel:hover:not(:disabled) {
  background: color-mix(in srgb, var(--danger-color) 22%, transparent);
}

.step-failure {
  flex: none;
  margin: 0;
  padding: 3px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--danger-color) 9%, transparent);
  color: var(--danger-color);
  font-size: 12px;
  line-height: 1.2;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.step-layout {
  display: inline-flex;
  flex: 1 1 0;
  align-self: center;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  max-width: 100%;
  overflow: hidden;
  border-radius: 5px;
  padding: 0;
  background: var(--step-surface);
  color: var(--text-secondary);
  font-size: 11px;
}
.step-layout:has(img) {
  aspect-ratio: 1 / 1;
}
.step-layout img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: var(--step-surface);
}
.step-layout-action {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 9px;
  border: 1px dashed var(--border-color);
  border-radius: 5px;
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
}
.step-layout:hover .step-layout-action {
  border-color: var(--accent-color);
  color: var(--accent-color);
}

.step-telemetry {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: auto;
}

.step-metrics {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  margin: 0;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.18;
}
.step-metrics > div {
  min-width: 0;
}
.step-metrics dd {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin: 0;
  color: color-mix(in srgb, var(--text-primary) 78%, var(--text-secondary));
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.step-metrics dd i {
  font-size: 12.5px;
  opacity: 0.78;
}

.flow-step-card:not(.has-layout) .step-telemetry {
  margin-block: auto 2px;
  gap: 8px;
}
.flow-step-card:not(.has-layout) .step-metrics {
  font-size: 13.5px;
}

.step-runtime-bar {
  height: 2.5px;
  overflow: hidden;
  border-radius: 99px;
  background: color-mix(in srgb, var(--text-secondary) 14%, transparent);
}
.step-runtime-fill {
  height: 100%;
  border-radius: inherit;
  background: color-mix(in srgb, var(--accent-color) 72%, var(--text-secondary));
}

.step-checklist {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  padding: 5px 8px;
  border-top: 1px solid
    color-mix(in srgb, var(--step-check-color) 20%, var(--border-color));
  border-radius: 0 0 7px 7px;
  background: color-mix(in srgb, var(--step-check-color) 8%, var(--step-surface));
  color: color-mix(in srgb, var(--text-primary) 82%, var(--text-secondary));
  font-size: 13px;
  font-weight: 600;
  line-height: 1.15;
  text-align: left;
  transition: background-color var(--motion-duration-instant) var(--motion-ease-standard);
}
.step-checklist:hover {
  background: color-mix(in srgb, var(--step-check-color) 12%, var(--step-surface));
  color: var(--text-primary);
}
.step-checklist i:first-child {
  color: var(--step-check-color);
  font-size: 14.5px;
}
.step-checklist-label {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.step-checklist-chevron {
  font-size: 12px;
  opacity: 0.5;
}
.step-checklist:hover .step-checklist-chevron {
  opacity: 1;
}

button {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
button:disabled {
  cursor: default;
  opacity: 0.6;
}
button:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: -2px;
}

/* Status palette */
.flow-step-card:is(
  [data-status='succeeded'],
  [data-status='running'],
  [data-status='warning'],
  [data-status='failed']
) {
  --step-rail-color: var(--step-status-color);
  --step-frame-color: color-mix(
    in srgb,
    var(--step-status-color) 36%,
    var(--border-color)
  );
  --step-surface: color-mix(in srgb, var(--step-status-color) 9%, var(--bg-primary));
}
.flow-step-card:is(
  [data-status='running'],
  [data-status='warning'],
  [data-status='failed']
) {
  --step-frame-color: color-mix(
    in srgb,
    var(--step-status-color) 42%,
    var(--border-color)
  );
  --step-surface: color-mix(in srgb, var(--step-status-color) 10%, var(--bg-primary));
}
.flow-step-card[data-status='succeeded'] {
  --step-status-color: var(--success-color);
}
.check-passed {
  --step-check-color: var(--success-color);
}
.flow-step-card[data-status='running'] {
  --step-status-color: var(--accent-color);
}
.flow-step-card[data-status='warning'] {
  --step-status-color: var(--warn-color);
}
.check-warning {
  --step-check-color: var(--warn-color);
}
.flow-step-card[data-status='failed'] {
  --step-status-color: var(--danger-color);
}
.check-blocked {
  --step-check-color: var(--danger-color);
}
.check-unavailable {
  --step-check-color: var(--text-secondary);
}
.flow-step-card[data-check-state='blocked']:where(
    :not([data-status='queued'], [data-status='running'], [data-status='skipped'])
  ) {
  --step-rail-color: var(--danger-color);
  --step-frame-color: color-mix(in srgb, var(--danger-color) 38%, var(--border-color));
  --step-surface: color-mix(in srgb, var(--danger-color) 4%, var(--bg-primary));
}
.is-category-checker.is-advisory {
  border-style: dashed;
}

/* Selection & Lineage */
.flow-step-card:is(
  .is-lineage-focus,
  .is-lineage-upstream,
  .is-lineage-downstream,
  .is-selected
) {
  --step-port-color: var(--accent-color);
}
.flow-step-card.is-lineage-upstream {
  border-color: color-mix(in srgb, var(--accent-color) 60%, var(--border-color));
}
.flow-step-card.is-lineage-downstream {
  border-color: color-mix(in srgb, var(--accent-color) 40%, var(--border-color));
}
.flow-step-card.is-lineage-focus,
.flow-step-card.is-selected {
  border-color: var(--accent-color);
  box-shadow:
    0 0 0 1px var(--accent-color),
    0 6px 18px color-mix(in srgb, var(--accent-color) 18%, transparent);
}
.is-lineage-dimmed {
  opacity: 0.5;
}
.is-selected.is-lineage-dimmed {
  opacity: 0.85;
}

@media (prefers-reduced-motion: reduce) {
  .flow-step-card,
  .step-checklist {
    transition: none;
  }
  .step-status-rail.is-running::after {
    animation: none;
    content: none;
  }
  .step-state .animate-spin {
    animation: none;
  }
}
</style>
