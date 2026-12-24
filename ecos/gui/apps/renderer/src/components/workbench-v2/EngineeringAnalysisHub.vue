<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue'
import type { CanFork, ForkSuggestion } from './analysis/quality/tuning/tuningModel'
import { desktopQualitySource } from './analysis/quality/qualitySource'
import { useFlowInsights } from '@/composables/useFlowInsights'
import AnalysisOverviewTab from './analysis/AnalysisOverviewTab.vue'
import AnalysisTimingTab from './analysis/AnalysisTimingTab.vue'
import AnalysisPhysicalTab from './analysis/AnalysisPhysicalTab.vue'
import AnalysisVerificationTab from './analysis/AnalysisVerificationTab.vue'
import AnalysisPowerTab from './analysis/AnalysisPowerTab.vue'
import AnalysisConvergenceTab from './analysis/AnalysisConvergenceTab.vue'
import { computeAnalysisTabTones } from './analysis/analysisBlockers'
import type { OverviewProps } from './analysis/analysisTypes'
import { analysisTabs, type AnalysisTab } from './workbenchNavigation'
import { useWorkbenchI18n } from './workbenchV2I18n'
import { exportCsv } from './workbenchExport'

const QualityPanel = defineAsyncComponent(
  () => import('./analysis/quality/QualityPanel.vue'),
)
const props = defineProps<
  OverviewProps & {
    tab: AnalysisTab
    workspacePath?: string
    canFork?: CanFork
    revision?: number
    error: string | null
  }
>()
const emit = defineEmits<{
  refresh: []
  tab: [tab: AnalysisTab]
  recipe: []
  'open-project-compare': []
  'fork-suggestion': [suggestion: ForkSuggestion]
  'open-params-step': [step: string]
  'open-layout': [step?: string]
  'go-flow': []
}>()
const { w, label, analysisTabLabel } = useWorkbenchI18n()
const qualitySource = computed(() => desktopQualitySource(props.workspacePath))
const tones = computed(() =>
  computeAnalysisTabTones(props.snapshot, props.comparison, props.findings),
)
const toneLabels = computed(() => ({
  good: label('Passed', '通过'),
  warn: label('Warning', '警告'),
  bad: label('Failed', '失败'),
  neutral: undefined,
}))
const { dbTrends, instanceComposition, stepResources } = useFlowInsights()

function trendsCsv() {
  const db = dbTrends.value
  if (db?.rows.length)
    exportCsv('database-trends.csv', [
      ['Metric', 'Unit', ...db.steps.map(({ name }) => name)],
      ...db.rows.map((row) => [row.label, row.unit, ...row.values]),
    ])
  if (stepResources.value?.steps.length)
    exportCsv('step-resources.csv', [
      ['Step', 'Tool', 'Runtime (s)', 'Peak memory (MB)'],
      ...stepResources.value.steps.map((step) => [
        step.name,
        step.tool,
        step.runtimeSeconds,
        step.peakMemoryMb,
      ]),
    ])
}
</script>
<template>
  <section class="wb-stack" :aria-label="w('analysis')">
    <nav class="wb-row tab-strip" :aria-label="w('analysis')">
      <button
        v-for="id in analysisTabs"
        :key="id"
        type="button"
        class="wb-button"
        :aria-current="tab === id ? 'page' : undefined"
        :aria-description="toneLabels[tones[id]]"
        @click="emit('tab', id)"
      >
        <span
          v-if="tones[id] !== 'neutral'"
          class="status-dot"
          :class="'wb-' + tones[id]"
          aria-hidden="true"
        />
        {{ analysisTabLabel(id) }}
      </button>
    </nav>
    <div v-if="error && tab !== 'quality'" class="wb-row wb-card wb-bad" role="alert">
      {{ error }}
      <button type="button" class="wb-button" @click="emit('refresh')">
        <i class="ri-refresh-line" aria-hidden="true" />
        {{ w('refresh') }}
      </button>
    </div>
    <QualityPanel
      v-if="tab === 'quality'"
      :key="JSON.stringify([workspacePath, revision])"
      :source="qualitySource"
      :revision="revision"
      :can-fork="canFork"
      @navigate-tab="emit('tab', $event)"
      @open-project-compare="emit('open-project-compare')"
      @open-params-step="emit('open-params-step', $event)"
      @fork-suggestion="emit('fork-suggestion', $event)"
    />
    <AnalysisOverviewTab
      v-else-if="tab === 'overview'"
      :snapshot="snapshot"
      :comparison="comparison"
      :spec-metrics="specMetrics"
      :findings="findings"
      :steps="steps"
      :loading="loading"
      @navigate-tab="emit('tab', $event)"
      @open-params-step="emit('open-params-step', $event)"
      @open-layout="emit('open-layout', $event)"
      @go-flow="emit('go-flow')"
    />
    <AnalysisTimingTab
      v-else-if="tab === 'timing'"
      :timing="snapshot?.timing"
      :loading="loading"
      @recipe="emit('recipe')"
      @open-layout="emit('open-layout', $event)"
      @open-params-step="emit('open-params-step', $event)"
      @go-flow="emit('go-flow')"
    />
    <AnalysisPhysicalTab
      v-else-if="tab === 'physical'"
      :physical="snapshot?.physical"
      :loading="loading"
      @open-layout="emit('open-layout', $event)"
      @open-params-step="emit('open-params-step', $event)"
      @go-flow="emit('go-flow')"
    />
    <AnalysisVerificationTab
      v-else-if="tab === 'verification'"
      :verification="snapshot?.verification"
      :loading="loading"
      @open-layout="emit('open-layout', $event)"
      @go-flow="emit('go-flow')"
    />
    <AnalysisPowerTab
      v-else-if="tab === 'power'"
      :power="snapshot?.power"
      :macro-count="snapshot?.physical?.area.macroCount"
      :qor="comparison?.qorSnapshotExtension"
      :loading="loading"
      @open-layout="emit('open-layout', $event)"
      @open-params-step="emit('open-params-step', $event)"
      @go-flow="emit('go-flow')"
    />
    <AnalysisConvergenceTab
      v-else
      :db-trends="dbTrends"
      :trajectory="comparison?.qorSnapshotExtension?.stageTrajectory"
      :instance-composition="instanceComposition"
      :step-resources="stepResources"
      @export-csv="trendsCsv"
      @go-flow="emit('go-flow')"
    />
  </section>
</template>
<style scoped>
.tab-strip button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
  white-space: nowrap;
}
.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.status-dot.wb-good {
  opacity: 0.65;
}
[role='alert'] {
  overflow-wrap: anywhere;
}
</style>
