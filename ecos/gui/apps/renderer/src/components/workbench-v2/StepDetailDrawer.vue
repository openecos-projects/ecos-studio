<script setup lang="ts">
import { missingMacroGds } from './signoffChecks'
import { routeEditLabel } from '@/components/drawingAreaChipViewer'
import { checklistProbe } from '../layoutProbe'
import ManualLayoutEdits from './ManualLayoutEdits.vue'
import LayoutInspectButton from '@/components/LayoutInspectButton.vue'
import { unplacedMacros } from '@/utils/evidenceBadges'
import { localizedStatus } from '@/i18n/statusLabel'
import { computed, onBeforeUnmount, onMounted, ref, toRef, useId, watch } from 'vue'
import type { FlowLogViewProps } from '@/composables/useBackendFlowLogs'
import {
  checklistEvidenceLabel,
  useChecklistEvidence,
} from '@/composables/useChecklistEvidence'
import { useStepReportsBrowser } from '@/composables/useStepReportsBrowser'
import { useI18n } from '@/i18n'
import { normalizeLogContent } from '@/components/logPresentation'
import { matchingFlowLogSegments } from '@/components/workbench/flowLogSelection'
import { formatPeakMemory, statusLabel } from '@/components/workbench/flowStatus'
import ChecklistEvidenceValue from '@/components/workspace-dashboard/ChecklistEvidenceValue.vue'
import StepReportTreeNode from '@/components/workspace-dashboard/StepReportTreeNode.vue'
import {
  checklistBadgeLabel,
  checklistBadgeTone,
  parseChecklistEvidence,
} from '@/components/workspace-dashboard/checklistEvidenceFormat'
import type { DashboardFlowStep } from '@/components/workspace-dashboard/flowDashboardData'
import { isUsableLayoutThumbnail } from '@/components/workspace-dashboard/layoutThumbnail'
import {
  buildStepReportsTree,
  reportRelativePath,
} from '@/components/workspace-dashboard/stepReportsTree'
import { useWorkbenchI18n } from './workbenchV2I18n'
import {
  relevantErrorLine,
  type FailureAction,
  type FailureDiagnosis,
} from './failureDiagnosis'
import type { DiagnosticJump } from './diagnosticActions'
import type {
  DiagnosticRecord,
  RemediationAction,
  WorkspaceDiagnosticInput,
} from '@ecos-studio/shared'
import StepDiagnosticPanel, {
  type BlockedStepCause,
  type RepairAndRunPayload,
} from './StepDiagnosticPanel.vue'
import { measurementCount } from '../step-dashboard/qorMetricPresentation'
import StepMetricsPanel from '../step-dashboard/StepMetricsPanel.vue'
import { useWorkbenchStepMetrics } from './useWorkbenchStepMetrics'
import { copyFlowLogText } from '../flowLogCopy'
import { copyText } from './workbenchExport'
import type { StepGdsUnavailableReason } from '@/composables/useGdsViewLaunch'

export type StepRunAction = 'runOnly' | 'runFrom' | 'runTo' | 'force'
const props = defineProps<{
  workspacePath?: string
  step: DashboardFlowStep
  previous?: string
  next?: string
  busy: boolean
  workspaceHandle?: string
  workspaceRevision?: number
  resetBusy?: boolean
  forkable: boolean
  log: FlowLogViewProps
  diagnosis?: FailureDiagnosis
  blockedBy?: BlockedStepCause
  readinessDiagnostics?: DiagnosticRecord[]
  repairContext?: WorkspaceDiagnosticInput
  workspaceParams?: Record<string, unknown>
  existingWorkspaceIds?: string[]
  hardenGdsPath?: string | null
  hardenGdsUnavailableReason?: StepGdsUnavailableReason | null
  gdsOpening?: boolean
}>()
const emit = defineEmits<{
  close: []
  select: [id: string]
  run: [action: StepRunAction]
  fork: []
  params: []
  viewer: []
  editRoutes: [step: string]
  openGds: []
  logs: []
  analysis: []
  repairedAndRun: [payload: RepairAndRunPayload]
  previewRepair: [action: RemediationAction]
  jump: [jump: DiagnosticJump]
  fix: [action: FailureAction]
  openSource: [location: NonNullable<FailureDiagnosis['location']>]
  agent: []
  bundle: []
}>()
const { w, label } = useWorkbenchI18n()
const { t, locale } = useI18n()
const tabs = ['log', 'metrics', 'reports', 'checklist'] as const
const activeTab = ref<(typeof tabs)[number]>('log')
const { measurements, stale, retry, contextId } = useWorkbenchStepMetrics(() =>
  activeTab.value === 'metrics' ? props.step.id : undefined,
)
const unplaced = computed(() =>
  stale.value == null ? unplacedMacros(measurements.value.metrics) : undefined,
)
const routeAction = computed(() => routeEditLabel(props.step.id))
const root = ref<HTMLElement>()
const tabId = useId()
function shownInMetrics(id: string) {
  return (
    activeTab.value === 'metrics' &&
    stale.value == null &&
    measurements.value.metrics.some((metric) => metric.id === id)
  )
}
const query = ref('')
const errorsOnly = ref(false)
const copyStatus = ref('')
const {
  files,
  selectedPath,
  content,
  error: reportError,
  contentError,
  loading: reportsLoading,
  contentLoading,
  truncated,
  refresh,
  selectReport,
} = useStepReportsBrowser(
  toRef(() => (activeTab.value === 'reports' ? props.step.id : '')),
)
const reportQuery = ref('')
const reportTree = computed(() => buildStepReportsTree(files.value, reportQuery.value))
const selectedReportLabel = computed(() =>
  reportRelativePath(
    files.value.find((file) => file.path === selectedPath.value)?.label ?? '',
  ),
)
watch(selectedPath, () => {
  copyStatus.value = ''
})
const { expandedFindingId, evidenceState, toggleFinding } = useChecklistEvidence()
const expandedEvidence = computed(() =>
  expandedFindingId.value ? evidenceState(expandedFindingId.value) : null,
)
const structuredEvidence = computed(() => {
  const state = expandedEvidence.value
  return state?.status === 'ready' ? parseChecklistEvidence(state.text, t) : null
})
const tabsView = computed(() => ({
  log: { label: t('flowStepLog'), badge: '' },
  metrics: {
    label: label('Metrics', '指标'),
    badge:
      measurements.value.metrics.length || measurements.value.tables.length
        ? measurementCount(measurements.value, locale.value === 'zh-CN')
        : '',
  },
  reports: {
    label: t('flowStepReports'),
    badge:
      activeTab.value !== 'reports' || reportsLoading.value || reportError.value
        ? ''
        : String(files.value.length),
  },
  checklist: {
    label: w('checklist'),
    badge: props.step.checklist.length
      ? `${localizedStatus(props.step.checkState)} · ${props.step.checklist.length}`
      : localizedStatus(props.step.checkState),
  },
}))
const segment = computed(() => {
  const segments = matchingFlowLogSegments(props.log.segments, props.step.id)
  return segments.find((entry) => entry.live) ?? segments[0]
})
const text = computed(() => {
  const entry = segment.value
  if (!entry) return ''
  const raw = props.log.contentByKey[`${entry.stepName}\u001f${entry.tool}`] ?? ''
  const search = query.value.trim().toLowerCase()
  return normalizeLogContent(raw)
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
const isHardenStep = computed(
  () =>
    props.step.id.trim().toLowerCase() === 'harden' ||
    props.step.path?.trim().toLowerCase() === 'harden',
)
const macroWarnings = computed(() => missingMacroGds(props.step.checklist))
const checklistBlocker = computed(() => {
  if (!isHardenStep.value || props.step.status === 'succeeded') return ''
  const failure = props.step.failure
  const byChecklist =
    failure?.code === 'checklist.prerequisite_blocked' ||
    failure?.kind === 'gate_blocked' ||
    (props.step.checkState === 'blocked' && !props.blockedBy?.diagnosis)
  if (!byChecklist) return ''
  return (failure?.cause_step || props.blockedBy?.label || '').toUpperCase()
})
const hardenGdsTooltip = computed(() => {
  if (props.hardenGdsPath) {
    return label('Open Harden GDS in KLayout', '在 KLayout 中打开 Harden GDS 版图')
  }
  if (props.hardenGdsUnavailableReason === 'bridge_unavailable') {
    return label(
      'Desktop KLayout bridge is not loaded yet. Restart ECOS Studio (or pnpm run dev).',
      '桌面 KLayout 接口尚未加载，请重启 ECOS Studio（或重新启动 pnpm run dev）。',
    )
  }
  return label('Harden GDS output is not available yet', '尚未生成 Harden GDS 文件')
})
const actionsOpen = ref(false)
const actionsRoot = ref<HTMLElement>()
const actionsTrigger = ref<HTMLButtonElement>()
function dismissOutside(event: Event) {
  if (!actionsRoot.value?.contains(event.target as Node)) actionsOpen.value = false
}
function selectAction(action: () => void) {
  closeActions()
  action()
}
function closeActions() {
  actionsOpen.value = false
  actionsTrigger.value?.focus()
}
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
    actionsOpen.value = false
    query.value = ''
    errorsOnly.value = false
    reportQuery.value = ''
    copyStatus.value = ''
    expandedFindingId.value = null
  },
)
onMounted(() => {
  root.value?.focus()
  document.addEventListener('pointerdown', dismissOutside)
  document.addEventListener('focusin', dismissOutside)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', dismissOutside)
  document.removeEventListener('focusin', dismissOutside)
})
function select(id?: string) {
  if (id) emit('select', id)
}
function keys(event: KeyboardEvent) {
  if (event.defaultPrevented) return
  if (actionsOpen.value) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeActions()
    }
    return
  }
  if (event.key === 'Escape') {
    if (
      document.querySelector('dialog[open], [role="dialog"]:not(.p-popover), .p-dialog')
    )
      return
    event.preventDefault()
    emit('close')
    return
  }
  if (
    event.target instanceof HTMLElement &&
    event.target.matches('input, textarea, select, [contenteditable]')
  )
    return
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault()
    select(event.key === 'ArrowLeft' ? props.previous : props.next)
  }
}
function showTab(tab: (typeof tabs)[number]) {
  activeTab.value = tab
  copyStatus.value = ''
}
function moveTab(direction: number) {
  const index = tabs.indexOf(activeTab.value)
  const tab = tabs[(index + direction + tabs.length) % tabs.length]!
  showTab(tab)
  root.value?.querySelector<HTMLElement>(`[id="${tabId}-${tab}"]`)?.focus()
}
async function copy(value: string, path = false) {
  const step = props.step.id
  const tab = activeTab.value
  const copied = path ? await copyText(value) : (await copyFlowLogText(value)).ok
  if (step === props.step.id && tab === activeTab.value)
    copyStatus.value = w(copied ? 'copied' : 'copyFailed')
}
</script>

<template>
  <aside
    ref="root"
    class="drawer step-inspector-drawer wb-card"
    tabindex="-1"
    :aria-label="step.label"
    @keydown="keys"
  >
    <header class="inspector-header wb-divider">
      <div class="wb-row inspector-title">
        <h2 :title="step.label">{{ step.label }}</h2>
        <button
          type="button"
          class="wb-button icon-button"
          :aria-label="w('prev')"
          :title="w('prev')"
          :disabled="!previous"
          @click="select(previous)"
        >
          <i class="ri-arrow-left-s-line" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="wb-button icon-button"
          :aria-label="w('next')"
          :title="w('next')"
          :disabled="!next"
          @click="select(next)"
        >
          <i class="ri-arrow-right-s-line" aria-hidden="true" />
        </button>
        <div ref="actionsRoot" class="workbench-more">
          <button
            ref="actionsTrigger"
            type="button"
            class="wb-button icon-button"
            :aria-label="label('Step actions', '步骤操作')"
            :title="label('Step actions', '步骤操作')"
            :aria-expanded="actionsOpen"
            @click="actionsOpen = !actionsOpen"
          >
            <i class="ri-more-line" aria-hidden="true" />
          </button>
          <div v-if="actionsOpen" class="wb-stack surface-popover inspector-actions">
            <button
              v-for="action in ['runOnly', 'runFrom', 'runTo', 'force'] as const"
              :key="action"
              type="button"
              class="wb-button"
              :disabled="busy"
              @click="selectAction(() => emit('run', action))"
            >
              {{ w(action) }}
            </button>
            <button
              v-if="layout"
              type="button"
              class="wb-button"
              @click="selectAction(() => emit('viewer'))"
            >
              {{ w('viewer') }}
            </button>
            <button
              v-if="layout && step.status === 'succeeded' && routeAction"
              type="button"
              class="wb-button"
              :disabled="busy"
              @click="selectAction(() => emit('editRoutes', step.id))"
            >
              {{ t(routeAction) }}
            </button>
            <button
              v-if="isHardenStep"
              type="button"
              class="wb-button"
              :disabled="gdsOpening || !hardenGdsPath"
              @click="selectAction(() => emit('openGds'))"
            >
              {{ label('Open GDS (KLayout)', '打开 GDS 版图 (KLayout)') }}
            </button>
            <button
              type="button"
              class="wb-button"
              @click="selectAction(() => emit('params'))"
            >
              {{ w('configure') }}
            </button>
            <button
              v-if="forkable"
              type="button"
              class="wb-button"
              :disabled="busy"
              @click="selectAction(() => emit('fork'))"
            >
              {{ w('forkStep') }}
            </button>
          </div>
        </div>
        <button
          type="button"
          class="wb-button icon-button"
          :aria-label="w('close')"
          :title="w('close')"
          @click="emit('close')"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
      <div class="wb-row tabular-nums">
        <span v-if="unplaced" class="wb-pill wb-warn" data-status="warning"
          >{{ label('Unplaced macros', '未放置宏') }} · {{ unplaced }}</span
        >
        <span v-if="checklistBlocker" class="wb-pill wb-bad" data-status="blocked">{{
          label(
            `Blocked by ${checklistBlocker} checklist`,
            `被 ${checklistBlocker} 检查清单阻塞`,
          )
        }}</span>
        <span
          v-else-if="!unplaced || step.status !== 'succeeded'"
          class="wb-pill"
          :data-status="step.status"
          >{{ statusLabel(step.status) }}</span
        >
        <span v-if="step.runtime && !shownInMetrics('runtime_seconds')" class="wb-pill"
          >{{ w('duration') }} {{ step.runtime }}</span
        >
        <span
          v-if="step.peakMemoryMb != null && !shownInMetrics('peak_memory_mb')"
          class="wb-pill"
          :title="t('flowStepPeak')"
        >
          {{ formatPeakMemory(step.peakMemoryMb) }}
        </span>
      </div>
    </header>
    <p
      v-for="warning in macroWarnings"
      :key="warning.id"
      role="alert"
      class="wb-card wb-bad"
    >
      <strong>{{
        label('Missing macro GDS · Not foundry tapeout GDS', '宏 GDS 缺失 · 非制造级 GDS')
      }}</strong>
      {{ warning.summary }}
    </p>
    <StepDiagnosticPanel
      :step="step"
      :diagnosis="diagnosis"
      :blocked-by="blockedBy && { ...blockedBy, checklist: Boolean(checklistBlocker) }"
      :readiness-diagnostics="readinessDiagnostics"
      :repair-context="repairContext"
      :workspace-params="workspaceParams"
      :existing-workspace-ids="existingWorkspaceIds"
      :busy="busy"
      @select-step="select"
      @repaired-and-run="emit('repairedAndRun', $event)"
      @preview-repair="emit('previewRepair', $event)"
      @force-rerun="emit('run', 'force')"
      @jump="emit('jump', $event)"
      @fix="emit('fix', $event)"
      @open-source="emit('openSource', $event)"
      @agent="emit('agent')"
      @bundle="emit('bundle')"
      @params="emit('params')"
      @analysis="emit('analysis')"
    />
    <ManualLayoutEdits
      :key="step.id + workspaceHandle"
      :step="step.id"
      :workspace-handle="workspaceHandle"
      :revision="workspaceRevision"
      :busy="resetBusy"
    />
    <div>
      <button type="button" class="analysis-link" @click="emit('analysis')">
        {{ w('analysis') }} <i class="ri-arrow-right-up-line" aria-hidden="true" />
      </button>
    </div>
    <section
      v-if="step.thumbnail?.url || isHardenStep"
      class="step-snapshot wb-divider"
      :aria-label="label('Current step snapshot', '当前步骤快照')"
    >
      <button
        v-if="step.thumbnail?.url"
        type="button"
        class="snapshot-preview"
        :aria-label="t('flowStepOpenNamedLayout', { step: step.label })"
        @click="emit('viewer')"
      >
        <img
          :src="step.thumbnail.url"
          :alt="t('flowStepLayoutImage', { step: step.label })"
          width="64"
          height="64"
        />
      </button>
      <button
        v-if="isHardenStep"
        type="button"
        class="wb-button gds-open-button"
        :disabled="gdsOpening || !hardenGdsPath"
        :title="hardenGdsTooltip"
        @click="emit('openGds')"
      >
        <i class="ri-stack-line" aria-hidden="true" />
        {{ label('Open GDS (KLayout)', '打开 GDS 版图') }}
      </button>
    </section>
    <div
      class="workspace-tabs"
      role="tablist"
      :aria-label="label('Step details', '步骤详情')"
      @keydown.left.stop.prevent="moveTab(-1)"
      @keydown.right.stop.prevent="moveTab(1)"
    >
      <button
        v-for="tab in tabs"
        :id="`${tabId}-${tab}`"
        :key="tab"
        type="button"
        role="tab"
        :aria-selected="activeTab === tab"
        :aria-controls="`${tabId}-${tab}-panel`"
        :tabindex="activeTab === tab ? 0 : -1"
        @click="showTab(tab)"
      >
        {{ tabsView[tab].label }}
        <span v-if="tabsView[tab].badge" class="wb-pill">{{ tabsView[tab].badge }}</span>
      </button>
    </div>
    <section
      v-for="tab in tabs"
      v-show="activeTab === tab"
      :id="`${tabId}-${tab}-panel`"
      :key="tab"
      class="detail-panel"
      role="tabpanel"
      :aria-labelledby="`${tabId}-${tab}`"
    >
      <template v-if="activeTab === tab && tab === 'log'">
        <div class="wb-row detail-tools">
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
          <button type="button" class="wb-button" :disabled="!text" @click="copy(text)">
            {{ w('copy') }}
          </button>
          <button type="button" class="wb-button" @click="emit('logs')">
            {{ label('Open Full Log Tab', '打开完整日志页') }}
          </button>
        </div>
        <span v-if="copyStatus" role="status">{{ copyStatus }}</span>
        <pre v-if="text" class="wb-log font-mono-tech" tabindex="0">{{ text }}</pre>
        <p v-else class="wb-muted">{{ w('empty') }}</p>
      </template>
      <template v-else-if="activeTab === tab && tab === 'metrics'">
        <div v-if="stale != null" role="status" class="wb-muted">
          {{ w('stale') }} · {{ w('revision') }} {{ stale }}
        </div>
        <StepMetricsPanel
          :step="step.id"
          :key="contextId + ':' + step.id"
          :data="measurements"
          @retry="retry"
        />
      </template>
      <template v-else-if="activeTab === tab && tab === 'reports'">
        <div class="wb-row detail-tools">
          <input
            v-model="reportQuery"
            type="search"
            class="wb-input"
            :aria-label="t('flowReportsSearch')"
            :placeholder="t('flowReportsSearch')"
          />
          <button
            type="button"
            class="wb-button icon-button"
            :disabled="reportsLoading"
            :title="t('flowReportsRefresh')"
            :aria-label="t('flowReportsRefresh')"
            @click="refresh"
          >
            <i class="ri-refresh-line" aria-hidden="true" />
          </button>
        </div>
        <p v-if="reportsLoading" class="wb-muted" role="status">
          {{ t('flowReportsLoading') }}
        </p>
        <p v-else-if="reportError" class="wb-muted" role="status">{{ reportError }}</p>
        <p v-else-if="!files.length" class="wb-muted">{{ t('flowReportsEmpty') }}</p>
        <p v-else-if="!reportTree.length" class="wb-muted">
          {{ t('flowReportsNoMatches') }}
        </p>
        <ul v-else class="report-tree" :aria-label="t('flowReportsList')">
          <StepReportTreeNode
            v-for="node in reportTree"
            :key="node.id"
            :node="node"
            :selected-path="selectedPath"
            :expand-matches="reportQuery.trim()"
            @select="selectReport"
          />
        </ul>
        <template v-if="selectedPath">
          <div class="wb-row report-preview-tools">
            <span :title="selectedReportLabel">{{ selectedReportLabel }}</span>
            <button
              type="button"
              class="wb-button"
              :disabled="!content"
              @click="copy(content)"
            >
              {{ w('copy') }}
            </button>
            <button type="button" class="wb-button" @click="copy(selectedPath, true)">
              {{ t('flowReportCopyPath') }}
            </button>
          </div>
          <span v-if="copyStatus" role="status">{{ copyStatus }}</span>
          <p v-if="contentLoading" class="wb-muted" role="status">
            {{ t('flowReportLoading') }}
          </p>
          <p v-else-if="contentError" class="wb-muted" role="status">
            {{ contentError }}
          </p>
          <template v-else>
            <p v-if="truncated" class="wb-muted" role="status">
              {{ t('flowReportTruncated') }}
            </p>
            <pre
              v-if="content"
              class="wb-log font-mono-tech"
              :aria-label="t('flowReportPreview')"
              tabindex="0"
              >{{ content }}</pre
            >
            <p v-else class="wb-muted">{{ t('flowReportNoContent') }}</p>
          </template>
        </template>
      </template>
      <template v-else-if="activeTab === tab">
        <section
          v-for="finding in step.checklist"
          :key="finding.id"
          class="checklist-finding"
        >
          <div class="wb-row finding-title">
            <strong>{{ finding.title }}</strong>
            <span
              class="wb-pill finding-badge"
              :data-tone="checklistBadgeTone(finding.state, finding.blocked)"
            >
              {{ checklistBadgeLabel(finding.state, finding.blocked) }}
            </span>
          </div>
          <small class="wb-muted">{{ finding.category }}</small>
          <LayoutInspectButton
            v-if="
              ['danger', 'warn'].includes(
                checklistBadgeTone(finding.state, finding.blocked),
              ) && checklistProbe(finding.step)
            "
            :workspace-path="workspacePath"
            :step="finding.step"
            v-bind="checklistProbe(finding.step)"
          />
          <p>{{ finding.summary }}</p>
          <p v-if="finding.reconciled" class="wb-muted">
            {{ label('Reconciled with committed flow', '已与已提交的流程核对') }}
            · {{ localizedStatus(finding.reconciled.previousState) }} →
            {{ localizedStatus('pass') }} ({{
              localizedStatus(finding.reconciled.committedFlowState)
            }})
          </p>
          <button
            type="button"
            class="analysis-link"
            :aria-expanded="expandedFindingId === finding.id"
            @click="toggleFinding(finding.id)"
          >
            {{
              expandedFindingId === finding.id
                ? label('Hide evidence', '隐藏证据')
                : label('View evidence', '查看证据')
            }}
          </button>
          <template v-if="expandedFindingId === finding.id">
            <template v-if="expandedEvidence?.status === 'ready'">
              <template v-if="structuredEvidence">
                <ChecklistEvidenceValue :value="structuredEvidence" />
                <details>
                  <summary>{{ t('flowRawJson') }}</summary>
                  <pre class="wb-log font-mono-tech">{{ expandedEvidence.text }}</pre>
                </details>
              </template>
              <pre v-else class="wb-log font-mono-tech">{{ expandedEvidence.text }}</pre>
            </template>
            <p v-else-if="expandedEvidence?.status === 'unavailable'" class="wb-muted">
              {{ checklistEvidenceLabel(expandedEvidence.code) }}
            </p>
            <p v-else class="wb-muted" role="status">
              {{ label('Loading evidence…', '正在加载证据…') }}
            </p>
          </template>
        </section>
        <p v-if="!step.checklist.length" class="wb-muted">
          {{
            label(
              'No checklist detail is available for this step.',
              '此步骤没有可用的检查详情。',
            )
          }}
        </p>
      </template>
    </section>
  </aside>
</template>

<style scoped>
.step-inspector-drawer {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: auto;
  gap: 7px;
  border: 0;
  border-radius: 0;
  color: var(--text-primary);
  font-size: 12px;
}
.inspector-header {
  display: grid;
  gap: 5px;
  padding-block-end: 6px;
}
.inspector-title {
  flex-wrap: nowrap;
}
.inspector-title h2 {
  flex: 1;
  min-width: 0;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 16px;
}
.icon-button {
  min-width: 28px;
  padding-inline: 4px;
  font-size: 16px;
  line-height: 1;
}
.inspector-header [data-status='succeeded'],
.finding-badge[data-tone='success'] {
  color: var(--success-color);
}
.inspector-header [data-status='failed'],
.finding-badge[data-tone='danger'] {
  color: var(--error-color);
}
.inspector-header [data-status='warning'],
.finding-badge[data-tone='warn'] {
  color: var(--warning-color);
}
.inspector-header [data-status='running'] {
  color: var(--accent-ink);
}
.inspector-actions {
  max-height: min(60vh, 420px);
  overflow-y: auto;
}
.analysis-link {
  border: 0;
  padding: 4px;
  background: transparent;
  color: var(--accent-ink);
  cursor: pointer;
}
.analysis-link:hover {
  text-decoration: underline;
}
.step-snapshot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding-block: 4px 8px;
}
.gds-open-button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}
.snapshot-preview {
  box-sizing: border-box;
  flex: none;
  width: 64px;
  height: 64px;
  aspect-ratio: 1 / 1;
  overflow: hidden;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 0;
  background: var(--bg-secondary);
  cursor: pointer;
}
.snapshot-preview:hover {
  border-color: var(--accent-color);
}
.snapshot-preview img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  transform: scale(1.13);
}
.workspace-tabs > button {
  padding-inline: 7px;
}
.workspace-tabs > [aria-selected='true'] {
  border-bottom-color: var(--accent-color);
  color: var(--text-primary);
}
.workspace-tabs .wb-pill {
  margin-inline-start: 3px;
  padding-inline: 5px;
}
.detail-panel {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  min-height: 128px;
  gap: 8px;
  overflow: auto;
}
.detail-tools input {
  flex: 1 1 120px;
  min-width: 0;
}
.detail-panel > .wb-log {
  flex: 1 1 140px;
  min-height: 60px;
  max-height: none;
  margin: 0;
  background: var(--bg-secondary);
}
.report-tree {
  flex: 0 1 auto;
  min-height: 32px;
  max-height: 150px;
  margin: 0;
  padding: 4px;
  overflow: auto;
  list-style: none;
  border: 1px solid var(--border-subtle);
  border-radius: 4px;
}
.report-preview-tools > span {
  flex: 1 1 130px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.checklist-finding {
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 8px;
  background: var(--bg-secondary);
}
.finding-title {
  justify-content: space-between;
  align-items: baseline;
}
</style>
