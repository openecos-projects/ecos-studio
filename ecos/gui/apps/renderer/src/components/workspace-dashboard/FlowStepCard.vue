<template>
  <article
    class="flow-step-card"
    :class="{ 'flow-step-card--compact': inlineDetails }"
    :data-step="step.id"
    :data-status="step.status"
    :data-check-state="step.checkState"
  >
    <header :title="step.label">
      <button
        v-if="inlineDetails"
        class="step-title"
        type="button"
        @click="$emit('details', step)"
      >
        {{ step.label }}
      </button>
      <template v-else>{{ step.label }}</template>
    </header>
    <div class="step-resources">
      <button
        type="button"
        class="step-state"
        :class="`is-${step.status}`"
        :title="
          t('flowStepRunStatus', { status: statusLabel(step.status), step: step.label })
        "
        :aria-label="
          t('flowStepRunStatus', { status: statusLabel(step.status), step: step.label })
        "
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
      </button>
      <dl>
        <div>
          <dt>{{ t('flowStepTime') }}</dt>
          <dd>{{ step.runtime || '--' }}</dd>
        </div>
        <div>
          <dt>{{ t('flowStepPeak') }}</dt>
          <dd>{{ formatPeakMemory(step.peakMemoryMb) }}</dd>
        </div>
      </dl>
    </div>
    <button
      type="button"
      class="step-layout"
      :disabled="!layoutAvailable"
      :aria-label="
        macroPlacementSourceAvailable
          ? t('flowStepPlaceMacrosLabel')
          : t('flowStepOpenNamedLayout', { step: step.label })
      "
      :title="layoutTitle"
      @click="$emit('layout', step)"
    >
      <img
        v-if="ownLayout?.url"
        :src="ownLayout.url"
        :alt="t('flowStepLayoutImage', { step: step.label })"
      />
      <span v-else-if="ownLayout"
        ><i class="ri-cpu-line" aria-hidden="true" /> {{ t('flowStepOpenLayout') }}</span
      >
      <span v-else-if="macroPlacementSourceAvailable"
        ><i class="ri-drag-move-2-line" aria-hidden="true" />
        {{ t('flowStepPlaceMacros') }}</span
      >
      <span v-else
        ><i class="ri-image-2-line" aria-hidden="true" />
        {{ t('flowStepNoLayout') }}</span
      >
    </button>
    <div class="step-checks">
      <span
        :class="`check-${step.checkState}`"
        :title="t('flowStepChecklistState', { state: checkStateLabel })"
      >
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
        :aria-label="t('flowStepChecklistDetails', { step: step.label })"
        @click="$emit('checklist', step)"
      >
        {{ t('details') }}
      </button>
    </div>
    <footer>
      <button
        type="button"
        :aria-label="t('flowStepReportsLabel', { step: step.label })"
        @click="$emit('reports', step)"
      >
        {{ t('flowStepReports') }}
      </button>
      <button
        type="button"
        :aria-label="t('flowStepLogLabel', { step: step.label })"
        @click="$emit('log', step)"
      >
        {{ t('flowStepLog') }}
      </button>
      <button
        v-if="configurable"
        type="button"
        :aria-label="t('flowConfigureStep', { step: step.label })"
        :title="t('flowConfigureStep', { step: step.label })"
        @click="$emit('configure', step)"
      >
        <i class="ri-settings-3-line" aria-hidden="true" />
      </button>
      <button
        v-if="isForkableFlowStep(step)"
        type="button"
        :disabled="!hasNextStep || step.status !== 'succeeded'"
        :aria-label="t('flowForkStep', { step: step.label })"
        :title="t('flowForkStep', { step: step.label })"
        @click="$emit('fork', step)"
      >
        <i class="ri-git-branch-line" aria-hidden="true" />
      </button>
    </footer>
  </article>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { isForkableFlowStep } from '@/composables/useStepForkAction'
import { useI18n } from '@/i18n'
import {
  formatPeakMemory,
  statusIcon,
  statusLabel,
} from '@/components/workbench/flowStatus'
import type { DashboardFlowStep } from './flowDashboardData'
import { isUsableLayoutThumbnail } from './layoutThumbnail'

const props = defineProps<{
  step: DashboardFlowStep
  hasNextStep?: boolean
  inlineDetails?: boolean
  configurable?: boolean
}>()
const { t } = useI18n()
defineEmits<{
  details: [step: DashboardFlowStep]
  run: [step: DashboardFlowStep]
  layout: [step: DashboardFlowStep]
  checklist: [step: DashboardFlowStep]
  reports: [step: DashboardFlowStep]
  log: [step: DashboardFlowStep]
  configure: [step: DashboardFlowStep]
  fork: [step: DashboardFlowStep]
}>()

const checkLabels = {
  passed: 'flowStepCheckPassed',
  blocked: 'flowStepCheckBlocked',
  warning: 'flowStepCheckWarning',
  unavailable: 'flowStepCheckUnavailable',
} as const
const checkStateLabel = computed(() => t(checkLabels[props.step.checkState]))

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
    return t('flowStepPlaceMacrosTitle')
  }
  return (
    props.step.thumbnail?.reason ??
    t('flowStepOpenChipViewer', { step: props.step.label })
  )
})
</script>

<style scoped>
.step-title {
  color: inherit;
  text-align: start;
  width: 100%;
  cursor: pointer;
}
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
    background-color 160ms ease,
    border-color 160ms ease,
    box-shadow 160ms ease;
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
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 7px;
}
.step-state {
  font-size: 25px;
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
  flex: 1;
  margin: 0;
  min-width: 0;
}
dl > div {
  display: flex;
  justify-content: space-between;
  gap: 4px;
}
dt {
  font-size: 11px;
  color: var(--text-secondary);
}
dd {
  font-size: 11px;
  margin: 0;
  font-variant-numeric: tabular-nums;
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
.flow-step-card--compact header {
  flex-basis: 20px;
  padding-block: 2px;
}
.flow-step-card--compact :is(.step-resources, .step-checks, footer) {
  padding-block: 1px;
}
.flow-step-card--compact .step-state {
  font-size: 20px;
}
.flow-step-card--compact dl {
  line-height: 1.2;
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
