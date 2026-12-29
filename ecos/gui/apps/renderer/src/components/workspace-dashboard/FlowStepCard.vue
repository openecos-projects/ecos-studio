<template>
  <article
    v-if="inlineDetails"
    class="flow-step-card flow-step-card--compact"
    :class="{ 'is-selected': selected }"
    :data-step="step.id"
    :data-status="step.status"
    :data-diagnostic="diagnostic?.state"
    :data-check-state="step.checkState"
    role="button"
    tabindex="0"
    :aria-label="`${stepTitle} · ${badgeLabel || statusLabel(step.status)}`"
    :aria-pressed="Boolean(selected)"
    @click="$emit('details', step)"
    @keydown.enter.prevent="$emit('details', step)"
    @keydown.space.prevent="$emit('details', step)"
  >
    <header :title="stepTitle">
      <span>{{ stepTitle }}</span>
      <span class="step-header-icons">
        <span
          v-if="step.notices?.length"
          class="check-warning"
          tabindex="0"
          :aria-label="noticeText"
          :title="noticeText"
          >●</span
        >
        <i
          v-if="showCheckIndicator && (!diagnostic || diagnostic.state === 'preflight')"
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
          v-if="
            diagnostic?.state === 'preflight' &&
            step.status !== 'failed' &&
            step.checkState !== 'blocked'
          "
          class="ri-circle-fill check-warning preflight-dot"
          :title="badgeLabel"
          aria-hidden="true"
        />
        <span v-if="running" class="step-running-badge" aria-hidden="true">
          <i class="step-radar-dot" />{{ t('flowStepRunningBadge') }}
        </span>
        <i
          v-else-if="diagnostic && diagnostic.state !== 'preflight'"
          :class="badgeIcon"
          :title="badgeLabel"
          aria-hidden="true"
        />
        <i
          v-else
          :class="[statusIcon(step.status), `is-${step.status}`]"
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
            :alt="t('flowStepLayoutImage', { step: stepTitle })"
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
          <span v-else-if="semanticVisual" class="step-visual-semantic">
            <i :class="semanticVisual.icon" aria-hidden="true" />
            <span>{{ semanticVisual.text }}</span>
          </span>
          <i v-else class="step-visual-placeholder ri-cpu-line" aria-hidden="true" />
        </div>
        <span v-if="running" class="step-scanline" aria-hidden="true" />
      </div>
      <div class="step-status-bar">
        <div class="step-metric">
          <i class="ri-time-line" aria-hidden="true" />
          <span class="step-duration" :title="t('flowStepTime')">{{
            running ? liveElapsed || step.runtime || '00:00' : step.runtime || '--'
          }}</span>
        </div>
        <div class="step-metric">
          <i
            :class="stageHint ? 'ri-pulse-line' : 'ri-database-2-line'"
            aria-hidden="true"
          />
          <span class="step-memory" :title="stageHint || t('flowStepPeak')">{{
            stageHint || formatPeakMemory(step.peakMemoryMb)
          }}</span>
        </div>
      </div>
    </div>
    <div
      class="step-runtime-bar"
      :class="{ 'is-running': running, 'is-sweeping': running && !barRatio }"
      aria-hidden="true"
    >
      <span
        v-if="barRatio && barRatio > 0"
        :style="{ width: `${Math.round(barRatio * 100)}%` }"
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
    <header :title="stepTitle">{{ stepTitle }}</header>
    <div class="step-resources">
      <button
        type="button"
        class="step-state"
        :class="`is-${step.status}`"
        :title="
          t('flowStepRunStatus', { status: statusLabel(step.status), step: stepTitle })
        "
        :aria-label="
          t('flowStepRunStatus', { status: statusLabel(step.status), step: stepTitle })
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
          : t('flowStepOpenNamedLayout', { step: stepTitle })
      "
      :title="layoutTitle"
      @click="$emit('layout', step)"
    >
      <img
        v-if="ownLayout?.url"
        :src="ownLayout.url"
        :alt="t('flowStepLayoutImage', { step: stepTitle })"
      />
      <span v-else-if="layoutAvailable"
        ><i class="ri-cpu-line" aria-hidden="true" /> {{ t('chipViewerOpen') }}</span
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
        :aria-label="t('flowStepChecklistDetails', { step: stepTitle })"
        @click="$emit('checklist', step)"
      >
        {{ t('details') }}
      </button>
    </div>
    <footer>
      <button
        type="button"
        :aria-label="t('flowStepReportsLabel', { step: stepTitle })"
        @click="$emit('reports', step)"
      >
        {{ t('flowStepReports') }}
      </button>
      <button
        type="button"
        :aria-label="t('flowStepLogLabel', { step: stepTitle })"
        @click="$emit('log', step)"
      >
        {{ t('flowStepLog') }}
      </button>
      <button
        v-if="configurable"
        type="button"
        :aria-label="t('flowConfigureStep', { step: stepTitle })"
        :title="t('flowConfigureStep', { step: stepTitle })"
        @click="$emit('configure', step)"
      >
        <i class="ri-settings-3-line" aria-hidden="true" />
      </button>
      <button
        v-if="isForkableFlowStep(step)"
        type="button"
        :disabled="!hasNextStep || step.status !== 'succeeded'"
        :aria-label="t('flowForkStep', { step: stepTitle })"
        :title="t('flowForkStep', { step: stepTitle })"
        @click="$emit('fork', step)"
      >
        <i class="ri-git-branch-line" aria-hidden="true" />
      </button>
    </footer>
  </article>
</template>

<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import type { FlowDiagnosticBadge } from '../workbench-v2/flowDiagnostics'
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
  diagnostic?: FlowDiagnosticBadge
  selected?: boolean
  configurable?: boolean
  liveElapsed?: string
  liveStageHint?: string
  subflowRatio?: number
  runtimeRatio?: number
}>()
const { t } = useI18n()
const stepTitle = computed(() => stepTitleFor(props.step.label))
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

const noticeText = computed(() =>
  props.step.notices?.map((item) => item.message).join('\n'),
)
const badgeIcon = computed(
  () =>
    ({
      preflight: '',
      waiting: 'ri-time-line check-warning',
      blocked: 'ri-lock-line is-queued',
      failed: 'ri-close-circle-fill is-failed',
    })[props.diagnostic!.state],
)
const badgeLabel = computed(() => {
  if (props.diagnostic?.state === 'preflight')
    return label('Workspace readiness finding', '工作区就绪检查提示')
  if (props.diagnostic?.state === 'waiting')
    return label('Waiting for manual placement', '等待手动摆放')
  if (props.diagnostic?.state === 'blocked')
    return label('Blocked by ', '阻塞来源：') + props.diagnostic.cause
  return props.diagnostic ? statusLabel('failed') : ''
})
const semanticVisual = computed(() => {
  if (sameFlowStepName(props.step.id, 'Synthesis'))
    return { icon: 'ri-git-branch-line', text: label('RTL → Netlist', 'RTL → 网表') }
  if (sameFlowStepName(props.step.id, 'Preplace'))
    return { icon: 'ri-speed-up-line', text: label('Pre-Place Opt', '布局前优化') }
  if (sameFlowStepName(props.step.id, 'lec'))
    return { icon: 'ri-equal-line', text: label('Logic Equiv.', '逻辑等价性') }
  if (sameFlowStepName(props.step.id, 'EMIR'))
    return { icon: 'ri-flashlight-line', text: label('IR / EM', '压降 / 电迁移') }
  if (
    sameFlowStepName(props.step.id, 'Harden') ||
    sameFlowStepName(props.step.id, 'Signoff')
  )
    return { icon: 'ri-shield-check-line', text: label('GDS / Signoff', 'GDS / 签核') }
  return null
})

const running = computed(() => props.step.status === 'running')
const stageHint = computed(() =>
  running.value && !props.step.peakMemoryMb ? props.liveStageHint : undefined,
)
const barRatio = computed(() => {
  if (!running.value) return props.runtimeRatio
  const ratio = props.subflowRatio
  return ratio && ratio > 0 && ratio < 1 ? ratio : undefined
})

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
    props.step.status !== 'running' &&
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
    props.step.thumbnail?.reason ?? t('flowStepOpenChipViewer', { step: stepTitle.value })
  )
})
</script>

<style scoped>
.preflight-dot {
  font-size: 7px;
}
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
.flow-step-card[data-status='running'] {
  border-top-color: var(--accent-color);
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
@property --flow-beam-angle {
  syntax: '<angle>';
  inherits: false;
  initial-value: 0deg;
}
.flow-step-card--compact[data-status='running'] {
  z-index: 2;
  overflow: visible;
  border: 2px solid color-mix(in srgb, var(--accent-color) 52%, var(--border-color));
  background: color-mix(in srgb, var(--accent-color) 8%, var(--bg-secondary));
  animation: step-halo 2.2s ease-in-out infinite;
}
.flow-step-card--compact:not(.positioned-step) {
  position: relative;
}
.flow-step-card--compact.is-selected {
  z-index: 3;
}
.flow-step-card--compact[data-status='running'].is-selected {
  outline: 1px solid var(--accent-ink);
  outline-offset: 2px;
}
@supports (mask-composite: exclude) {
  .flow-step-card--compact[data-status='running']::before {
    content: '';
    position: absolute;
    inset: -2px;
    padding: 2px;
    border-radius: inherit;
    pointer-events: none;
    background: conic-gradient(
      from var(--flow-beam-angle),
      transparent 56%,
      var(--accent-color) 78%,
      color-mix(in srgb, var(--accent-ink) 35%, #ffffff) 92%,
      transparent
    );
    mask:
      linear-gradient(#fff 0 0) content-box,
      linear-gradient(#fff 0 0);
    mask-composite: exclude;
    animation: step-orbit 2.6s linear infinite;
  }
}
@keyframes step-orbit {
  to {
    --flow-beam-angle: 360deg;
  }
}
@keyframes step-halo {
  0%,
  100% {
    box-shadow: 0 0 7px color-mix(in srgb, var(--accent-color) 25%, transparent);
  }
  50% {
    box-shadow: 0 0 15px 2px color-mix(in srgb, var(--accent-color) 45%, transparent);
  }
}
.step-running-badge {
  display: inline-flex;
  align-items: center;
  flex: none;
  gap: 5px;
  padding: 1px 5px;
  border: 1px solid color-mix(in srgb, var(--accent-color) 55%, var(--border-subtle));
  border-radius: 10px;
  color: var(--accent-ink);
  background: color-mix(in srgb, var(--accent-color) 13%, var(--bg-secondary));
  font-size: 9px;
  font-weight: 750;
  line-height: 1.3;
  letter-spacing: 0.04em;
}
.step-radar-dot {
  position: relative;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent-color);
}
.step-radar-dot::after {
  position: absolute;
  inset: 0;
  content: '';
  border: 1px solid var(--accent-color);
  border-radius: inherit;
  animation: step-ping 1.6s cubic-bezier(0, 0, 0.2, 1) infinite;
}
@keyframes step-ping {
  to {
    transform: scale(2.4);
    opacity: 0;
  }
}
.step-visual {
  position: relative;
  overflow: hidden;
  border-radius: 5px;
}
[data-status='running'] :is(.step-visual-box, .step-thumb-frame) {
  border-color: color-mix(in srgb, var(--accent-color) 45%, var(--border-subtle));
}
.step-scanline {
  position: absolute;
  inset: auto 1px 100%;
  height: 18px;
  border-bottom: 1.5px solid var(--accent-color);
  background: linear-gradient(
    transparent,
    color-mix(in srgb, var(--accent-color) 20%, transparent)
  );
  box-shadow: 0 1px 4px color-mix(in srgb, var(--accent-color) 50%, transparent);
  pointer-events: none;
  animation: step-scan 2s ease-in-out infinite;
}
@keyframes step-scan {
  to {
    transform: translateY(88px);
  }
}
[data-status='running'] .step-duration {
  color: var(--accent-color);
}
.step-runtime-bar.is-running {
  position: relative;
  overflow: hidden;
  flex-basis: 3px;
  margin-inline: 3px;
  border-radius: 2px;
}
.step-runtime-bar.is-running span {
  position: relative;
  overflow: hidden;
  background: var(--accent-color);
}
.step-runtime-bar.is-sweeping::after,
.step-runtime-bar.is-running span::after {
  position: absolute;
  content: '';
  inset: 0 auto 0 0;
  width: 45%;
  background: linear-gradient(90deg, transparent, var(--accent-color), transparent);
  animation: step-bar-sweep 1.5s ease-in-out infinite;
}
.step-runtime-bar.is-running span::after {
  background: linear-gradient(90deg, transparent, var(--bg-secondary), transparent);
}
@keyframes step-bar-sweep {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(225%);
  }
}
@media (prefers-reduced-motion: reduce) {
  .flow-step-card--compact[data-status='running'] {
    border-color: var(--accent-color);
  }
  .flow-step-card--compact {
    transition: none;
  }
  .flow-step-card--compact[data-status='running'],
  .flow-step-card--compact[data-status='running']::before,
  .step-radar-dot::after,
  .step-scanline,
  .step-runtime-bar.is-sweeping::after,
  .step-runtime-bar.is-running span::after,
  .flow-step-card .animate-spin {
    animation: none;
  }
  .flow-step-card--compact[data-status='running']::before,
  .step-runtime-bar.is-running span::after,
  .step-runtime-bar.is-sweeping::after {
    display: none;
  }
  .step-runtime-bar.is-sweeping {
    background: var(--accent-color);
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
.flow-step-card--compact[data-diagnostic='blocked'] {
  --compact-border: var(--border-color);
  --runtime-tone: var(--text-secondary);
  --step-tone: var(--text-secondary);
}
.flow-step-card--compact[data-diagnostic='waiting'] {
  --compact-border: var(--warning-color);
  --runtime-tone: var(--warning-color);
  --step-tone: var(--warning-color);
}
.flow-step-card--compact[data-diagnostic='failed'] {
  --compact-border: var(--error-color);
  --runtime-tone: var(--error-color);
  --step-tone: var(--error-color);
}
</style>
