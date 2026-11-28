<template>
  <article
    class="flow-step-card"
    :data-step="step.id"
    :data-status="step.status"
    :data-check-state="step.checkState"
    :data-stage="step.stage"
  >
    <header :title="step.label">{{ step.label }}</header>
    <div class="step-resources">
      <button
        type="button"
        class="step-state"
        :class="`is-${step.status}`"
        :title="`${executionLabel} — run ${step.label}`"
        :aria-label="`${executionLabel} — run ${step.label}`"
        :disabled="step.status === 'running'"
        @click="$emit('run', step)"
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
      <dl>
        <div>
          <dt>Time</dt>
          <dd>{{ step.runtime || '--' }}</dd>
        </div>
        <div>
          <dt>Peak</dt>
          <dd>{{ formatPeakMemory(step.peakMemoryMb) }}</dd>
        </div>
      </dl>
    </div>
    <p v-if="step.status === 'failed'" class="step-failure" :title="step.failureMessage">
      {{ step.failureMessage || 'See step log' }}
    </p>
    <button
      type="button"
      class="step-layout"
      :disabled="!layoutAvailable"
      :aria-label="
        macroPlacementSourceAvailable
          ? 'Place macros from preFloorplan layout'
          : `Open ${step.label} layout`
      "
      :title="layoutTitle"
      @click="$emit('layout', step)"
    >
      <img v-if="ownLayout" :src="ownLayout.url" :alt="`${step.label} layout`" />
      <span v-else-if="macroPlacementSourceAvailable"
        ><i class="ri-drag-move-2-line" aria-hidden="true" /> Place macros</span
      >
      <span v-else><i class="ri-image-2-line" aria-hidden="true" /> No layout</span>
    </button>
    <div class="step-checks">
      <span :class="`check-${step.checkState}`" :title="`Checklist: ${checkStateLabel}`">
        <i
          :class="
            step.checkState === 'passed'
              ? 'ri-checkbox-circle-fill'
              : step.checkState === 'blocked'
                ? 'ri-close-circle-fill'
                : 'ri-error-warning-line'
          "
          aria-hidden="true"
        />
        {{ checkStateLabel }}
      </span>
      <button
        type="button"
        :title="`${step.label} checklist details`"
        :aria-label="`${step.label} checklist details`"
        @click="$emit('checklist', step)"
      >
        Details
      </button>
    </div>
    <footer>
      <button
        type="button"
        :title="`${step.label} reports`"
        :aria-label="`${step.label} reports`"
        @click="$emit('reports', step)"
      >
        Reports
      </button>
      <button
        type="button"
        :title="`${step.label} log`"
        :aria-label="`${step.label} log`"
        @click="$emit('log', step)"
      >
        Log
      </button>
    </footer>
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
import { isUsableLayoutThumbnail } from './layoutThumbnail'

const props = defineProps<{ step: DashboardFlowStep; waiting?: boolean }>()
const checkStateLabel = computed(() => {
  switch (props.step.checkState) {
    case 'passed':
      return 'Passed'
    case 'warning':
      return 'Warning'
    case 'blocked':
      return 'Blocked'
    case 'unavailable':
      return 'No checks'
    default:
      return props.step.checkState
  }
})
const executionLabel = computed(() => {
  if (props.step.status !== 'queued') return statusLabel(props.step.status)
  return props.waiting ? 'Waiting' : 'Not started'
})
defineEmits<{
  run: [step: DashboardFlowStep]
  layout: [step: DashboardFlowStep]
  checklist: [step: DashboardFlowStep]
  reports: [step: DashboardFlowStep]
  log: [step: DashboardFlowStep]
}>()

const ownLayout = computed(() =>
  isUsableLayoutThumbnail(props.step.thumbnail) ? props.step.thumbnail : null,
)
const ownLayoutAvailable = computed(() => ownLayout.value !== null)
const macroPlacementSourceAvailable = computed(
  () =>
    !ownLayoutAvailable.value && isUsableLayoutThumbnail(props.step.macroPlacementSource),
)
const layoutAvailable = computed(
  () => ownLayoutAvailable.value || macroPlacementSourceAvailable.value,
)
const layoutTitle = computed(() => {
  if (macroPlacementSourceAvailable.value) {
    return 'Open the preFloorplan layout to place macros'
  }
  return props.step.thumbnail?.reason ?? `Open ${props.step.label} in Chip Viewer`
})
</script>

<style scoped>
.flow-step-card {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: var(--flow-step-width, 156px);
  height: var(--flow-step-height, 164px);
  overflow: hidden;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: color-mix(in srgb, var(--bg-secondary) 88%, var(--text-secondary));
  color: var(--text-primary);
  font-size: 12px;
  transition:
    background-color var(--motion-duration-instant) var(--motion-ease-standard),
    border-color var(--motion-duration-instant) var(--motion-ease-standard),
    transform var(--motion-duration-fast) var(--motion-ease-spring);
}
.flow-step-card:hover {
  transform: translateY(-2px);
}
header {
  flex: 0 0 24px;
  padding: 4px 7px;
  box-sizing: border-box;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 700;
}
.step-resources {
  display: grid;
  gap: 3px;
  padding-block: 2px 4px;
  padding-inline: 7px;
}
.step-state {
  display: inline-flex;
  align-items: center;
  justify-self: start;
  gap: 5px;
  min-block-size: 18px;
  padding: 0;
  font-size: 1rem;
  line-height: 1;
}
.step-execution-state {
  color: var(--text-primary);
  font-size: 0.6875rem;
  line-height: 1.2;
}
.step-failure {
  margin: 0 7px 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
}
button {
  border: 0;
  background: transparent;
  color: var(--accent-color);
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
dl {
  margin: 0;
  font-size: 0.6875rem;
  line-height: 1.25;
}
dl > div {
  display: flex;
  justify-content: space-between;
  gap: 4px;
}
dt {
  color: var(--text-secondary);
}
dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.step-layout {
  flex: 1;
  min-height: 0;
  border-block: 1px solid var(--border-color);
  padding: 0;
}
.step-layout img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.step-layout span {
  color: var(--text-secondary);
}
.step-checks,
footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 4px;
  padding: 3px 7px;
}
footer {
  border-top: 1px solid var(--border-color);
}
footer button {
  flex: 1;
}
.is-succeeded,
.check-passed {
  color: var(--success-color, #22c55e);
}
.flow-step-card[data-status='succeeded'] {
  border-color: color-mix(
    in srgb,
    var(--success-color, #22c55e) 65%,
    var(--border-color)
  );
  background: color-mix(in srgb, var(--success-color, #22c55e) 13%, var(--bg-secondary));
  box-shadow: inset 0 3px 0 var(--success-color, #22c55e);
}
.is-failed,
.check-blocked {
  color: var(--error-color, #ef4444);
}
.flow-step-card[data-status='failed'] {
  border-color: color-mix(in srgb, var(--error-color, #ef4444) 65%, var(--border-color));
  background: color-mix(in srgb, var(--error-color, #ef4444) 13%, var(--bg-secondary));
  box-shadow: inset 0 3px 0 var(--error-color, #ef4444);
}
.flow-step-card[data-check-state='blocked']:where(
    :not([data-status='queued'], [data-status='skipped'])
  ) {
  border-color: color-mix(in srgb, var(--error-color, #ef4444) 65%, var(--border-color));
  background: color-mix(in srgb, var(--error-color, #ef4444) 13%, var(--bg-secondary));
  box-shadow: inset 0 3px 0 var(--error-color, #ef4444);
}
.is-running {
  color: var(--accent-color);
}
.flow-step-card[data-status='running'] {
  border-color: color-mix(in srgb, var(--accent-color) 70%, var(--border-color));
  background: color-mix(in srgb, var(--accent-color) 11%, var(--bg-secondary));
  box-shadow: inset 0 3px 0 var(--accent-color);
}
.is-warning,
.check-warning {
  color: var(--warning-color, #f59e0b);
}
.flow-step-card[data-status='warning'] {
  border-color: color-mix(
    in srgb,
    var(--warning-color, #f59e0b) 65%,
    var(--border-color)
  );
  background: color-mix(in srgb, var(--warning-color, #f59e0b) 13%, var(--bg-secondary));
  box-shadow: inset 0 3px 0 var(--warning-color, #f59e0b);
}
.is-queued,
.is-skipped,
.check-unavailable {
  color: var(--text-secondary);
}
</style>
