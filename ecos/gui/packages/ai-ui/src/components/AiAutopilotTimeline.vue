<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue'
import {
  autopilotStatusLabel,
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
}>()
defineEmits<{ cancel: [sessionId: string]; retry: [sessionId: string] }>()
const stages = computed(() => computeAutopilotStageProgress(props.session))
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
const now = ref(Date.now())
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
          :data-state="stages.find((s) => s.stage === session.currentStage)?.status"
          >{{ autopilotStatusLabel(session.status) }}</span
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
        :aria-current="item.stage === session.currentStage && active ? 'step' : undefined"
      >
        <span>{{ String(i + 1).padStart(2, '0') }} · {{ labels[item.status] }}</span
        ><strong>{{ item.label }}</strong>
      </li>
    </ol>
    <div class="row">
      <span>已用 {{ duration(elapsed) }} / {{ duration(session.budget.maxWallSec) }}</span
      ><small
        >修复 {{ session.repairRound }} / {{ session.budget.maxRepairRounds }} 轮</small
      >
    </div>
    <div class="inset" aria-live="polite" v-if="broadcastDetail || log.length">
      <strong>{{ log.at(-1)?.title || '实时播报' }}</strong>
      <p>{{ broadcastDetail || log.at(-1)?.detail }}</p>
    </div>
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
</style>
