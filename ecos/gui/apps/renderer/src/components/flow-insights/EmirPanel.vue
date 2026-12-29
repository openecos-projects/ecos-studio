<template>
  <div class="insight-module emir-panel">
    <div v-if="!summary" class="insight-empty">
      {{ t('emirPanelEMIRHasNotReportedPowerIntegrityProvenance') }}
    </div>
    <section v-else class="emir-card">
      <header class="emir-header">
        <div>
          <p class="emir-eyebrow">{{ t('emirPanelEMIRDropAnalysis') }}</p>
          <h3>{{ t('emirPanelPowerIntegrity') }}</h3>
        </div>
        <span>{{ t('emirPanelAdvisory') }}</span>
      </header>
      <LayoutInspectButton :workspace-path="workspacePath" step="emir" overlay="ir">{{
        ui('Inspect Map in Chip Viewer')
      }}</LayoutInspectButton>
      <dl class="emir-grid">
        <div v-for="row in rows" :key="row.id">
          <dt>
            {{ row.label }}
            <span class="emir-state" :data-state="row.item.state">{{
              localizedStatus(row.item.state)
            }}</span>
          </dt>
          <dd>{{ row.item.summary }}</dd>
        </div>
      </dl>
      <p class="emir-note">
        {{ t('emirPanelIREMNumbersAreAdvisoryReviewThe') }}
      </p>
    </section>
  </div>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'

import LayoutInspectButton from '@/components/LayoutInspectButton.vue'
import { localizedStatus } from '@/i18n/statusLabel'
import { useI18n } from '@/i18n'
import { computed } from 'vue'
import type { EmirSummaryModel } from './emirSummary'

const { t } = useI18n()

const props = defineProps<{
  workspacePath?: string
  summary: EmirSummaryModel | null
}>()

const rows = computed(() => {
  const summary = props.summary
  if (!summary) return []
  return [
    { id: 'technology', label: t('emirPanelTechnologyData'), item: summary.technology },
    { id: 'supply', label: t('emirPanelSupplyCoverage'), item: summary.supplyCoverage },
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
  color: var(--warn-color);
}

.emir-state[data-state='pass'] {
  color: var(--success-color);
}

.emir-note {
  margin: 16px 0 0;
  font-size: 12px;
  opacity: 0.7;
}
</style>
