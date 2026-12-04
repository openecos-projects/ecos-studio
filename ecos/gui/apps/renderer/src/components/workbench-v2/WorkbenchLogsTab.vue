<script setup lang="ts">
import { computed, ref } from 'vue'
import type { EccRuntimeOperation } from '@ecos-studio/shared'
import BackendLiveLogDock from '@/components/workbench/BackendLiveLogDock.vue'
import { filterFlowLog, type FlowLogSeverity } from '@/components/workbench/flowLogFilter'
import { selectedFlowLogSegment } from '@/components/workbench/flowLogSelection'
import type { FlowLogViewProps } from '@/composables/useBackendFlowLogs'
import WorkbenchRunHistory from './WorkbenchRunHistory.vue'
import { extractLogSourceLinks, type LogSourceLocation } from './logSourceLinks'
import { useWorkbenchI18n } from './workbenchV2I18n'

const props = defineProps<{
  step?: string
  steps: string[]
  logView: FlowLogViewProps
  selectedRun?: EccRuntimeOperation
  historyLog: string
  logLoading: boolean
  runs: EccRuntimeOperation[]
}>()
const emit = defineEmits<{
  'select-step': [step: string]
  'open-source': [location: LogSourceLocation]
  log: [run: EccRuntimeOperation]
}>()
const { w } = useWorkbenchI18n()
const severity = ref<FlowLogSeverity>('all')
const filters = { all: 'all', errors: 'logErrors', warnings: 'logWarnings' } as const
const content = computed(() => {
  if (props.selectedRun) return props.historyLog
  const { segments, activeStepName, contentByKey } = props.logView
  const segment =
    selectedFlowLogSegment(segments, activeStepName) ??
    segments.find((item) => item.live) ??
    segments[0]
  return segment ? (contentByKey[`${segment.stepName}\u001f${segment.tool}`] ?? '') : ''
})
const filtered = computed(() =>
  filterFlowLog(content.value, {
    severity: severity.value,
    query: '',
    regex: false,
    collapseDividers: false,
  }),
)
const links = computed(() => extractLogSourceLinks(filtered.value.text))

function selectStep(event: Event) {
  emit('select-step', (event.target as HTMLSelectElement).value)
}
</script>

<template>
  <section class="workbench-body wb-stack full-logs" :aria-label="w('logs')">
    <div class="wb-row">
      <label class="wb-row">
        {{ w('logStep') }}
        <select class="wb-input" :value="step ?? ''" @change="selectStep">
          <option value="">{{ w('allLiveLogs') }}</option>
          <option v-for="item in steps" :key="item" :value="item">{{ item }}</option>
        </select>
      </label>
      <button v-if="selectedRun" class="wb-button" @click="emit('select-step', '')">
        {{ w('allLiveLogs') }}
      </button>
      <button
        v-for="(label, kind) in filters"
        :key="kind"
        class="wb-button"
        :aria-pressed="severity === kind"
        @click="severity = kind"
      >
        {{ w(label) }}
        <span v-if="kind === 'errors'">{{ filtered.stats.errorCount }}</span>
        <span v-if="kind === 'warnings'">{{ filtered.stats.warningCount }}</span>
      </button>
    </div>
    <div v-if="links.length" class="wb-row source-links">
      <span class="wb-muted">{{ w('foundInLog') }}</span>
      <button
        v-for="link in links"
        :key="`${link.file}:${link.line}`"
        class="wb-button font-mono-tech"
        @click="emit('open-source', link)"
      >
        {{ link.file }}:{{ link.line }} → {{ w('jumpToSource') }}
      </button>
    </div>
    <div v-if="selectedRun" class="tech-card wb-card">
      <p v-if="logLoading" role="status">{{ w('loadingRunLog') }}</p>
      <pre v-else class="wb-log font-mono-tech">{{ filtered.text || w('empty') }}</pre>
    </div>
    <BackendLiveLogDock
      v-else
      :key="step ?? 'live'"
      v-model:severity="severity"
      inline
      v-bind="logView"
    />
    <WorkbenchRunHistory
      :runs="runs"
      :current="selectedRun?.operationId"
      @log="emit('log', $event)"
    />
  </section>
</template>

<style scoped>
.source-links {
  max-height: 96px;
  overflow: auto;
}
.source-links button {
  min-width: 0;
  overflow-wrap: anywhere;
}
.full-logs :deep(.flow-log-panel:not(.is-collapsed)) {
  height: max(45vh, 330px);
}
.full-logs :deep(.wb-log) {
  max-height: 65vh;
}
</style>
