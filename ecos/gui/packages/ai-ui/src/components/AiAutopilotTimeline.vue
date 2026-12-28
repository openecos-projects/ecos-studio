<script setup lang="ts">
import { computed, ref, watch, watchEffect } from 'vue'
import {
  normalizeAutopilotStepToken,
  autopilotFlowStepState,
  resolveAutopilotDisplayStage,
  resolveAutopilotDisplayStatusLabel,
  autopilotStageLabel,
  computeAutopilotStageProgress,
  describePersistenceMode,
  isActiveAutopilotStatus,
  type AutopilotPersistenceMode,
  type AutopilotSessionRecord,
} from '@ecos/ai-core'
const props = defineProps<{
  session: AutopilotSessionRecord
  persistenceMode?: AutopilotPersistenceMode
  busy?: boolean
  broadcastDetail?: string
  activeStep?: string | null
  completedSteps?: number
  totalSteps?: number
  flowSteps?: ReadonlyArray<{ id: string; label?: string; state: string }>
}>()
defineEmits<{ cancel: [sessionId: string]; retry: [sessionId: string] }>()
const flowSteps = computed(() =>
  (props.flowSteps ?? []).map(({ id, label, state }) => ({
    stepId: id,
    name: label,
    state,
  })),
)
const steps = computed(() =>
  flowSteps.value.map((s) => ({ ...s, state: autopilotFlowStepState(s.state) })),
)
const step = computed(() => {
  const running = steps.value.find((s) => s.state === 'active')
  if (running) return { id: running.stepId, label: running.name || running.stepId }
  const token = normalizeAutopilotStepToken(props.activeStep)
  const match = token
    ? steps.value.find((s) =>
        [s.stepId, s.name].some((name) => normalizeAutopilotStepToken(name) === token),
      )
    : undefined
  if (match?.state === 'done') return { id: null, label: null }
  return {
    id: match?.stepId || props.activeStep,
    label: match?.name || match?.stepId || props.activeStep,
  }
})
const pills = computed(() =>
  steps.value.map((s) =>
    s.stepId === step.value.id && s.state === 'pending' ? { ...s, state: 'active' } : s,
  ),
)
const options = computed(() => ({
  activeStep: step.value.id,
  flowSteps: flowSteps.value,
}))
const stages = computed(() => computeAutopilotStageProgress(props.session, options.value))
const displayStage = computed(() =>
  resolveAutopilotDisplayStage(props.session, options.value),
)
const statusLabel = computed(() =>
  resolveAutopilotDisplayStatusLabel(props.session, displayStage.value),
)
const total = computed(() => props.totalSteps ?? steps.value.length)
const completed = computed(() =>
  Math.max(
    0,
    Math.min(
      total.value,
      props.completedSteps ?? steps.value.filter((s) => s.state === 'done').length,
    ),
  ),
)
const percent = computed(() =>
  total.value > 0 ? Math.round((100 * completed.value) / total.value) : 0,
)
const railClass = computed(() => ({
  sweep: !percent.value,
  striped: percent.value > 0 && percent.value < 100,
}))
const strip = ref<HTMLElement>()
function centerActiveStep() {
  const container = strip.value
  const pill = container?.querySelector<HTMLElement>('[data-state="active"]')
  if (container && pill)
    container.scrollLeft =
      pill.offsetLeft - (container.clientWidth - pill.offsetWidth) / 2
}
watch(
  strip,
  (container, _, cleanup) => {
    if (!container) return
    centerActiveStep()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(centerActiveStep)
    observer.observe(container)
    cleanup(() => observer.disconnect())
  },
  { flush: 'post' },
)
watch([() => step.value.id, () => steps.value.length], centerActiveStep, {
  flush: 'post',
})
const active = computed(() => isActiveAutopilotStatus(props.session.status))
const persistence = computed(
  () => props.persistenceMode && describePersistenceMode(props.persistenceMode),
)
const labels = {
  done: '已完成',
  active: '进行中',
  waiting: '已暂停',
  failed: '失败',
  pending: '待开始',
}
const log = computed(() =>
  [...props.session.timeline].sort(
    (a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp),
  ),
)
const paused = computed(
  () =>
    props.session.status === 'awaiting_decision' ||
    props.session.status === 'awaiting_credentials',
)
const broadcastTitle = computed(() => {
  if (props.broadcastDetail && active.value && !paused.value) {
    return props.session.repairRound > 0
      ? `实时播报 · 第 ${props.session.repairRound} 轮修复`
      : `${autopilotStageLabel(displayStage.value)} · 实时播报`
  }
  return log.value.at(-1)?.title || '实时播报'
})
const repairStatusLabels = {
  queued: '排队中',
  running: '进行中',
  succeeded: '已通过',
  failed: '未通过',
  cancelled: '已取消',
} as const
const repairStatusStates = {
  queued: 'pending',
  running: 'active',
  succeeded: 'done',
  failed: 'failed',
  cancelled: 'waiting',
} as const
const repairRounds = computed(() =>
  [...(props.session.repairHistory ?? [])].sort((a, b) => b.round - a.round),
)
const now = ref(Date.now())
const stepStarted = ref(now.value)
watch(
  [
    () => props.session.id,
    () => props.session.workspaceId,
    () => props.session.activeJobId,
    () => step.value.id,
    paused,
    active,
  ],
  () => {
    stepStarted.value = Date.now()
  },
)
const stepElapsed = computed(() => {
  const seconds = Math.max(0, Math.floor((now.value - stepStarted.value) / 1000))
  return [Math.floor(seconds / 60), seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
})
watchEffect((cleanup) => {
  if (!active.value || typeof window === 'undefined') return
  now.value = Date.now()
  const timer = setInterval(() => {
    now.value = Date.now()
  }, 1000)
  cleanup(() => clearInterval(timer))
})
const elapsed = computed(() => {
  const { createdAt, finishedAt, updatedAt } = props.session
  const end = active.value ? now.value : Date.parse(finishedAt ?? updatedAt)
  return Math.max(0, Math.floor((end - Date.parse(createdAt)) / 1000))
})
function duration(seconds: number) {
  if (!Number.isFinite(seconds)) return '—'
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}
</script>
<template>
  <section class="ecos-ai card" aria-label="自动托管进度">
    <header>
      <h3>自动托管</h3>
      <div class="row">
        <span
          v-if="persistence"
          class="pill"
          :title="persistence.detail"
          :data-state="persistence.survivesWindowClose ? undefined : 'warn'"
          >{{ persistence.label }}</span
        >
        <span
          class="pill"
          role="status"
          :data-state="stages.find((s) => s.stage === displayStage)?.status"
          >{{ statusLabel }}</span
        >
      </div>
    </header>
    <small v-if="persistence && !persistence.survivesWindowClose">{{
      persistence.detail
    }}</small>
    <ol class="stages">
      <li
        v-for="(item, i) in stages"
        :key="item.stage"
        :data-stage="item.stage"
        :data-state="item.status"
        :aria-current="item.stage === displayStage && active ? 'step' : undefined"
      >
        <span class="stage-state">
          <i v-if="item.status === 'active'" class="beacon" aria-hidden="true"></i>
          {{ String(i + 1).padStart(2, '0') }} ·
          {{ item.stateLabel ?? labels[item.status] }}
          <i v-if="item.status === 'active'" class="spinner" aria-hidden="true"></i>
        </span>
        <strong>{{ item.label }}</strong>
        <template v-if="item.status === 'active'">
          <span v-if="step.label" class="step-hint" :title="step.label">{{
            step.label
          }}</span>
          <span class="rail" :class="railClass" aria-hidden="true">
            <i :style="{ width: percent + '%' }"></i>
          </span>
        </template>
      </li>
    </ol>
    <div v-if="active && !paused" class="inset execution">
      <div class="row">
        <i class="beacon" aria-hidden="true"></i>
        <strong>{{ step.label || statusLabel }}</strong>
        <span class="wave" aria-hidden="true"><i></i><i></i><i></i></span>
        <small v-if="step.id" class="timer">本步已用 {{ stepElapsed }}</small>
        <small v-if="total > 0" class="count"
          >已完成 {{ completed }} / {{ total }} 步 ({{ percent }}%)</small
        >
      </div>
      <div
        class="rail"
        :class="railClass"
        role="progressbar"
        aria-label="ECC 步骤进度"
        :aria-valuenow="total > 0 ? percent : undefined"
      >
        <i :style="{ width: percent + '%' }"></i>
      </div>
      <ol v-if="steps.length" ref="strip" class="step-strip" aria-label="ECC 步骤">
        <li
          v-for="s in pills"
          :key="s.stepId"
          class="pill"
          :data-state="s.state"
          :aria-current="s.state === 'active' ? 'step' : undefined"
        >
          <span v-if="s.state === 'done'" aria-label="已完成">✓</span>
          <span v-if="s.state === 'failed'" aria-label="失败">!</span>
          {{ s.name || s.stepId }}
        </li>
      </ol>
    </div>
    <div class="row">
      <span>已用 {{ duration(elapsed) }} / {{ duration(session.budget.maxWallSec) }}</span
      ><small
        >修复 {{ session.repairRound }} / {{ session.budget.maxRepairRounds }} 轮</small
      >
    </div>
    <div class="inset" aria-live="polite" v-if="broadcastDetail || log.length">
      <strong>{{ broadcastTitle }}</strong>
      <p>{{ broadcastDetail || log.at(-1)?.detail }}</p>
    </div>
    <ul v-if="repairRounds.length" class="repair-rounds" aria-label="修复轮次">
      <li
        v-for="attempt in repairRounds"
        :key="attempt.round"
        :data-repair-round="attempt.round"
        :data-state="repairStatusStates[attempt.status]"
      >
        <span class="round-head">
          <strong>第 {{ attempt.round }} 轮修复</strong>
          <span class="pill" :data-state="repairStatusStates[attempt.status]">{{
            repairStatusLabels[attempt.status]
          }}</span>
        </span>
        <small>{{ attempt.actionSummary }}</small>
      </li>
    </ul>
    <p v-if="session.errorMessage" role="alert">{{ session.errorMessage }}</p>
    <details v-if="log.length">
      <summary>运行记录（{{ log.length }}）</summary>
      <ol class="events">
        <li v-for="entry in log" :key="entry.id">
          <small
            ><time :datetime="entry.timestamp">{{ entry.timestamp }}</time> ·
            {{ autopilotStageLabel(entry.stage) }}</small
          >
          <p>
            <strong :data-state="entry.level === 'error' ? 'fail' : entry.level">{{
              entry.title
            }}</strong>
            {{ entry.detail }}
          </p>
          <code v-for="(value, name) in entry.metrics" :key="name"
            >{{ name }} = {{ value ?? '—' }}
          </code>
        </li>
      </ol>
    </details>
    <footer v-if="session.status !== 'succeeded'">
      <button
        v-if="active"
        type="button"
        :disabled="busy"
        @click="$emit('cancel', session.id)"
      >
        取消托管
      </button>
      <button
        v-else
        type="button"
        class="primary"
        :disabled="busy"
        @click="$emit('retry', session.id)"
      >
        重试
      </button>
    </footer>
  </section>
</template>
<style scoped src="./card.css"></style>
<style scoped src="./status.css"></style>
<style scoped src="./monitor.css"></style>
<style scoped>
.card {
  container-type: inline-size;
}
.stages {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.5rem;
  list-style: none;
  padding: 0;
  margin: 0;
}
@container (min-width: 27rem) {
  .stages {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@container (min-width: 52rem) {
  .stages {
    grid-template-columns: repeat(6, minmax(0, 1fr));
  }
}
.stages li {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 0.25rem;
  padding: 0.5rem;
  border-top: 3px solid currentColor;
  background: var(--ecos-ai-surface-alt);
  border-radius: var(--ecos-ai-radius);
}
.stages span {
  font-size: 0.75rem;
}
[data-state='pending'] {
  color: var(--ecos-ai-text-muted);
  border-color: var(--ecos-ai-border);
}
[data-state='waiting'] {
  color: var(--ecos-ai-warn);
}
[data-state='done'],
[data-state='success'] {
  color: var(--ecos-ai-success);
}
[data-state='failed'] {
  color: var(--ecos-ai-danger);
}
.events {
  padding-inline-start: 1.5rem;
  max-height: 20rem;
  overflow: auto;
}
.events li + li {
  margin-top: 0.65rem;
}
.row {
  font-variant-numeric: tabular-nums;
}
.repair-rounds {
  list-style: none;
  padding: 0;
  margin: 0;
  display: grid;
  gap: 0.4rem;
}
.repair-rounds li {
  display: grid;
  gap: 0.2rem;
  padding: 0.45rem 0.65rem;
  border-radius: var(--ecos-ai-radius);
  background: var(--ecos-ai-surface-alt);
  border-left: 3px solid currentColor;
}
.round-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.repair-rounds small {
  color: var(--ecos-ai-text-muted);
  word-break: break-word;
}

.stage-state,
.wave {
  display: flex;
  align-items: center;
  gap: 0.35rem;
}
.stages li[data-state='active'],
.step-strip [data-state='active'] {
  background: color-mix(in srgb, var(--ecos-ai-accent) 8%, var(--ecos-ai-surface));
  border-color: currentColor;
  animation: breathe 2.5s ease-in-out infinite;
}
.stages li[data-state='active'] {
  position: relative;
  overflow: hidden;
  border-top: none;
  padding: calc(0.5rem + 3px) 0.5rem 0.65rem;
}
.stages li[data-state='active']::before {
  content: '';
  position: absolute;
  inset: 0 0 auto;
  height: 3px;
  background: linear-gradient(
    100deg,
    currentColor 25%,
    var(--ecos-ai-surface) 50%,
    currentColor 75%
  );
  background-size: 200% 100%;
  animation: flow 1.8s linear infinite;
}
.step-hint {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.beacon,
.spinner {
  flex: none;
  border-radius: 50%;
}
.beacon {
  width: 0.45rem;
  height: 0.45rem;
  background: currentColor;
  animation: pulse 1.6s ease-out infinite;
}
.spinner {
  width: 0.65rem;
  height: 0.65rem;
  border: 2px solid;
  border-right-color: transparent;
  animation: spin 1s linear infinite;
}
.execution .row {
  color: var(--ecos-ai-accent);
}
.count {
  margin-inline-start: auto;
}
.wave {
  gap: 2px;
}
.wave i {
  background: currentColor;
  width: 3px;
  height: 0.9rem;
  border-radius: 2px;
  animation: activity 0.9s ease-in-out infinite alternate;
}
.wave i:nth-child(2) {
  animation-delay: -0.6s;
}
.wave i:last-child {
  animation-delay: -1.2s;
}
.rail {
  display: block;
  height: 0.4rem;
  border-radius: 1rem;
  overflow: hidden;
  background: var(--ecos-ai-border);
  color: var(--ecos-ai-accent);
}
.stages .rail {
  position: absolute;
  inset: auto 0 0;
  height: 3px;
}
.rail i,
.sweep::before {
  display: block;
  height: 100%;
  background: currentColor;
  transition: width 0.4s ease-out;
}
.sweep::before {
  content: '';
  width: 40%;
  background: linear-gradient(90deg, transparent, currentColor, transparent);
  animation: sweep 1.8s ease-in-out infinite;
}
.striped i {
  background-image: linear-gradient(
    120deg,
    #ffffff40 25%,
    transparent 25% 50%,
    #ffffff40 50% 75%,
    transparent 75%
  );
  background-size: 20px 100%;
  animation: stripes 1s linear infinite;
}
.step-strip {
  position: relative;
  display: flex;
  gap: 0.4rem;
  overflow-x: auto;
  margin: 0;
  padding: 0.35rem;
  scrollbar-width: thin;
  white-space: nowrap;
}
@keyframes flow {
  to {
    background-position: -200% 0;
  }
}
@keyframes stripes {
  to {
    background-position: 20px 0;
  }
}
@keyframes sweep {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(250%);
  }
}
@keyframes spin {
  to {
    transform: rotate(1turn);
  }
}
@keyframes pulse {
  from {
    box-shadow: 0 0 0 0 currentColor;
  }
  to {
    box-shadow: 0 0 0 0.35rem transparent;
  }
}
@keyframes breathe {
  50% {
    box-shadow:
      0 0 0 1px currentColor,
      0 0 0.65rem color-mix(in srgb, currentColor 24%, transparent);
  }
}
@keyframes activity {
  from {
    transform: scaleY(0.3);
  }
  to {
    transform: scaleY(1);
  }
}
@media (prefers-reduced-motion: reduce) {
  .card *,
  .card *::before {
    animation: none !important;
    transition: none !important;
  }
  .sweep::before {
    width: 100%;
  }
}
</style>
