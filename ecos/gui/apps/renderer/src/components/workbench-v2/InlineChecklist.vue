<script setup lang="ts">
import { checklistProbe } from '../layoutProbe'
import LayoutInspectButton from '@/components/LayoutInspectButton.vue'
import { localizedStatus } from '@/i18n/statusLabel'
import { computed, ref } from 'vue'
import { checklistDisplayState, type ChecklistFinding } from '@ecos-studio/shared'
import {
  useChecklistEvidence,
  checklistEvidenceLabel,
} from '@/composables/useChecklistEvidence'
import { useI18n } from '@/i18n'
import ChecklistEvidenceValue from '@/components/workspace-dashboard/ChecklistEvidenceValue.vue'
import { parseChecklistEvidence } from '@/components/workspace-dashboard/checklistEvidenceFormat'
import { stepToken, type JourneyStep } from './workspaceJourney'
import { useWorkbenchI18n } from './workbenchV2I18n'
import { exportCsv } from './workbenchExport'
const props = defineProps<{
  workspacePath?: string
  findings: ChecklistFinding[]
  steps: JourneyStep[]
}>()
const { t } = useI18n()
const { w, label } = useWorkbenchI18n()
const query = ref('')
const scope = ref<'all' | 'active' | 'pending'>('all')
const attention = ref(false)
const { expandedFindingId, evidenceState, toggleFinding } = useChecklistEvidence()
const evidence = computed(() =>
  expandedFindingId.value ? evidenceState(expandedFindingId.value) : null,
)
const structured = computed(() =>
  evidence.value?.status === 'ready'
    ? parseChecklistEvidence(evidence.value.text, t)
    : null,
)
const rows = computed(() =>
  props.findings
    .map((finding) => {
      const step = props.steps.find(({ id }) => stepToken(id) === stepToken(finding.step))
      const pending =
        !step || ['not-started', 'blocked', 'unknown', 'skipped'].includes(step.state)
      return {
        ...finding,
        pending,
        state: checklistDisplayState(finding.state, finding.blocked),
      }
    })
    .filter(
      (finding) =>
        (scope.value === 'all' || finding.pending === (scope.value === 'pending')) &&
        (!attention.value ||
          finding.state === 'failed' ||
          (!finding.pending &&
            finding.state !== 'pass' &&
            finding.state !== 'skipped')) &&
        `${finding.step} ${finding.title} ${finding.summary} ${finding.state}`
          .toLowerCase()
          .includes(query.value.trim().toLowerCase()),
    ),
)
</script>
<template>
  <section class="wb-stack tech-card wb-card">
    <div class="wb-row">
      <input
        v-model="query"
        type="search"
        class="wb-input"
        :aria-label="w('keyword')"
        :placeholder="w('keyword')"
      />
      <select v-model="scope" class="wb-input" :aria-label="w('checklist')">
        <option v-for="id in ['all', 'active', 'pending'] as const" :key="id" :value="id">
          {{ w(id) }}
        </option>
      </select>
      <label class="wb-row"
        ><input v-model="attention" type="checkbox" />{{ w('attention') }}</label
      >
      <button
        class="wb-button"
        :disabled="!rows.length"
        @click="
          exportCsv('checklist.csv', [
            ['Step', 'Title', 'State', 'Scope', 'Summary'],
            ...rows.map((row) => [
              row.step,
              row.title,
              row.state,
              row.pending ? 'pending' : 'active',
              row.summary,
            ]),
          ])
        "
      >
        {{ w('exportCsv') }}
      </button>
    </div>
    <p v-if="!rows.length" class="wb-muted">{{ w('empty') }}</p>
    <article v-for="item in rows" :key="item.id" class="wb-card wb-divider">
      <div class="wb-row">
        <strong>{{ item.title }}</strong
        ><span class="wb-pill">{{ item.step }}</span>
        <span
          class="wb-pill"
          :class="
            item.state === 'failed' ? 'wb-bad' : item.state === 'warning' ? 'wb-warn' : ''
          "
          >{{ localizedStatus(item.state) }}</span
        >
        <span class="wb-muted">{{ w(item.pending ? 'pending' : 'active') }}</span>
      </div>
      <LayoutInspectButton
        v-if="['failed', 'warning'].includes(item.state) && checklistProbe(item.step)"
        :workspace-path="workspacePath"
        :step="item.step"
        v-bind="checklistProbe(item.step)"
      />
      <p>{{ item.summary }}</p>
      <p v-if="item.reconciled" class="wb-muted">
        {{ label('Reconciled with the committed flow', '已与已提交的流程状态同步') }} ·
        {{ localizedStatus(item.reconciled.previousState) }} →
        {{ localizedStatus('pass') }} ({{
          localizedStatus(item.reconciled.committedFlowState)
        }})
      </p>
      <button
        class="wb-button"
        :aria-expanded="item.id === expandedFindingId"
        @click="toggleFinding(item.id)"
      >
        {{ label('Evidence', '证据') }}
      </button>
      <div v-if="item.id === expandedFindingId">
        <template v-if="evidence?.status === 'ready'">
          <ChecklistEvidenceValue v-if="structured" :value="structured" />
          <details v-if="structured">
            <summary>{{ t('flowRawJson') }}</summary>
            <pre class="wb-log font-mono-tech">{{ evidence.text }}</pre>
          </details>
          <pre v-else class="wb-log font-mono-tech">{{ evidence.text }}</pre>
        </template>
        <p v-else-if="evidence?.status === 'unavailable'" role="status">
          {{ checklistEvidenceLabel(evidence.code) }}
        </p>
        <p v-else role="status">{{ label('Loading evidence…', '正在加载证据…') }}</p>
      </div>
    </article>
  </section>
</template>
