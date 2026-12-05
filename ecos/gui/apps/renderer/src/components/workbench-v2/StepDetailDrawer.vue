<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { FlowLogViewProps } from '@/composables/useBackendFlowLogs'
import { matchingFlowLogSegments } from '@/components/workbench/flowLogSelection'
import type { DashboardFlowStep } from '@/components/workspace-dashboard/flowDashboardData'
import { isUsableLayoutThumbnail } from '@/components/workspace-dashboard/layoutThumbnail'
import { useWorkbenchI18n } from './workbenchV2I18n'
import { relevantErrorLine } from './failureDiagnosis'
import { useWorkbenchStepMetrics } from './useWorkbenchStepMetrics'
import { copyText } from './workbenchExport'

export type StepRunAction = 'runOnly' | 'runFrom' | 'runTo' | 'force'
const props = defineProps<{
  step: DashboardFlowStep
  previous?: string
  next?: string
  busy: boolean
  forkable: boolean
  log: FlowLogViewProps
}>()
const emit = defineEmits<{
  close: []
  select: [id: string]
  run: [action: StepRunAction]
  fork: []
  params: []
  viewer: []
  logs: []
  analysis: []
}>()
const { w, label } = useWorkbenchI18n()
const metrics = useWorkbenchStepMetrics(() => props.step.id)
const root = ref<HTMLElement>()
const query = ref('')
const errorsOnly = ref(false)
const copyStatus = ref('')
const segment = computed(() => {
  const segments = matchingFlowLogSegments(props.log.segments, props.step.id)
  return segments.find((entry) => entry.live) ?? segments[0]
})
const text = computed(() => {
  const entry = segment.value
  if (!entry) return ''
  const raw = props.log.contentByKey[`${entry.stepName}\u001f${entry.tool}`] ?? ''
  const search = query.value.trim().toLowerCase()
  return raw
    .split('\n')
    .filter(
      (line) =>
        (!errorsOnly.value || relevantErrorLine.test(line)) &&
        line.toLowerCase().includes(search),
    )
    .slice(-180)
    .join('\n')
})
const layout = computed(
  () =>
    isUsableLayoutThumbnail(props.step.thumbnail) ||
    isUsableLayoutThumbnail(props.step.macroPlacementSource),
)
watch(
  segment,
  (entry) => {
    if (entry && !entry.live) void props.log.ensureContent(entry)
  },
  { immediate: true },
)
watch(
  () => props.step.id,
  () => {
    copyStatus.value = ''
  },
)
onMounted(() => root.value?.focus())
function select(id?: string) {
  if (id) emit('select', id)
}
function keys(event: KeyboardEvent) {
  if (
    event.target instanceof HTMLElement &&
    event.target.matches('input, textarea, select, [contenteditable]')
  )
    return
  if (event.key === 'Escape') emit('close')
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault()
    select(event.key === 'ArrowLeft' ? props.previous : props.next)
  }
}
async function copy() {
  copyStatus.value = w((await copyText(text.value)) ? 'copied' : 'copyFailed')
}
</script>

<template>
  <aside
    ref="root"
    class="drawer glass-popover glass-drawer wb-stack wb-card"
    tabindex="-1"
    :aria-label="step.label"
    @keydown="keys"
  >
    <header class="wb-row wb-divider">
      <h2>{{ step.label }}</h2>
      <span class="wb-pill">{{ step.status }}</span>
      <button class="wb-button dismiss" @click="emit('close')">{{ w('close') }}</button>
    </header>
    <div class="wb-row">
      <button class="wb-button" :disabled="!previous" @click="select(previous)">
        {{ w('prev') }}
      </button>
      <button class="wb-button" :disabled="!next" @click="select(next)">
        {{ w('next') }}
      </button>
    </div>
    <div class="wb-row">
      <button
        v-for="action in ['runOnly', 'runFrom', 'runTo', 'force'] as const"
        :key="action"
        class="wb-button"
        :disabled="busy"
        @click="emit('run', action)"
      >
        {{ w(action) }}
      </button>
      <button class="wb-button" :disabled="!forkable || busy" @click="emit('fork')">
        {{ w('forkStep') }}
      </button>
      <button class="wb-button" @click="emit('params')">{{ w('configure') }}</button>
      <button v-if="layout" class="wb-button" @click="emit('viewer')">
        {{ w('viewer') }}
      </button>
    </div>
    <div class="wb-row font-mono-tech tabular-nums">
      <span v-if="step.runtime" class="wb-pill"
        >{{ w('duration') }} {{ step.runtime }}</span
      >
      <span v-if="step.peakMemoryMb != null" class="wb-pill"
        >{{ step.peakMemoryMb }} MB</span
      >
      <span class="wb-pill">{{ w('checklist') }} · {{ step.checkState }}</span>
      <button class="wb-button" @click="emit('analysis')">{{ w('analysis') }}</button>
    </div>
    <dl v-if="metrics.length" class="wb-row font-mono-tech tabular-nums">
      <div
        v-for="metric in metrics"
        :key="`${metric.id}:${metric.corner}`"
        class="wb-pill"
      >
        <dt>{{ metric.display_name }}</dt>
        <dd>{{ Number(metric.value.toPrecision(5)) }} {{ metric.unit }}</dd>
      </div>
    </dl>
    <div class="wb-row">
      <select v-model="errorsOnly" :aria-label="w('logs')" class="wb-input">
        <option :value="false">{{ w('all') }}</option>
        <option :value="true">{{ w('errors') }}</option>
      </select>
      <input
        v-model="query"
        type="search"
        class="wb-input"
        :aria-label="w('keyword')"
        :placeholder="w('keyword')"
      />
      <button class="wb-button" :disabled="!text" @click="copy">{{ w('copy') }}</button>
      <button class="wb-button" @click="emit('logs')">
        {{ label('Open Full Log Tab', '打开完整日志页') }}
      </button>
      <span v-if="copyStatus" role="status">{{ copyStatus }}</span>
    </div>
    <pre v-if="text" class="wb-log font-mono-tech">{{ text }}</pre>
    <p v-else class="wb-muted">{{ w('empty') }}</p>
  </aside>
</template>
<style scoped>
.drawer {
  height: 100%;
  overflow: auto;
  border-inline-start-color: var(--glass-border);
}
.drawer header {
  padding-block-end: 8px;
}
.dismiss {
  margin-inline-start: auto;
}
</style>
