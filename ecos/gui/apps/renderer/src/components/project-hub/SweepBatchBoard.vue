<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { computed, ref, watchPostEffect } from 'vue'
import type { SweepBatchRecord } from '@ecos-studio/shared'
import { rollupSweepBatch, type SweepStatus, type SweepWorkspace } from './sweepPlanner'
import { useProjectHubI18n } from './projectHubI18n'
import { metricText } from './specContract'
import { useSweepQueueStore, type SweepConcurrency } from '@/stores/sweepQueueStore'

const props = defineProps<{
  batches: SweepBatchRecord[]
  workspaces: (SweepWorkspace & { workspacePath: string })[]
  projectRoot: string
  currentWorkspacePath: () => string | undefined
  protectedIds: Set<string>
  paretoIds: Set<string>
  disabled?: boolean
  focusedBatch?: string
}>()
const emit = defineEmits<{
  baseline: [id: string]
  compare: [source: string, id: string]
  open: [id: string]
}>()
const t = useProjectHubI18n()
const queue = useSweepQueueStore()
const concurrency = ref<Record<string, SweepConcurrency>>({})
const summaries = computed(() =>
  props.batches
    .slice()
    .reverse()
    .map((batch) => {
      const rollup = rollupSweepBatch(batch, props.workspaces, props.protectedIds)
      const tasks = queue.tasksForBatch(batch.id, props.projectRoot)
      const byId = new Map(tasks.map((task) => [task.workspaceId, task]))
      const variants = rollup.variants.map((variant) => {
        const task = byId.get(variant.id)
        const status =
          task?.status === 'pending' ? 'queued' : (task?.status ?? variant.status)
        const label: SweepStatus | 'cancelled' | 'done' =
          status === 'succeeded' ? 'done' : status
        return {
          ...variant,
          status,
          label,
          error: task?.error,
        }
      })
      const running = tasks.some(({ status }) => status === 'running')
      const queued = tasks.some(({ status }) => status === 'pending')
      const succeeded = variants.filter(({ status }) => status === 'succeeded').length
      const counts = {
        done: tasks.filter(({ status }) => status === 'succeeded').length,
        failed: tasks.filter(({ status }) => status === 'failed').length,
        cancelled: tasks.filter(({ status }) => status === 'cancelled').length,
      }
      const status: SweepStatus | 'cancelled' = running
        ? 'running'
        : queued
          ? 'queued'
          : variants.some((variant) => variant.status === 'failed')
            ? 'failed'
            : variants.length > 0 && succeeded === variants.length
              ? 'succeeded'
              : counts.cancelled
                ? 'cancelled'
                : rollup.status
      return {
        batch,
        best: rollup.best,
        status,
        active: running || queued,
        counts,
        total: tasks.length,
        pending: queue.pendingVariants(batch, props.workspaces).length,
        succeeded,
        variants,
      }
    }),
)
watchPostEffect(() => {
  const batch = props.batches.find(({ id }) => id === props.focusedBatch)
  if (batch)
    document
      .getElementById(`sweep-batch-${batch.id}`)
      ?.scrollIntoView?.({ block: 'start' })
})
const present = computed(() => new Set(props.workspaces.map(({ id }) => id)))
</script>

<template>
  <section v-if="summaries.length" class="hub-card tech-card">
    <h2>{{ t('sweepBatches') }}</h2>
    <details
      v-for="summary in summaries"
      :id="`sweep-batch-${summary.batch.id}`"
      :key="summary.batch.id"
      class="hub-batch"
      :class="{ 'hub-batch-focused': summary.batch.id === focusedBatch }"
      open
    >
      <summary>
        <span class="hub-batch-header">
          <strong class="font-mono-tech">{{ summary.batch.prefix }}</strong>
          <span class="hub-pill" :data-tone="summary.status">{{
            t(summary.status)
          }}</span>
          <span class="tabular-nums"
            >{{ summary.succeeded }}/{{ summary.variants.length }}</span
          >
        </span>
        <span class="hub-row hub-batch-toolbar">
          <button
            type="button"
            :disabled="disabled || summary.active || !summary.pending"
            @click.stop.prevent="
              queue.runBatch(
                summary.batch,
                projectRoot,
                workspaces,
                concurrency[summary.batch.id],
                currentWorkspacePath,
              )
            "
          >
            {{ t('runPending', { count: summary.pending }) }}
          </button>
          <select
            :value="concurrency[summary.batch.id] ?? 1"
            :aria-label="t('sweepConcurrency')"
            :disabled="disabled || summary.active"
            @click.stop
            @change="
              concurrency[summary.batch.id] =
                ($event.target as HTMLSelectElement).value === '2' ? 2 : 1
            "
          >
            <option value="1">1x</option>
            <option value="2">2x</option>
          </select>
          <button
            v-if="summary.active"
            type="button"
            @click.stop.prevent="queue.cancelBatch(summary.batch.id, projectRoot)"
          >
            {{ t('stopQueue') }}
          </button>
        </span>
      </summary>
      <p v-if="summary.total && !summary.active" class="hub-note" role="status">
        {{ t('sweepComplete', summary.counts) }}
      </p>
      <p class="hub-note">
        {{ summary.batch.summary }} · {{ t('from') }}
        {{ summary.batch.sourceWorkspaceId }} @ {{ stepTitleFor(summary.batch.fromStep) }}
      </p>
      <div
        v-for="variant in summary.variants"
        :key="variant.id"
        class="hub-row hub-between hub-batch-variant"
      >
        <div class="hub-row">
          <strong class="font-mono-tech">{{ variant.id }}</strong>
          <span class="hub-pill" :data-tone="variant.status" :title="variant.error">{{
            t(variant.label)
          }}</span>
          <span v-if="variant.qorScore != null" class="tabular-nums"
            >QoR {{ metricText(variant.qorScore) }}</span
          >
          <span
            v-if="variant.id === summary.best?.id"
            class="hub-pill"
            data-tone="pass"
            >{{ t('best') }}</span
          >
          <span v-if="paretoIds.has(variant.id)" class="hub-pill">{{ t('pareto') }}</span>
        </div>
        <div class="hub-row">
          <template v-if="variant.id === summary.best?.id">
            <button
              type="button"
              :disabled="disabled"
              @click="emit('baseline', variant.id)"
            >
              {{ t('setBaseline') }}
            </button>
            <button
              type="button"
              :disabled="!present.has(summary.batch.sourceWorkspaceId)"
              @click="emit('compare', summary.batch.sourceWorkspaceId, variant.id)"
            >
              {{ t('compareBest') }}
            </button>
          </template>
          <button
            v-if="present.has(variant.id)"
            type="button"
            @click="emit('open', variant.id)"
          >
            {{ t('open') }}
          </button>
        </div>
      </div>
    </details>
  </section>
</template>

<style scoped>
.hub-batch-focused {
  border-inline-start: 3px solid var(--accent-color);
  background: var(--accent-soft);
}
</style>
