<template>
  <div class="insight-module emir-panel">
    <div v-if="!summary" class="insight-empty">
      EMIR has not reported power-integrity provenance for this workspace.
    </div>
    <section v-else class="emir-card">
      <header class="emir-header">
        <div>
          <p class="emir-eyebrow">quality.emir.*</p>
          <h3>Power Integrity</h3>
        </div>
        <span>advisory</span>
      </header>
      <dl class="emir-grid">
        <div v-for="row in rows" :key="row.id">
          <dt>
            {{ row.label }}
            <span class="emir-state" :data-state="row.item.state">{{
              row.item.state
            }}</span>
          </dt>
          <dd>{{ row.item.summary }}</dd>
        </div>
      </dl>
      <p class="emir-note">
        IR/EM numbers are advisory: review the EMIR reports and the IR-drop map before
        treating them as signoff data.
      </p>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { EmirSummaryModel } from './emirSummary'

const props = defineProps<{
  summary: EmirSummaryModel | null
}>()

const rows = computed(() => {
  const summary = props.summary
  if (!summary) return []
  return [
    { id: 'technology', label: 'Technology data', item: summary.technology },
    { id: 'supply', label: 'Supply coverage', item: summary.supplyCoverage },
  ]
})
</script>

<style scoped>
.emir-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.emir-header h3,
.emir-header p {
  margin: 0;
}

.emir-eyebrow {
  font-size: 12px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  opacity: 0.7;
}

.emir-grid {
  display: grid;
  gap: 12px;
  margin: 16px 0 0;
}

.emir-grid dt {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
}

.emir-grid dd {
  margin: 4px 0 0;
  opacity: 0.85;
}

.emir-state {
  font-size: 11px;
  padding: 1px 8px;
  border-radius: 999px;
  border: 1px solid currentColor;
}

.emir-state[data-state='warning'] {
  color: #b26a00;
}

.emir-state[data-state='pass'] {
  color: #1c7c3c;
}

.emir-note {
  margin: 16px 0 0;
  font-size: 12px;
  opacity: 0.7;
}
</style>
