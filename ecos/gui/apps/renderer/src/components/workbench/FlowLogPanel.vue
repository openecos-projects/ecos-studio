<template>
  <section
    class="flow-log-panel"
    :class="{ 'is-collapsed': !expanded }"
    :aria-label="t('flowLogStepLabel')"
  >
    <header>
      <div class="flow-log-title">
        <i class="ri-terminal-box-line" aria-hidden="true" />
        <strong :title="logTitle">{{ logTitle }}</strong>
      </div>
      <div class="flow-log-actions">
        <button
          type="button"
          :title="copyLabel"
          :aria-label="copyLabel"
          :disabled="!selectedContent"
          @click="copyLog"
        >
          <i :class="copied ? 'ri-check-line' : 'ri-file-copy-line'" aria-hidden="true" />
        </button>
        <button
          type="button"
          :title="t('flowLogOpen')"
          :aria-label="t('flowLogOpen')"
          v-if="!inline"
          :disabled="!selectedSegment"
          @click="dialogVisible = true"
        >
          <i class="ri-fullscreen-line" aria-hidden="true" />
        </button>
        <button
          type="button"
          :title="t(expanded ? 'flowLogCollapse' : 'flowLogExpand')"
          :aria-label="t(expanded ? 'flowLogCollapse' : 'flowLogExpand')"
          @click="expanded = !expanded"
        >
          <i
            :class="expanded ? 'ri-arrow-up-s-line' : 'ri-arrow-down-s-line'"
            aria-hidden="true"
          />
        </button>
      </div>
    </header>
    <div v-if="expanded" class="flow-log-panel-body monaco-widget-overflow-host">
      <div v-if="error" class="flow-log-message is-error">{{ error }}</div>
      <div
        v-else-if="selectedSegment"
        class="flow-log-viewer monaco-widget-overflow-host"
      >
        <FlowLogTools
          v-model="filter"
          :hide-severity="severity !== undefined"
          :result="filtered"
          :hints="hints"
          :step="selectedSegment.stepName"
          :workspace-path="workspacePath"
          :excerpt="diagnosticExcerpt"
          @jump="void jumpToError('panel')"
          @dismiss="dismissed.add($event)"
        />
        <div
          v-if="filterEmpty"
          class="flow-log-message flow-log-filter-empty"
          role="status"
        >
          <span>{{ t('flowLogNoMatches') }}</span>
          <button type="button" @click="clearFilter">
            {{ t('flowLogClearFilter') }}
          </button>
        </div>
        <FlowLogCodeViewer
          v-else
          ref="viewer"
          :channel-key="keyFor(selectedSegment)"
          :content="filtered.text"
          :live="Boolean(selectedSegment.live)"
          :loading="loading || Boolean(selectedSegment.contentLoading)"
          :missing="selectedSegment.missing"
        />
      </div>
      <div v-else class="flow-log-message">
        {{
          selectedNode
            ? t('flowLogUnavailable', { step: selectedNode.label })
            : t('flowLogWaiting')
        }}
      </div>
    </div>
  </section>

  <Dialog
    v-if="!inline"
    v-model:visible="dialogVisible"
    class="flow-log-dialog"
    modal
    maximizable
    :style="{ width: 'min(980px, calc(100vw - 32px))' }"
    :draggable="false"
  >
    <template #header>
      <div class="flow-log-dialog-header">
        <span class="flow-log-dialog-title">{{ logTitle }}</span>
        <div class="flow-log-actions">
          <button
            type="button"
            :title="copyLabel"
            :aria-label="copyLabel"
            :disabled="!selectedContent"
            @click="copyLog"
          >
            <i
              :class="copied ? 'ri-check-line' : 'ri-file-copy-line'"
              aria-hidden="true"
            />
          </button>
        </div>
      </div>
    </template>
    <div class="flow-log-dialog-content monaco-widget-overflow-host">
      <template v-if="dialogVisible && selectedSegment">
        <FlowLogTools
          v-model="filter"
          :result="filtered"
          :hints="hints"
          :step="selectedSegment.stepName"
          :workspace-path="workspacePath"
          :excerpt="diagnosticExcerpt"
          @jump="void jumpToError('dialog')"
          @diagnose="dialogVisible = false"
          @dismiss="dismissed.add($event)"
        />
        <div
          v-if="filterEmpty"
          class="flow-log-message flow-log-filter-empty"
          role="status"
        >
          <span>{{ t('flowLogNoMatches') }}</span>
          <button type="button" @click="clearFilter">
            {{ t('flowLogClearFilter') }}
          </button>
        </div>
        <FlowLogCodeViewer
          v-else
          ref="dialogViewer"
          :channel-key="`${keyFor(selectedSegment)}\u001fdialog`"
          :content="filtered.text"
          :live="Boolean(selectedSegment.live)"
          :loading="loading || Boolean(selectedSegment.contentLoading)"
          :missing="Boolean(selectedSegment.missing)"
          :aria-label="t('flowLogExpandedLabel')"
        />
      </template>
      <div v-else class="flow-log-message">{{ t('flowLogNoContent') }}</div>
    </div>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import Dialog from 'primevue/dialog'
import { useI18n } from '@/i18n'
import FlowLogCodeViewer from '@/components/FlowLogCodeViewer.vue'
import FlowLogTools from './FlowLogTools.vue'
import { filterFlowLog, type FlowLogFilter, type FlowLogSeverity } from './flowLogFilter'
import { detectFlowDiagnostics } from './flowDiagnostics'
import { copyFlowLogText } from '@/components/flowLogCopy'
import { matchingFlowLogSegments, selectedFlowLogSegment } from './flowLogSelection'
import { formatFlowLogTitle, formatLiveRuntime } from './flowLogTitle'
import type { FlowStatusNode } from './flowStatus'
import type { FlowLogSegment, FlowLogViewProps } from '@/composables/useBackendFlowLogs'

const props = defineProps<
  FlowLogViewProps & {
    selectedNode: FlowStatusNode | null
    selectedNodePinned?: boolean
    inline?: boolean
  }
>()

const { t } = useI18n()
const selectedKey = ref('')
const selectionPinned = ref(false)
const expanded = ref(true)
const dialogVisible = ref(false)
const copied = ref(false)
const copyLabel = computed(() => t(copied.value ? 'flowLogCopied' : 'flowLogCopy'))
const currentRuntimeSegment = computed(() => {
  const active = selectedFlowLogSegment(props.segments, props.activeStepName)
  if (active) return active
  return props.segments.find((segment) => segment.live) ?? null
})
const selectedSegment = computed(
  () => props.segments.find((segment) => keyFor(segment) === selectedKey.value) ?? null,
)
const selectedContent = computed(() =>
  selectedSegment.value ? (props.contentByKey[keyFor(selectedSegment.value)] ?? '') : '',
)
const filter = ref<FlowLogFilter>({
  severity: 'all',
  query: '',
  regex: false,
  collapseDividers: true,
})
const severity = defineModel<FlowLogSeverity>('severity')
watch(
  severity,
  (value) => {
    if (value !== undefined && value !== filter.value.severity)
      filter.value = { ...filter.value, severity: value }
  },
  { immediate: true },
)
watch(
  () => filter.value.severity,
  (value) => {
    if (severity.value !== undefined) severity.value = value
  },
)
const filtered = computed(() => filterFlowLog(selectedContent.value, filter.value))
const diagnosticExcerpt = computed(() => {
  const lines = selectedContent.value.split('\n')
  const start = Math.max(0, (filtered.value.stats.firstErrorLine ?? 1) - 3)
  return lines
    .slice(start, start + 8)
    .join('\n')
    .slice(0, 1800)
})
const filterEmpty = computed(
  () => filtered.value.stats.total > 0 && filtered.value.lineNumbers.length === 0,
)

function clearFilter(): void {
  filter.value = { severity: 'all', query: '', regex: false, collapseDividers: false }
}

const dismissed = ref(new Set<string>())
const diagnostics = computed(() => detectFlowDiagnostics(selectedContent.value))
const hints = computed(() =>
  diagnostics.value.filter((hint) => !dismissed.value.has(hint.id)),
)
const viewer = ref<InstanceType<typeof FlowLogCodeViewer> | null>(null)
const dialogViewer = ref<InstanceType<typeof FlowLogCodeViewer> | null>(null)
watch(selectedKey, () => dismissed.value.clear())

async function jumpToError(target: 'panel' | 'dialog'): Promise<void> {
  const line = filtered.value.stats.firstErrorLine
  if (line === null) return
  if (!filtered.value.lineNumbers.includes(line)) {
    filter.value = { ...filter.value, severity: 'all', query: '' }
    await nextTick()
  }
  const visibleLine = filtered.value.lineNumbers.indexOf(line) + 1
  const activeViewer = target === 'dialog' ? dialogViewer.value : viewer.value
  if (visibleLine > 0) activeViewer?.revealLine?.(visibleLine)
}
const liveClockTick = ref(0)
let liveClockTimer: ReturnType<typeof setInterval> | null = null
const titleSegment = computed(() => {
  const segment = selectedSegment.value
  if (!segment?.live || typeof segment.startedAtMs !== 'number') return segment
  void liveClockTick.value
  return { ...segment, runtime: formatLiveRuntime(Date.now() - segment.startedAtMs) }
})
const logTitle = computed(() =>
  formatFlowLogTitle(titleSegment.value, props.selectedNode, t),
)

function startLiveClock(): void {
  if (liveClockTimer) return
  refreshSelectedLiveLog()
  liveClockTimer = setInterval(() => {
    liveClockTick.value += 1
    refreshSelectedLiveLog()
  }, 1000)
}

function refreshSelectedLiveLog(): void {
  const segment = selectedSegment.value
  if (segment?.live) void props.ensureContent(segment)
}

function stopLiveClock(): void {
  if (!liveClockTimer) return
  clearInterval(liveClockTimer)
  liveClockTimer = null
}
let copiedTimer: ReturnType<typeof setTimeout> | null = null

function keyFor(segment: FlowLogSegment): string {
  return `${segment.stepName}\u001f${segment.tool}`
}

async function copyLog(): Promise<void> {
  if (!selectedContent.value) return
  const result = await copyFlowLogText(selectedContent.value)
  copied.value = result.ok
  if (copiedTimer) clearTimeout(copiedTimer)
  if (result.ok) {
    copiedTimer = setTimeout(() => {
      copied.value = false
      copiedTimer = null
    }, 1200)
  }
}

function followRuntimeSegment(): void {
  const segment = currentRuntimeSegment.value ?? props.segments[0]
  selectedKey.value = segment ? keyFor(segment) : ''
}

function selectSegmentForNode(): void {
  if (!props.selectedNodePinned) {
    selectionPinned.value = false
    followRuntimeSegment()
    return
  }

  const node = props.selectedNode
  if (!node) {
    selectionPinned.value = false
    followRuntimeSegment()
    return
  }

  selectionPinned.value = true
  const matchingSegments = matchingFlowLogSegments(props.segments, node.label)
  const segment = matchingSegments.find((item) => item.live) ?? matchingSegments[0]
  if (!segment) {
    selectedKey.value = ''
    return
  }
  selectedKey.value = keyFor(segment)
}

watch(
  () => [props.selectedNode?.id, props.selectedNodePinned] as const,
  () => selectSegmentForNode(),
  { immediate: true },
)

watch(
  () => [props.segments, props.executionActive, props.activeStepName] as const,
  ([segments]) => {
    if (selectionPinned.value) {
      if (!props.selectedNodePinned) {
        selectionPinned.value = false
      } else if (!segments.some((segment) => keyFor(segment) === selectedKey.value)) {
        selectSegmentForNode()
        return
      } else {
        return
      }
    }
    if (!segments.some((segment) => keyFor(segment) === selectedKey.value)) {
      followRuntimeSegment()
      return
    }
    followRuntimeSegment()
  },
  { deep: true, immediate: true },
)

watch(
  selectedSegment,
  (segment) => {
    if (segment && (!segment.live || expanded.value || dialogVisible.value)) {
      void props.ensureContent(segment)
    }
  },
  { immediate: true },
)

watch(
  () =>
    Boolean(
      selectedSegment.value?.live &&
      typeof selectedSegment.value.startedAtMs === 'number' &&
      (expanded.value || dialogVisible.value),
    ),
  (timing) => {
    if (timing) startLiveClock()
    else stopLiveClock()
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer)
  stopLiveClock()
})
</script>

<style scoped>
.flow-log-panel {
  border-bottom: 1px solid var(--border-color);
  background: var(--bg-primary);
  display: flex;
  flex: 0 1 min(20vh, 160px);
  flex-direction: column;
  min-height: 96px;
  min-width: 0;
}

.flow-log-panel.is-collapsed {
  flex-basis: 34px;
  min-height: 34px;
}

.flow-log-panel header,
.flow-log-title,
.flow-log-actions {
  align-items: center;
  display: flex;
}

.flow-log-panel header {
  border-bottom: 1px solid color-mix(in srgb, var(--border-color) 84%, transparent);
  gap: 8px;
  justify-content: space-between;
  min-height: 33px;
  padding: 0.3125rem 0.625rem;
  background: color-mix(in srgb, var(--bg-secondary) 62%, var(--bg-primary));
}

.flow-log-title {
  color: var(--text-primary);
  font-size: 0.6875rem;
  gap: 5px;
  min-width: 0;
}

.flow-log-title strong {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.flow-log-actions {
  flex: 0 0 auto;
  gap: 2px;
  min-width: 0;
}

.flow-log-actions button {
  align-items: center;
  background: transparent;
  border: 0;
  border-radius: 0.25rem;
  color: var(--text-secondary);
  cursor: pointer;
  display: inline-flex;
  height: 1.5rem;
  justify-content: center;
  padding: 0;
  width: 1.5rem;
  transition:
    background-color 160ms cubic-bezier(0.22, 1, 0.36, 1),
    color 160ms cubic-bezier(0.22, 1, 0.36, 1);
}

.flow-log-actions button:hover:not(:disabled) {
  background: color-mix(in srgb, var(--accent-color) 9%, var(--bg-primary));
  color: var(--accent-color);
}

.flow-log-actions button:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.flow-log-panel-body,
.flow-log-viewer {
  min-height: 0;
}

.flow-log-panel-body {
  display: flex;
  flex: 1;
  overflow: hidden;
}

.flow-log-viewer {
  display: flex;
  flex-direction: column;
  flex: 1;
  overflow: hidden;
}

.flow-log-message {
  align-items: center;
  color: var(--text-secondary);
  display: flex;
  flex: 1;
  font-size: 12px;
  justify-content: center;
  padding: 8px;
  text-align: center;
  user-select: text;
}

.flow-log-filter-empty {
  gap: 8px;
}

.flow-log-filter-empty button {
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  padding: 4px 8px;
  cursor: pointer;
}

.flow-log-message.is-error {
  color: var(--danger-color);
}

.flow-log-dialog-content {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  height: min(70vh, 760px);
  max-height: min(70vh, 760px);
  min-height: min(280px, 70vh);
  min-width: 0;
  overflow: hidden;
}

.flow-log-dialog-header {
  align-items: center;
  display: flex;
  flex: 1 1 auto;
  gap: 8px;
  min-width: 0;
}

.flow-log-dialog-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.flow-log-dialog-header .flow-log-actions {
  margin-left: auto;
}
</style>

<!-- Dialog teleports to body; keep maximize layout rules unscoped. -->
<style>
.flow-log-dialog.p-dialog-maximized {
  display: flex;
  flex-direction: column;
  height: 100vh;
  max-height: 100vh;
  width: 100vw;
}

.flow-log-dialog.p-dialog-maximized .p-dialog-content {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.flow-log-dialog.p-dialog-maximized .flow-log-dialog-content {
  flex: 1 1 auto;
  height: 100%;
  max-height: none;
}
</style>
