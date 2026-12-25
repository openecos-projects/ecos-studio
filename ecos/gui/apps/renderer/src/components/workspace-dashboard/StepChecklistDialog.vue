<template>
  <Dialog
    :visible="true"
    modal
    :header="ui('{0} — Checklist Details', step.label)"
    :style="{ width: 'min(800px, calc(100vw - 32px))' }"
    :draggable="false"
    @update:visible="$emit('close')"
  >
    <div class="step-checklist">
      <section
        v-for="finding in step.checklist"
        :key="finding.id"
        :class="{
          blocked: checklistBadgeLabel(finding.state, finding.blocked) === 'failed',
        }"
      >
        <header>
          <strong>{{ finding.title }}</strong>
          <span
            class="finding-badge"
            :data-tone="checklistBadgeTone(finding.state, finding.blocked)"
          >
            {{ checklistBadgeLabel(finding.state, finding.blocked) }}
          </span>
        </header>
        <small>{{ finding.category }}</small>
        <p>{{ finding.summary }}</p>
        <p v-if="finding.reconciled">
          {{ ui('Reconciled with committed flow:') }}
          {{ finding.reconciled.previousState }} {{ ui('→ pass (')
          }}{{ finding.reconciled.committedFlowState }})
        </p>
        <button type="button" @click="void toggleFinding(finding.id)">
          {{
            expandedFindingId === finding.id ? ui('Hide evidence') : ui('View evidence')
          }}
        </button>
        <template v-if="expandedFindingId === finding.id">
          <div v-if="expandedEvidence?.status === 'ready'" class="checklist-evidence">
            <template v-if="structuredEvidence">
              <ChecklistEvidenceValue :value="structuredEvidence" />
              <details>
                <summary>{{ t('flowRawJson') }}</summary>
                <pre>{{ expandedEvidence.text }}</pre>
              </details>
            </template>
            <pre v-else>{{ expandedEvidence.text }}</pre>
          </div>
          <p v-else-if="expandedEvidence?.status === 'unavailable'">
            {{ checklistEvidenceLabel(expandedEvidence.code) }}
          </p>
          <p v-else role="status">{{ ui('Loading evidence…') }}</p>
        </template>
      </section>
      <p v-if="!step.checklist.length">
        {{ ui('No checklist detail is available for this step.') }}
      </p>
    </div>
  </Dialog>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed } from 'vue'
import Dialog from 'primevue/dialog'
import { useI18n } from '@/i18n'
import {
  useChecklistEvidence,
  checklistEvidenceLabel,
} from '@/composables/useChecklistEvidence'
import ChecklistEvidenceValue from './ChecklistEvidenceValue.vue'
import {
  checklistBadgeLabel,
  checklistBadgeTone,
  parseChecklistEvidence,
} from './checklistEvidenceFormat'
import type { DashboardFlowStep } from './flowDashboardData'

defineProps<{ step: DashboardFlowStep }>()
defineEmits<{ close: [] }>()
const { t } = useI18n()
const { expandedFindingId, evidenceState, toggleFinding } = useChecklistEvidence()
const expandedEvidence = computed(() =>
  expandedFindingId.value ? evidenceState(expandedFindingId.value) : null,
)
const structuredEvidence = computed(() => {
  const state = expandedEvidence.value
  return state?.status === 'ready' ? parseChecklistEvidence(state.text, t) : null
})
</script>

<style scoped>
.step-checklist {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
section {
  padding: 12px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-primary);
}
section.blocked {
  border-color: var(--danger-color);
}
header {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  align-items: start;
}
.finding-badge {
  --badge-color: var(--text-secondary);
  padding: 1px 8px;
  border: 1px solid color-mix(in srgb, var(--badge-color) 40%, var(--border-color));
  border-radius: 999px;
  background: color-mix(in srgb, var(--badge-color) 10%, var(--bg-primary));
  color: color-mix(in srgb, var(--badge-color) 65%, var(--text-primary));
  font-size: 12px;
  white-space: nowrap;
}
.finding-badge[data-tone='success'] {
  --badge-color: var(--success-color);
}
.finding-badge[data-tone='warn'] {
  --badge-color: var(--warn-color);
}
.finding-badge[data-tone='danger'] {
  --badge-color: var(--danger-color);
}
.checklist-evidence {
  max-height: 360px;
  overflow: auto;
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--bg-secondary);
  font-size: 12px;
}
.checklist-evidence details {
  margin-top: 8px;
}
.checklist-evidence summary {
  color: var(--text-secondary);
  cursor: pointer;
}
p,
small {
  color: var(--text-secondary);
  font-size: 12px;
}
button {
  background: transparent;
  border: 0;
  color: var(--accent-color);
  cursor: pointer;
}
pre {
  margin: 0;
  padding: 6px 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
