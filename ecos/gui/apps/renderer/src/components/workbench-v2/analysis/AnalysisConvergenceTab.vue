<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useAnalysisI18n } from './analysisI18n'
import { duration, memory, dash } from './analysisFormat'
import type { ConvergenceProps, ConvergenceEvents } from './analysisTypes'
import AnalysisSubTabs from './AnalysisSubTabs.vue'
import AnalysisKpiStrip from './AnalysisKpiStrip.vue'
import AnalysisEmptyState from './AnalysisEmptyState.vue'
import DatabaseTrends from './DatabaseTrends.vue'
import StepCompute from './StepCompute.vue'
const props = defineProps<ConvergenceProps>()
const emit = defineEmits<ConvergenceEvents>()
const { t, label } = useAnalysisI18n()
const sub = ref('db')
const hasDb = computed(
  () => props.dbTrends?.rows.some((row) => row.values.some((v) => v != null)) ?? false,
)
const hasCompute = computed(
  () =>
    props.stepResources?.steps.some(
      (s) => s.successful || s.runtimeSeconds != null || s.peakMemoryMb != null,
    ) ?? false,
)
watch(
  [hasDb, hasCompute],
  ([db, compute]) => (sub.value = !db && compute ? 'compute' : 'db'),
  { immediate: true },
)
const items = computed(() => {
  const m = props.stepResources
  const steps = m?.steps ?? props.dbTrends?.steps ?? []
  const slow = m?.steps[m.runtimeBottleneckIndex]
  const peak = m?.steps[m.memoryBottleneckIndex]
  return [
    {
      label: t('completed'),
      value:
        steps.filter((s) => s.successful && s.state !== 'skipped').length +
        ' / ' +
        steps.length,
    },
    { label: t('runtimeTotal'), value: duration(slow ? m?.totalRuntimeSeconds : null) },
    {
      label: t('peak'),
      value: memory(m?.peakMemoryMb),
      detail: peak ? label(peak.name) : dash,
    },
    {
      label: t('slow'),
      value: slow ? label(slow.name) : dash,
      detail: duration(slow?.runtimeSeconds),
    },
  ]
})
</script>
<template>
  <div class="ea-view">
    <AnalysisEmptyState
      v-if="!hasDb && !hasCompute"
      :step="t('synthesis') + ' → ' + t('routing')"
      :loading="loading"
      @go-flow="emit('go-flow')"
    />
    <template v-else>
      <AnalysisKpiStrip :items="items" />
      <header class="ea-toolbar">
        <AnalysisSubTabs
          v-model="sub"
          :options="(['db', 'compute'] as const).map((id) => ({ id, label: t(id) }))"
        />
        <button type="button" class="ea-btn" @click="emit('export-csv')">
          {{ t('csv') }}
        </button>
      </header>
      <DatabaseTrends
        v-if="sub === 'db' && hasDb && dbTrends"
        :model="dbTrends"
        :composition="instanceComposition"
      />
      <StepCompute
        v-else-if="sub === 'compute' && stepResources && hasCompute"
        :model="stepResources"
      />
      <AnalysisEmptyState
        v-else
        :step="t('synthesis') + ' → ' + t('routing')"
        @go-flow="emit('go-flow')"
      />
    </template>
  </div>
</template>
