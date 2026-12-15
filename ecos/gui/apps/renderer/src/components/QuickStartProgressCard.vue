<template>
  <section class="quick-start-progress" :aria-label="t('quickStartProgress')">
    <ol class="quick-start-progress__steps">
      <li v-for="[id, label] in workflowSteps" :key="id" :data-status="status(id)">
        <i
          :class="icons[status(id)]"
          :aria-label="t(statusLabels[status(id)])"
          role="img"
        />
        {{ t(label) }}
      </li>
    </ol>
    <p v-if="narration" class="quick-start-progress__narration" role="status">
      {{ narration }}
    </p>
    <p v-if="stopError" role="alert">{{ stopError }}</p>
    <button
      type="button"
      class="quick-start-stop"
      :disabled="stopping"
      @click="$emit('stop')"
    >
      <i
        :class="stopping ? 'ri-loader-4-line animate-spin' : 'ri-stop-fill'"
        aria-hidden="true"
      />
      <span>{{ t(stopping ? 'quickStartStopping' : 'quickStartStop') }}</span>
    </button>
  </section>
</template>

<script setup lang="ts">
import { useI18n, type MessageKey } from '@/i18n'
import type { QuickStartWorkflowEvent } from '@/composables/quickStartWorkflow'

type Status = QuickStartWorkflowEvent['status']

const props = defineProps<{
  steps: Partial<Record<string, Status>>
  narration: string
  stopping?: boolean
  stopError?: string
}>()
defineEmits<{ stop: [] }>()
const { t } = useI18n()

const workflowSteps = [
  ['preflight', 'quickStartProgressPreflight'],
  ['create-project', 'quickStartProgressProject'],
  ['workspace-setup', 'quickStartProgressWorkspace'],
  ['handoff', 'quickStartProgressHandoff'],
  ['run-flow', 'quickStartProgressFlow'],
] as const

const icons: Record<Status, string> = {
  pending: 'ri-circle-line',
  running: 'ri-loader-4-line',
  completed: 'ri-checkbox-circle-line',
  failed: 'ri-error-warning-line',
}
const statusLabels: Record<Status, MessageKey> = {
  pending: 'quickStartStatusPending',
  running: 'quickStartStatusRunning',
  completed: 'quickStartStatusCompleted',
  failed: 'quickStartStatusFailed',
}

function status(id: string): Status {
  return props.steps[id] ?? 'pending'
}
</script>

<style scoped>
.quick-start-progress {
  margin: 0.5rem 0.75rem;
  padding: 0.6rem;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-secondary);
  font-size: 0.75rem;
}

.quick-start-progress__steps {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem 0.65rem;
  margin: 0;
  padding: 0;
  list-style: none;
  color: var(--text-secondary);
}

[data-status='running'] {
  color: var(--accent-color);
}
[data-status='completed'] {
  color: var(--success-color, #27945c);
}
[data-status='failed'] {
  color: var(--danger-color);
}

.quick-start-progress__narration {
  margin-block: 0.4rem;
}

.quick-start-stop {
  color: var(--danger-color);
  cursor: pointer;
}
</style>
