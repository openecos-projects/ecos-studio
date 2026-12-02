<template>
  <span v-if="value.kind === 'text'" class="evidence-value">{{ value.text }}</span>
  <dl v-else-if="value.kind === 'object'" class="evidence-fields">
    <div v-for="(row, index) in value.rows" :key="index">
      <dt>{{ row.label }}</dt>
      <dd><ChecklistEvidenceValue :value="row.value" /></dd>
    </div>
  </dl>
  <ol v-else class="evidence-list">
    <li v-for="(row, index) in value.rows" :key="index">
      <ChecklistEvidenceValue :value="row.value" />
    </li>
  </ol>
</template>

<script setup lang="ts">
import type { EvidenceValue } from './checklistEvidenceFormat'

defineProps<{ value: EvidenceValue }>()
</script>

<style scoped>
.evidence-fields {
  margin: 0;
}

.evidence-fields > div {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  gap: 4px 12px;
  padding: 4px 0;
  border-bottom: 1px solid var(--border-color);
}

.evidence-fields > div:last-child {
  border-bottom: 0;
}

.evidence-fields dt {
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.evidence-fields dd {
  min-width: 0;
  margin: 0;
}

.evidence-list {
  margin: 0;
  padding-left: 20px;
  list-style: decimal;
}

.evidence-list li + li {
  margin-top: 4px;
}

.evidence-value {
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
</style>
