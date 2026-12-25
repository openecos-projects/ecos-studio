<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { formatLocale } from '@/i18n/messages'
import type { EccRuntimeOperation } from '@ecos-studio/shared'
import { useWorkbenchI18n } from './workbenchV2I18n'
defineProps<{
  runs: EccRuntimeOperation[]
  current?: string
  hideWhenEmpty?: boolean
}>()
const emit = defineEmits<{
  log: [operation: EccRuntimeOperation]
}>()
const { w, label } = useWorkbenchI18n()

function toEpochMs(value: number): number {
  return value > 0 && value < 1e12 ? value * 1000 : value
}

function durationSeconds(run: EccRuntimeOperation): string {
  const elapsed = toEpochMs(run.updatedAt) - toEpochMs(run.createdAt)
  return (Math.max(0, elapsed) / 1000).toFixed(1)
}
</script>
<template>
  <section
    v-if="!hideWhenEmpty || runs.length"
    class="tech-card wb-card wb-table-wrap"
    :aria-label="w('runs')"
  >
    <h3>{{ w('runs') }}</h3>
    <p v-if="!runs.length" class="wb-muted">{{ w('empty') }}</p>
    <table v-else class="wb-table tabular-nums">
      <thead>
        <tr>
          <th>{{ label('Started', '开始时间') }}</th>
          <th>{{ w('flow') }}</th>
          <th>{{ label('Status', '状态') }}</th>
          <th>{{ w('revision') }}</th>
          <th>{{ w('duration') }}</th>
          <th>{{ w('logs') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="run in runs" :key="run.operationId">
          <td>{{ new Date(toEpochMs(run.createdAt)).toLocaleString(formatLocale()) }}</td>
          <td>{{ stepTitleFor(run.currentStep || run.step || run.kind) }}</td>
          <td>{{ run.state }}</td>
          <td>{{ run.workspaceRevision ?? '—' }}</td>
          <td>{{ durationSeconds(run) }} s</td>
          <td>
            <button
              class="wb-button"
              :aria-pressed="current === run.operationId"
              @click="emit('log', run)"
            >
              {{ w('logs') }}
            </button>
          </td>
        </tr>
      </tbody>
    </table>
  </section>
</template>
