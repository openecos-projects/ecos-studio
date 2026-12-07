<template>
  <article
    v-if="inlineDetails"
    class="flow-step-card flow-step-card--compact"
    :class="{ 'is-selected': selected }"
    :data-step="step.id"
    :data-status="step.status"
    :data-check-state="step.checkState"
    role="button"
    tabindex="0"
    :aria-label="`${step.label} · ${statusLabel(step.status)}`"
    :aria-pressed="Boolean(selected)"
    @click="$emit('details', step)"
    @keydown.enter.prevent="$emit('details', step)"
    @keydown.space.prevent="$emit('details', step)"
  >
    <header :title="step.label">
      <span>{{ step.label }}</span>
      <span class="step-header-icons">
        <i
          v-if="showCheckIndicator"
          class="step-check-indicator step-check-dot"
          :class="
            step.checkState === 'blocked'
              ? 'ri-error-warning-fill check-blocked'
              : 'ri-alert-fill check-warning'
          "
          :title="t('flowStepChecklistState', { state: checkStateLabel })"
          aria-hidden="true"
        />
        <i
          :class="[
            statusIcon(step.status),
            `is-${step.status}`,
            { 'animate-spin': step.status === 'running' },
          ]"
          :title="statusLabel(step.status)"
          aria-hidden="true"
        />
      </span>
    </header>
    <div class="step-compact-body">
      <div class="step-visual">
        <div v-if="ownLayout?.url" class="step-thumb-frame">
          <img
            :src="ownLayout.url"
            :alt="t('flowStepLayoutImage', { step: step.label })"
          />
        </div>
        <div v-else class="step-visual-box">
          <template v-if="ownLayout">
            <i class="ri-cpu-line" aria-hidden="true" />
            <span>{{ label('Layout', '版图') }}</span>
          </template>
          <template v-else-if="macroPlacementSourceAvailable">
            <i class="ri-drag-move-2-line" aria-hidden="true" />
            <span>{{ t('flowStepPlaceMacros') }}</span>
          </template>
          <span
            v-else-if="sameFlowStepName(step.id, 'Synthesis')"
            class="step-visual-semantic"
          >
            <i class="ri-git-branch-line" aria-hidden="true" />
            <span>{{ label('RTL → Netlist', 'RTL → 网表') }}</span>
          </span>
          <span
            v-else-if="sameFlowStepName(step.id, 'Preplace')"
            class="step-visual-semantic"
          >
            <i class="ri-grid-line" aria-hidden="true" />
            <span>{{ label('Floorplan Prep', '布图规划准备') }}</span>
          </span>
          <i v-else class="step-visual-placeholder ri-cpu-line" aria-hidden="true" />
        </div>
      </div>
      <div class="step-status-bar">
        <div class="step-metric">
          <i class="ri-time-line" aria-hidden="true" />
          <span class="step-duration" :title="t('flowStepTime')">{{
            step.runtime || '--'
          }}</span>
        </div>
        <div class="step-metric">
          <i class="ri-database-2-line" aria-hidden="true" />
          <span class="step-memory" :title="t('flowStepPeak')">{{
            formatPeakMemory(step.peakMemoryMb)
          }}</span>
        </div>
      </div>
    </div>
    <div class="step-runtime-bar" aria-hidden="true">
      <span
        v-if="runtimeRatio && runtimeRatio > 0"
        :style="{ width: `${Math.round(runtimeRatio * 100)}%` }"
      />
    </div>
  </article>
  <article
    v-else
    class="flow-step-card"
    :data-step="step.id"
    :data-status="step.status"
    :data-check-state="step.checkState"
  >
    <header :title="step.label">{{ step.label }}</header>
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
import { sameFlowStepName } from '@/api/type'
import { isForkableFlowStep } from '@/composables/useStepForkAction'
import { useI18n } from '@/i18n'
import { useWorkbenchI18n } from '@/components/workbench-v2/workbenchV2I18n'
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
  selected?: boolean
  configurable?: boolean
  runtimeRatio?: number
}>()
const { t } = useI18n()
const { label } = useWorkbenchI18n()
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
const showCheckIndicator = computed(
  () =>
    props.step.status !== 'queued' &&
    props.step.status !== 'skipped' &&
    (props.step.checkState === 'warning' || props.step.checkState === 'blocked'),
)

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
.flow-step-card {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  width: var(--flow-step-width, 156px);
  height: var(--flow-step-height, 164px);
  overflow: hidden;
  border-top: 2px solid var(--step-tone, var(--border-color));
  font-size: 12px;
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
.flow-step-card--compact {
  width: var(--flow-step-width, 172px);
  height: var(--flow-step-height, 108px);
  cursor: pointer;
  user-select: none;
  border: 1px solid var(--compact-border, var(--border-color));
  border-radius: 8px;
  background: var(--bg-secondary);
  transition:
    border-color 120ms ease,
    box-shadow 120ms ease;
}
.flow-step-card--compact:where([data-status='running']) {
  --compact-border: var(--accent-color);
}
.flow-step-card--compact:where(
  [data-status='warning'],
  [data-check-state='warning']:not([data-status='queued'], [data-status='skipped'])
) {
  --compact-border: color-mix(
    in srgb,
    var(--warning-color, #f59e0b) 55%,
    var(--border-color)
  );
  --runtime-tone: var(--warning-color, #f59e0b);
}
.flow-step-card--compact:where(
  [data-status='failed'],
  [data-check-state='blocked']:not([data-status='queued'], [data-status='skipped'])
) {
  --compact-border: color-mix(in srgb, var(--error-color) 65%, var(--border-color));
  --runtime-tone: var(--error-color);
}
.flow-step-card--compact:hover {
  border-color: color-mix(in srgb, var(--accent-color) 55%, var(--border-color));
}
.flow-step-card--compact.is-selected {
  border-color: var(--accent-color);
  box-shadow:
    0 0 0 1px var(--accent-color),
    0 4px 12px rgba(0, 0, 0, 0.14);
}
.flow-step-card--compact:focus-visible {
  outline: 1px solid var(--accent-color);
  outline-offset: -3px;
}
.flow-step-card--compact header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  padding-block: 2px;
}
.flow-step-card--compact header > span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
}
.step-header-icons {
  display: flex;
  flex: none;
  align-items: center;
  gap: 5px;
}
.step-check-indicator {
  font-size: 12px;
}
.step-compact-body {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: 1;
  min-height: 0;
  padding: 3px 8px 6px;
}
.step-visual {
  flex: 0 0 68px;
  width: 68px;
  height: 68px;
  aspect-ratio: 1 / 1;
}
.step-thumb-frame {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  aspect-ratio: 1 / 1;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--border-subtle) 85%, transparent);
  border-radius: 5px;
  background: var(--bg-primary);
}
.step-thumb-frame img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  transform: scale(1.13);
}
.step-visual-box {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  width: 100%;
  height: 100%;
  padding: 4px;
  border: 1px solid color-mix(in srgb, var(--border-subtle) 80%, transparent);
  border-radius: 5px;
  background: var(--bg-primary);
  color: var(--text-secondary);
  text-align: center;
  font-size: 9px;
  line-height: 1.2;
}
.step-visual-semantic {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
}
.step-visual-box i {
  font-size: 14px;
  line-height: 1;
}
.step-visual-placeholder {
  opacity: 0.55;
}
.step-status-bar {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 8px;
  padding: 0;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.step-metric {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 11px;
  line-height: 1.2;
}
.step-metric i {
  font-size: 11px;
  color: var(--text-secondary);
  opacity: 0.75;
  flex: none;
}
.step-duration,
.step-memory {
  overflow: hidden;
  text-overflow: ellipsis;
}
.step-duration {
  color: var(--text-primary);
  font-weight: 550;
}
.step-memory {
  color: var(--text-secondary);
}
.step-runtime-bar {
  flex: 0 0 2px;
  background: var(--bg-primary);
}
.step-runtime-bar span {
  display: block;
  height: 100%;
  background: color-mix(
    in srgb,
    var(--runtime-tone, var(--accent-color)) 55%,
    transparent
  );
}
@media (prefers-reduced-motion: reduce) {
  .flow-step-card--compact {
    transition: none;
  }
  .flow-step-card--compact .animate-spin {
    animation: none;
  }
}
.is-succeeded,
.check-passed {
  color: var(--success-color, #22c55e);
}
.flow-step-card[data-status='succeeded'] {
  --step-tone: var(--success-color);
}
.is-failed,
.check-blocked {
  color: var(--error-color);
}
.flow-step-card[data-status='failed'],
.flow-step-card[data-check-state='blocked']:where(
    :not([data-status='queued'], [data-status='skipped'])
  ) {
  --step-tone: var(--error-color);
}
.is-running {
  color: var(--accent-ink);
}
.flow-step-card[data-status='running'] {
  --step-tone: var(--accent-color);
}
.is-warning,
.check-warning {
  color: var(--warning-color);
}
.flow-step-card[data-status='warning'] {
  --step-tone: var(--warning-color);
}
.is-queued,
.is-skipped,
.check-unavailable {
  color: var(--text-secondary);
}
</style>
