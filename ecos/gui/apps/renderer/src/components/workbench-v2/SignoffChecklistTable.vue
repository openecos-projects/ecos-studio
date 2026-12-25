<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { computed, ref } from 'vue'
import {
  isAdvisoryChecklistStep,
  isLayoutFlowStep,
  type ChecklistFinding,
} from '@ecos-studio/shared'
import ChecklistEvidenceValue from '@/components/workspace-dashboard/ChecklistEvidenceValue.vue'
import { parseChecklistEvidence } from '@/components/workspace-dashboard/checklistEvidenceFormat'
import {
  checklistEvidenceLabel,
  useChecklistEvidence,
} from '@/composables/useChecklistEvidence'
import { useI18n } from '@/i18n'
import { localizedStatus } from '@/i18n/statusLabel'
import { isMacroGds, signoffState } from './signoffChecks'
import { exportCsv } from './workbenchExport'
import { useWorkbenchI18n } from './workbenchV2I18n'
import { stepToken, type JourneyStep } from './workspaceJourney'

const props = defineProps<{
  workspacePath?: string
  findings: ChecklistFinding[]
  steps: JourneyStep[]
}>()
const emit = defineEmits<{ 'open-layout': [step: string] }>()
const { t } = useI18n()
const { w, label } = useWorkbenchI18n()
const { expandedFindingId, evidenceState, toggleFinding } = useChecklistEvidence()
const evidence = computed(() =>
  expandedFindingId.value ? evidenceState(expandedFindingId.value) : null,
)
const structured = computed(() =>
  evidence.value?.status === 'ready'
    ? parseChecklistEvidence(evidence.value.text, t)
    : null,
)
const evidenceErrors: Record<string, string> = {
  ARTIFACT_REFERENCE_MISSING: '当前快照的检查清单未建立索引或文件缺失。',
  ARTIFACT_REFERENCE_OUTSIDE_WORKSPACE: '检查清单引用不安全，无法查看证据。',
  ARTIFACT_TOO_LARGE: 'checklist.json 过大，无法查看证据。',
  ARTIFACT_INVALID_JSON: 'checklist.json 格式无效，无法查看证据。',
  CHECKLIST_FINDING_NOT_FOUND: '已提交的 checklist.json 中没有此检查项。',
}

const rank = { failed: 0, warning: 1, pass: 2, pending: 3 }
type Severity = keyof typeof rank
const filter = ref<Severity | 'all'>('all')
const query = ref('')
const findings = computed(() => {
  const steps = new Map(props.steps.map((step) => [stepToken(step.id), step.state]))
  return props.findings
    .map((item) => {
      const step = steps.get(stepToken(item.step))
      const pending =
        !step || ['not-started', 'blocked', 'unknown', 'skipped'].includes(step)
      const raw = item.state.trim().toLowerCase()
      const state = signoffState(raw, item.blocked)
      const status =
        raw === 'blocked'
          ? raw
          : state === 'unavailable' && (pending || raw === 'pending')
            ? 'pending'
            : state
      const severity: Severity =
        state === 'skipped' || state === 'unavailable' ? 'pending' : state
      const stage = item.step.split('@')[0]
      const layout =
        (severity === 'failed' || severity === 'warning') &&
        (isLayoutFlowStep(stage) || isAdvisoryChecklistStep(stage))
      return { ...item, state, status, severity, pending, layout }
    })
    .sort((a, b) => rank[a.severity] - rank[b.severity])
})
const filters = computed(() => {
  const counts = {
    all: findings.value.length,
    failed: 0,
    warning: 0,
    pass: 0,
    pending: 0,
  }
  for (const item of findings.value) counts[item.severity]++
  const names = {
    all: w('all'),
    failed: label('Failed / Blocked', '失败/阻塞'),
    warning: label('Warning', '警告'),
    pass: label('Pass', '通过'),
    pending: label('Pending', '待运行'),
  }
  return (['all', 'failed', 'warning', 'pass', 'pending'] as const).map((id) => ({
    id,
    name: names[id],
    count: counts[id],
  }))
})
// Evidence lookup is keyed only by ID. When both streamouts report the
// same check, use their step-specific summaries instead of the first match.
const repeatedMacroIds = computed(() => {
  const ids = props.findings.map((item) => item.id).filter(isMacroGds)
  return new Set(ids.filter((id, index) => ids.indexOf(id) !== index))
})
const rows = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  return findings.value.filter(
    (item) =>
      (filter.value === 'all' || item.severity === filter.value) &&
      (!keyword ||
        [
          item.step,
          stepTitleFor(item.step),
          item.title,
          item.category,
          item.summary,
          item.status,
          localizedStatus(item.status),
        ].some((value) => value.toLowerCase().includes(keyword))),
  )
})
function download() {
  exportCsv('checklist.csv', [
    ['Step', 'Title', 'State', 'Scope', 'Summary'],
    ...rows.value.map((row) => [
      row.step,
      row.title,
      row.state,
      row.pending ? 'pending' : 'active',
      row.summary,
    ]),
  ])
}
</script>

<template>
  <section class="wb-stack tech-card wb-card audit" :aria-label="w('checklist')">
    <div class="wb-row">
      <div class="wb-row filters">
        <button
          v-for="option in filters"
          :key="option.id"
          type="button"
          class="wb-button wb-pill"
          :data-severity="option.count ? option.id : undefined"
          :aria-pressed="filter === option.id"
          @click="filter = option.id"
        >
          {{ option.name }} <span class="tabular-nums">({{ option.count }})</span>
        </button>
      </div>
      <div class="wb-row tools">
        <input
          v-model="query"
          class="wb-input"
          type="search"
          :aria-label="w('keyword')"
          :placeholder="w('keyword')"
        />
        <button
          class="wb-button"
          type="button"
          :disabled="!rows.length"
          @click="download"
        >
          <i class="ri-download-2-line" aria-hidden="true" /> {{ w('exportCsv') }}
        </button>
      </div>
    </div>
    <p v-if="!rows.length" role="status" class="wb-muted">{{ w('empty') }}</p>
    <div v-else class="wb-table-wrap">
      <table class="wb-table" :aria-label="w('checklist')">
        <thead>
          <tr>
            <th scope="col">{{ label('Status', '状态') }}</th>
            <th scope="col">{{ w('stepCol') }}</th>
            <th scope="col">{{ label('Check', '检查项') }}</th>
            <th scope="col">{{ label('Summary', '结论摘要') }}</th>
            <th scope="col">{{ label('Actions', '操作') }}</th>
          </tr>
        </thead>
        <tbody>
          <template v-for="item in rows" :key="item.step + item.id">
            <tr :class="{ expanded: item.id === expandedFindingId }">
              <td>
                <span class="wb-pill status" :data-severity="item.severity">{{
                  localizedStatus(item.status)
                }}</span>
              </td>
              <td>
                <code :title="stepTitleFor(item.step)">{{
                  stepTitleFor(item.step)
                }}</code>
              </td>
              <th scope="row">{{ item.title }}</th>
              <td>
                <span class="summary" :title="item.summary">{{ item.summary }}</span>
                <span v-if="item.reconciled" class="reconciled">
                  <i class="ri-check-double-line" aria-hidden="true" />
                  {{
                    label(
                      'Reconciled with the committed flow',
                      '已与已提交的流程状态同步',
                    )
                  }}
                  · {{ localizedStatus(item.reconciled.previousState) }} →
                  {{ localizedStatus('pass') }} ({{
                    localizedStatus(item.reconciled.committedFlowState)
                  }})
                </span>
              </td>
              <td>
                <div class="wb-row actions">
                  <button
                    v-if="!repeatedMacroIds.has(item.id)"
                    class="wb-button"
                    type="button"
                    :aria-expanded="item.id === expandedFindingId"
                    @click="toggleFinding(item.id)"
                  >
                    <i
                      :class="
                        item.id === expandedFindingId
                          ? 'ri-arrow-up-s-line'
                          : 'ri-arrow-down-s-line'
                      "
                      aria-hidden="true"
                    />
                    {{ label('Evidence', '证据') }}
                  </button>
                  <button
                    v-if="item.layout"
                    type="button"
                    class="wb-button"
                    @click="emit('open-layout', item.step)"
                  >
                    <i class="ri-layout-grid-line" aria-hidden="true" />
                    {{ label('View layout', '查看版图') }}
                  </button>
                </div>
              </td>
            </tr>
            <tr v-if="item.id === expandedFindingId">
              <td colspan="5">
                <div class="wb-stack evidence">
                  <template v-if="evidence?.status === 'ready'">
                    <ChecklistEvidenceValue v-if="structured" :value="structured" />
                    <details v-if="structured">
                      <summary>{{ t('flowRawJson') }}</summary>
                      <pre class="wb-log font-mono-tech">{{ evidence.text }}</pre>
                    </details>
                    <pre v-else class="wb-log font-mono-tech">{{ evidence.text }}</pre>
                  </template>
                  <p v-else-if="evidence?.status === 'unavailable'" role="status">
                    {{
                      label(
                        checklistEvidenceLabel(evidence.code),
                        evidenceErrors[evidence.code] ?? '无法读取证据。',
                      )
                    }}
                  </p>
                  <p v-else role="status">
                    {{ label('Loading evidence…', '正在加载证据…') }}
                  </p>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
  </section>
</template>

<style scoped>
.audit {
  --tone: var(--text-secondary);
}
[data-severity='failed'] {
  --tone: var(--error-color);
}
[data-severity='warning'] {
  --tone: var(--warning-color);
}
[data-severity='pass'] {
  --tone: var(--success-color);
}
[data-severity='all'] {
  --tone: var(--accent-ink);
}
.filters {
  gap: 4px;
}
.filters .wb-button,
.status {
  color: var(--tone);
  background: transparent;
  border-color: color-mix(in srgb, var(--tone) 24%, transparent);
}
.filters .wb-button[aria-pressed='true'],
.status {
  color: var(--tone);
  background: color-mix(in srgb, var(--tone) 10%, var(--bg-secondary));
}
.filters .wb-button[aria-pressed='true'] {
  border-color: var(--tone);
}
.tools {
  margin-inline-start: auto;
}
.tools input {
  width: clamp(140px, 15vw, 210px);
  max-width: 100%;
}
.wb-table-wrap {
  min-width: 0;
  max-height: clamp(260px, 48vh, 640px);
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  scroll-padding-top: 34px;
}
.wb-table {
  min-width: 740px;
  border-collapse: separate;
  border-spacing: 0;
}
thead th {
  position: sticky;
  z-index: 1;
  top: 0;
  background: var(--bg-primary);
}
tbody th {
  width: 24%;
  color: var(--text-primary);
  white-space: normal;
  overflow-wrap: anywhere;
  font-weight: 600;
}
tbody tr:hover,
.expanded,
.evidence {
  background: var(--accent-soft);
}
td:first-child,
td:nth-child(2),
td:last-child {
  width: 1%;
}
code {
  display: block;
  width: fit-content;
  font: 11px/1.6 var(--font-mono);
  border-radius: 4px;
  padding: 1px 5px;
  background: var(--bg-tertiary);
  max-width: 13em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.summary {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
  color: var(--text-secondary);
}
.reconciled {
  display: inline-block;
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 11px;
  color: var(--accent-ink);
  background: var(--accent-soft);
}
.actions {
  flex-wrap: nowrap;
  white-space: nowrap;
  gap: 4px;
}
.actions button {
  padding: 3px 6px;
  min-height: 25px;
}
.actions [aria-expanded='true'],
summary {
  color: var(--accent-ink);
  cursor: pointer;
}
.evidence {
  border-inline-start: 2px solid var(--accent-color);
  padding: 10px 14px;
  overflow-wrap: anywhere;
}
@media (prefers-reduced-motion: no-preference) {
  .evidence {
    animation: reveal 140ms ease-out;
  }
}
@keyframes reveal {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
}
</style>
