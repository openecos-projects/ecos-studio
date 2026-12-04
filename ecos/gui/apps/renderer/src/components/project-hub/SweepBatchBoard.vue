<script setup lang="ts">
import { computed, watchPostEffect } from 'vue'
import type { SweepBatchRecord } from '@ecos-studio/shared'
import { rollupSweepBatch, type SweepWorkspace } from './sweepPlanner'
import { useProjectHubI18n } from './projectHubI18n'
import { metricText } from './specContract'

const props = defineProps<{
  batches: SweepBatchRecord[]
  workspaces: SweepWorkspace[]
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
const summaries = computed(() =>
  props.batches
    .slice()
    .reverse()
    .map((batch) => ({
      batch,
      ...rollupSweepBatch(batch, props.workspaces, props.protectedIds),
    })),
)
watchPostEffect(() => {
  const target = summaries.value.find(({ batch }) => batch.id === props.focusedBatch)
  if (target)
    document
      .getElementById(`sweep-batch-${target.batch.id}`)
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
        <strong class="font-mono-tech">{{ summary.batch.prefix }}</strong>
        <span class="hub-pill" :data-tone="summary.status">{{ t(summary.status) }}</span>
        <span class="tabular-nums"
          >{{ summary.counts.succeeded }}/{{ summary.variants.length }}</span
        >
      </summary>
      <p class="hub-note">
        {{ summary.batch.summary }} · {{ t('from') }}
        {{ summary.batch.sourceWorkspaceId }} @ {{ summary.batch.fromStep }}
      </p>
      <div
        v-for="variant in summary.variants"
        :key="variant.id"
        class="hub-row hub-between hub-batch-variant"
      >
        <div class="hub-row">
          <strong class="font-mono-tech">{{ variant.id }}</strong>
          <span class="hub-pill" :data-tone="variant.status">{{
            t(variant.status)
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
