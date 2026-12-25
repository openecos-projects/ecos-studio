<template>
  <div
    class="flow-insights"
    :class="{ 'is-dialog-only': dialogOnly }"
    :data-step-count="steps.length"
  >
    <header v-if="!dialogOnly" class="flow-insights-header">
      <div class="flow-insights-title">
        <i class="ri-grid-line" aria-hidden="true" />
        <h2>{{ ui('Data Snapshot') }}</h2>
      </div>
      <span v-if="loading" class="flow-insights-loading">
        <i class="ri-loader-4-line spin" aria-hidden="true" /> {{ ui('refreshing…') }}
      </span>
    </header>

    <div
      v-if="!dialogOnly"
      class="data-snapshot-grid"
      role="list"
      :aria-label="ui('Data snapshot modules')"
    >
      <div
        v-for="(cell, index) in snapshotCells"
        :key="cell?.id ?? `snapshot-empty-${index}`"
        class="data-snapshot-cell"
        :class="{ 'is-empty': !cell }"
      >
        <button
          v-if="cell"
          type="button"
          class="data-snapshot-tile"
          :class="{ 'is-unavailable': !cell.available }"
          :title="cell.hint"
          @click="openModule(cell.id)"
        >
          <i :class="cell.icon" aria-hidden="true" />
          <span class="data-snapshot-tile-title">{{ cell.title }}</span>
        </button>
      </div>
    </div>

    <Dialog
      v-model:visible="dialogVisible"
      v-model:maximized="dialogMaximized"
      class="data-snapshot-dialog workspace-report-dialog"
      modal
      maximizable
      :header="activeModule?.title ?? 'Data Snapshot'"
      :style="{ width: 'min(1080px, calc(100vw - 40px))' }"
      :content-style="{ height: 'min(72vh, 680px)', overflow: 'auto' }"
      :draggable="false"
      @update:visible="onDialogVisibilityChange"
    >
      <div class="data-snapshot-dialog-body">
        <PowerSummaryPanel
          v-if="activeTab === 'power'"
          :summary="powerSummary"
          :loading="powerSummaryLoading"
          :error="powerSummaryError"
        />
        <EmirPanel v-else-if="activeTab === 'emir'" :summary="emirSummary" />
        <StepDetailsPanel
          v-else-if="activeTab === 'lvs'"
          :title="t('analysisLvsTitle')"
          :source="t('lvsVerificationStep')"
          :summary="lvsSummary"
          :loading="lvsSummaryLoading"
          :error="lvsSummaryError"
        />
        <StepDetailsPanel
          v-else-if="activeTab === 'antenna'"
          :title="t('analysisAntennaTitle')"
          :source="t('antennaVerificationStep')"
          :summary="antennaSummary"
          :loading="antennaSummaryLoading"
          :error="antennaSummaryError"
        />
        <StepResourcesPanel
          v-else-if="activeTab === 'resources'"
          :model="stepResources"
        />
        <DbTrendsPanel
          v-else-if="activeTab === 'db-trends'"
          :model="dbTrends"
          :composition="instanceComposition"
        />
        <DrcPanel
          v-else-if="activeTab === 'drc'"
          :model="drc"
          :related="drcRelated"
          :workspace-path="workspacePath"
          @chip-viewer-error="emit('chip-viewer-error')"
        />
        <StaPanel
          v-else-if="activeTab === 'timing'"
          :model="sta"
          :workspace-path="workspacePath"
          @chip-viewer-error="emit('chip-viewer-error')"
          :critical-paths="staCriticalPaths"
          :timing-artifacts="timingArtifacts"
          :timing-issues-artifact="timingIssuesArtifact"
        />
      </div>
    </Dialog>
  </div>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { useI18n } from '@/i18n'
import { computed, ref, watch } from 'vue'
import Dialog from 'primevue/dialog'
import type { WorkspaceArtifactDescriptor } from '@ecos-studio/shared'
import StepResourcesPanel from './StepResourcesPanel.vue'
import DbTrendsPanel from './DbTrendsPanel.vue'
import DrcPanel from './DrcPanel.vue'
import EmirPanel from './EmirPanel.vue'
import PowerSummaryPanel from './PowerSummaryPanel.vue'
import StaPanel from './StaPanel.vue'
import StepDetailsPanel from './StepDetailsPanel.vue'
import {
  resolveFlowInsightModules,
  type FlowInsightsModuleId,
} from './flowInsightsModule'
import type { EmirSummaryModel } from './emirSummary'
import type { PowerSummaryModel } from './powerSummary'
import type { StepDetailsModel } from './stepDetails'
import type {
  DbTrendModel,
  DrcLayerTypeMatrix,
  DrcRelatedMetrics,
  FlowInsightStep,
  InstanceCompositionModel,
  StaCriticalPathsModel,
  StaOverviewModel,
  StepResourcesModel,
} from './flowInsightsData'

const { t } = useI18n()

const props = defineProps<{
  steps: FlowInsightStep[]
  workspacePath?: string
  stepResources: StepResourcesModel | null
  dbTrends: DbTrendModel | null
  instanceComposition?: {
    num: InstanceCompositionModel
    area: InstanceCompositionModel
  } | null
  drc: DrcLayerTypeMatrix | null
  drcRelated?: DrcRelatedMetrics | null
  sta: StaOverviewModel | null
  powerSummary: PowerSummaryModel | null
  powerSummaryLoading?: boolean
  powerSummaryError?: string | null
  emirSummary: EmirSummaryModel | null
  lvsSummary: StepDetailsModel | null
  lvsSummaryLoading?: boolean
  lvsSummaryError?: string | null
  antennaSummary: StepDetailsModel | null
  antennaSummaryLoading?: boolean
  antennaSummaryError?: string | null
  staCriticalPaths?: StaCriticalPathsModel | null
  timingArtifacts?: WorkspaceArtifactDescriptor[]
  timingIssuesArtifact?: WorkspaceArtifactDescriptor | null
  loading?: boolean
  dialogOnly?: boolean
  selectedModule?: FlowInsightsModuleId | null
}>()

const emit = defineEmits<{ close: []; 'chip-viewer-error': [] }>()

const DATA_SNAPSHOT_ROWS = 3
const DATA_SNAPSHOT_COLUMNS = 3
const DATA_SNAPSHOT_CELL_COUNT = DATA_SNAPSHOT_ROWS * DATA_SNAPSHOT_COLUMNS

const activeTab = ref<FlowInsightsModuleId | null>(null)
const dialogVisible = ref(false)
const dialogMaximized = ref(false)

const modules = computed(() =>
  resolveFlowInsightModules({
    stepResources: props.stepResources,
    dbTrends: props.dbTrends,
    drc: props.drc,
    sta: props.sta,
    powerSummary: props.powerSummary,
    emirSummary: props.emirSummary,
    lvsSummary: props.lvsSummary,
    antennaSummary: props.antennaSummary,
  }),
)

const snapshotCells = computed(() =>
  Array.from(
    { length: DATA_SNAPSHOT_CELL_COUNT },
    (_, index) => modules.value[index] ?? null,
  ),
)

const activeModule = computed(
  () => modules.value.find((module) => module.id === activeTab.value) ?? null,
)

function openModule(moduleId: FlowInsightsModuleId): void {
  activeTab.value = moduleId
  dialogMaximized.value = false
  dialogVisible.value = true
}

function onDialogVisibilityChange(visible: boolean): void {
  if (!visible) emit('close')
}

watch(
  () => props.selectedModule,
  (moduleId) => {
    if (moduleId && modules.value.some((module) => module.id === moduleId)) {
      openModule(moduleId)
    } else {
      dialogVisible.value = false
    }
  },
  { immediate: true },
)
</script>

<style scoped>
.flow-insights.is-dialog-only {
  display: contents;
}

.flow-insights {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  min-width: 0;
}

.flow-insights-header {
  align-items: center;
  display: flex;
  gap: 8px;
  justify-content: space-between;
  min-height: 20px;
}

.flow-insights-title {
  align-items: center;
  color: var(--text-primary);
  display: flex;
  font-size: 12px;
  gap: 6px;
}

.flow-insights-title i {
  color: var(--accent-color);
}

.flow-insights-title h2 {
  font-size: 12px;
  font-weight: 720;
  margin: 0;
}

.flow-insights-loading {
  align-items: center;
  color: var(--text-secondary);
  display: inline-flex;
  font-size: 10px;
  gap: 4px;
}

.data-snapshot-grid {
  display: grid;
  flex: 1;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  grid-template-rows: repeat(3, minmax(0, 1fr));
  min-height: 0;
  padding: 2px 0 0;
}

.data-snapshot-cell {
  border-bottom: 1px solid color-mix(in srgb, var(--border-color) 82%, transparent);
  border-right: 1px solid color-mix(in srgb, var(--border-color) 82%, transparent);
  min-height: 0;
  min-width: 0;
}

.data-snapshot-cell:nth-child(3n) {
  border-right: 0;
}

.data-snapshot-cell:nth-child(n + 7) {
  border-bottom: 0;
}

.data-snapshot-tile {
  align-items: center;
  background: transparent;
  border: 0;
  color: var(--text-primary);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
  height: 100%;
  justify-content: center;
  min-height: 0;
  min-width: 0;
  padding: 6px 4px;
  text-align: center;
  width: 100%;
}

.data-snapshot-tile i {
  color: var(--accent-color);
  font-size: 18px;
  line-height: 1;
}

.data-snapshot-tile-title {
  font-size: 10px;
  font-weight: 700;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.data-snapshot-tile:hover,
.data-snapshot-tile:focus-visible {
  background: color-mix(in srgb, var(--accent-color) 10%, transparent);
  outline: none;
}

.data-snapshot-tile.is-unavailable {
  opacity: 0.58;
}

.data-snapshot-dialog-body {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

@keyframes flow-insights-spin {
  to {
    transform: rotate(360deg);
  }
}

.flow-insights-loading .spin {
  animation: flow-insights-spin 1s linear infinite;
}
</style>
