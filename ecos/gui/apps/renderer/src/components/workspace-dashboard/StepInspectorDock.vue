<template>
  <section class="step-inspector" aria-label="Step inspector">
    <header class="inspector-header">
      <div class="inspector-step">
        <h2>{{ step.label }}</h2>
        <span class="step-status" :class="`is-${step.status}`">
          <i :class="statusIcon(step.status)" aria-hidden="true" />
          {{ statusLabel(step.status) }}
        </span>
        <dl>
          <div>
            <dt>Time</dt>
            <dd>{{ step.runtime || '--' }}</dd>
          </div>
          <div>
            <dt>Peak</dt>
            <dd>{{ formatPeakMemory(step.peakMemoryMb) }}</dd>
          </div>
        </dl>
      </div>
      <div class="inspector-actions">
        <button
          type="button"
          class="run-button"
          :disabled="runDisabled"
          @click="emit('run-step', step)"
        >
          <i class="ri-play-fill" aria-hidden="true" /> Run
        </button>
        <button
          type="button"
          :disabled="runDisabled"
          @click="emit('run-from-step', step)"
        >
          Run from here
        </button>
        <button
          v-if="step.status === 'running' && canCancel"
          type="button"
          :disabled="cancelling"
          @click="emit('cancel-run')"
        >
          {{ cancelling ? 'Cancelling…' : 'Cancel' }}
        </button>
        <button
          v-if="step.isLayoutStep"
          type="button"
          :disabled="!layoutAvailable"
          @click="emit('open-layout', step)"
        >
          Chip Viewer
        </button>
        <button type="button" @click="askAgent">Ask Agent</button>
        <button
          type="button"
          class="inspector-close"
          aria-label="Close step inspector"
          aria-keyshortcuts="Escape"
          title="Close step inspector (Esc)"
          @click="emit('close')"
        >
          <i class="ri-close-line" aria-hidden="true" />
        </button>
      </div>
    </header>

    <Tabs v-model:value="activeTab" class="inspector-tabs" scrollable>
      <TabList aria-label="Step inspector tabs">
        <Tab
          v-for="(tab, index) in STEP_INSPECTOR_TABS"
          :key="tab.id"
          :value="tab.id"
          :title="`${tab.label} (${index + 1})`"
          :aria-keyshortcuts="String(index + 1)"
        >
          {{ tab.label }}
          <span
            v-if="tab.id === 'checklist' && acknowledgedCount"
            class="acknowledged-count"
            :title="`${acknowledgedCount} advisory findings acknowledged locally`"
          >
            · {{ acknowledgedCount }} acknowledged
          </span>
        </Tab>
      </TabList>
      <TabPanels class="inspector-panels">
        <TabPanel value="overview">
          <StepInspectorOverview
            v-if="activeTab === 'overview'"
            :detail="detail"
            :failure-message="step.failureMessage ?? detail?.step.failureMessage"
            :loading="loading"
            :error="detailError"
          />
        </TabPanel>
        <TabPanel value="checklist">
          <StepInspectorChecklist
            v-if="activeTab === 'checklist'"
            :key="identity"
            :findings="step.checklist"
            :workspace-path="workspacePath"
            :workspace-revision="revision"
            :step-id="step.id"
            :blocked="
              step.checkState === 'blocked' ||
              step.checklist.some((finding) => finding.blocked)
            "
            :run-disabled="runDisabled"
            @retry="emit('run-step', step)"
            @resume="emit('run-from-step', step)"
            @open-evidence-path="openEvidencePath"
          />
        </TabPanel>
        <TabPanel value="config">
          <StepInspectorConfig
            v-if="visitedConfigIdentity === identity"
            :key="identity"
            :step-path="step.path"
          />
        </TabPanel>
        <TabPanel value="reports">
          <StepInspectorReports
            v-if="activeTab === 'reports'"
            :key="scope"
            :request="request"
            :artifacts="detail?.artifacts"
            :detail-loading="loading"
            :step-id="step.id"
            :preferred-path="preferredReportPath"
          />
        </TabPanel>
        <TabPanel value="log">
          <StepInspectorLog
            v-if="activeTab === 'log'"
            :key="identity"
            :step="step"
            :request="request"
            :artifacts="detail?.artifacts"
            :detail-loading="loading"
          />
        </TabPanel>
      </TabPanels>
    </Tabs>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Tabs from 'primevue/tabs'
import TabList from 'primevue/tablist'
import Tab from 'primevue/tab'
import TabPanels from 'primevue/tabpanels'
import TabPanel from 'primevue/tabpanel'
import {
  formatPeakMemory,
  statusIcon,
  statusLabel,
} from '@/components/workbench/flowStatus'
import { acknowledgedCountForStep, isAdvisoryFinding } from './advisoryAcknowledgements'
import { isUsableLayoutThumbnail } from './layoutThumbnail'
import type { DashboardFlowStep } from './flowDashboardData'
import { useStepInspectorDetail } from './useStepInspectorDetail'
import StepInspectorOverview from './StepInspectorOverview.vue'
import StepInspectorChecklist from './StepInspectorChecklist.vue'
import StepInspectorConfig from './StepInspectorConfig.vue'
import StepInspectorReports from './StepInspectorReports.vue'
import StepInspectorLog from './StepInspectorLog.vue'

import { STEP_INSPECTOR_TABS, type InspectorTab } from './stepInspectorTabs'

const props = defineProps<{
  step: DashboardFlowStep
  workspacePath: string
  workspaceRevision?: number
  canCancel?: boolean
  cancelling?: boolean
  runDisabled?: boolean
}>()
const activeTab = defineModel<InspectorTab>('activeTab', { default: 'overview' })
const preferredReportPath = ref<string | null>(null)
const emit = defineEmits<{
  close: []
  'run-step': [step: DashboardFlowStep]
  'run-from-step': [step: DashboardFlowStep]
  'cancel-run': []
  'open-layout': [step: DashboardFlowStep]
  'ask-agent': [payload: { step: DashboardFlowStep; failedChecklistItems: string[] }]
}>()

const { identity, scope, request, revision, read } = useStepInspectorDetail(
  () => ({
    stepId: props.step.id,
    workspacePath: props.workspacePath,
    workspaceRevision: props.workspaceRevision,
  }),
  () => ['overview', 'reports', 'log'].includes(activeTab.value),
)
const detail = computed(() =>
  read.value?.status === 'ready' ? read.value.data : undefined,
)

function openEvidencePath(rawPath: string): void {
  const normalized = rawPath.trim().replace(/\\/g, '/').toLowerCase()
  if (normalized.startsWith('home/') || normalized.includes('/home/')) return
  if (normalized.endsWith('.log')) {
    activeTab.value = 'log'
    return
  }
  if (
    normalized.endsWith('.rpt') ||
    normalized.endsWith('.txt') ||
    normalized.endsWith('.csv')
  ) {
    preferredReportPath.value = rawPath.trim()
    activeTab.value = 'reports'
  }
}
const detailError = computed(() =>
  read.value?.status === 'unavailable' ? read.value.message : undefined,
)
const loading = computed(() => !read.value || read.value.status === 'loading')
const visitedConfigIdentity = ref<string>()
watch(
  [activeTab, identity],
  ([tab, currentIdentity]) => {
    if (tab === 'config') visitedConfigIdentity.value = currentIdentity
  },
  { immediate: true },
)
const runDisabled = computed(() => props.runDisabled || props.step.status === 'running')
const layoutAvailable = computed(
  () =>
    isUsableLayoutThumbnail(props.step.thumbnail) ||
    isUsableLayoutThumbnail(props.step.macroPlacementSource),
)
const acknowledgedCount = computed(() =>
  acknowledgedCountForStep(
    {
      workspacePath: props.workspacePath,
      workspaceRevision: revision.value,
      stepId: props.step.id,
    },
    props.step.checklist.filter(isAdvisoryFinding).map((finding) => finding.id),
  ),
)

function askAgent(): void {
  const failedChecklistItems = props.step.checklist
    .filter(
      (finding) =>
        finding.blocked ||
        ['fail', 'failed'].includes(finding.state.trim().toLowerCase()) ||
        isAdvisoryFinding(finding),
    )
    .map((finding) => finding.id)
  emit('ask-agent', { step: props.step, failedChecklistItems })
}
</script>

<style scoped>
.step-inspector {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  color: var(--text-primary);
  background: var(--bg-primary);
  font-size: 12px;
}
.inspector-header,
.inspector-step,
.inspector-actions,
.step-status,
dl,
dl div {
  display: flex;
  gap: 6px;
  align-items: center;
}
.inspector-header,
.inspector-step,
.inspector-actions {
  flex-wrap: wrap;
}
.inspector-header {
  justify-content: space-between;
  border-bottom: 1px solid var(--border-color);
  padding: 6px 10px;
}
.inspector-step {
  gap: 6px 12px;
  min-width: 0;
}
h2 {
  margin: 0;
  font-size: 13px;
}
.step-status {
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 2px 5px;
  color: var(--text-secondary);
  white-space: nowrap;
}
.step-status.is-succeeded {
  color: var(--success-color, #15803d);
}
.step-status.is-failed {
  color: var(--error-color, #dc2626);
}
.step-status.is-warning {
  color: var(--warning-color, #b45309);
}
.step-status.is-running {
  color: var(--accent-color);
}
dl {
  flex-wrap: wrap;
  gap: 4px 12px;
  margin: 0;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
dd {
  margin: 0;
  color: var(--text-primary);
}
.inspector-actions button {
  padding: 4px 7px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-secondary);
  color: var(--text-primary);
}
.inspector-actions button:not(:disabled) {
  cursor: pointer;
}
.inspector-actions button:disabled {
  opacity: 0.55;
}
.inspector-actions button:hover:not(:disabled) {
  border-color: var(--accent-color);
}
.inspector-actions .run-button {
  background: var(--accent-color);
  border-color: var(--accent-color);
  color: #fff;
}
.inspector-actions .inspector-close {
  font-size: 15px;
  line-height: 16px;
}
.inspector-tabs,
.inspector-panels {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
.inspector-tabs {
  --p-tabs-tab-padding: 6px 10px;
  --p-tabs-tablist-background: var(--bg-primary);
  --p-tabs-tabpanel-background: var(--bg-primary);
  --p-tabs-tabpanel-color: var(--text-primary);
}
.inspector-tabs :deep(.p-tablist) {
  flex: 0 0 auto;
}
.inspector-panels {
  padding: 0;
  overflow: hidden;
}
.inspector-panels :deep(.p-tabpanel) {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.acknowledged-count {
  color: var(--text-secondary);
  font-size: 11px;
}
</style>
