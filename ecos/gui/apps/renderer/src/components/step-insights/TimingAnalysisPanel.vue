<template>
  <div class="timing-analysis-panel">
    <div v-if="!overview || !overview.corners.length" class="timing-empty">
      {{ emptyHint ?? t('staPanelWaitingForSTACorners') }}
    </div>
    <template v-else>
      <TimingKpis :overview="displayed" />

      <TimingCornerTable
        :overview="displayed"
        :rows="sortedRows"
        :path-group-options="pathGroupOptions"
        :selected-path-group="selectedPathGroup"
        :negative-first="negativeFirst"
        @update:selected-path-group="selectedPathGroup = $event"
        @update:negative-first="negativeFirst = $event"
      />

      <TimingWnsChart :rows="sortedRows" />

      <div
        v-if="cornerTabs.length"
        class="timing-corner-tabs"
        role="tablist"
        :aria-label="t('timingAnalysisPanelCriticalPathCornerScope')"
      >
        <button
          v-for="tab in cornerTabs"
          :key="tab.id"
          type="button"
          role="tab"
          :aria-selected="tab.corner === cornerFilter"
          :class="{ 'is-active': tab.corner === cornerFilter }"
          :title="tab.label"
          @click="emit('select-corner', tab.corner)"
        >
          {{ tab.label }}
        </button>
      </div>

      <div v-if="cornerFilter && detailLoading" class="timing-detail-state">
        <i class="ri-loader-4-line spin" aria-hidden="true" />
        <span>{{ t('timingAnalysisPanelLoadingTimingPaths') }}</span>
      </div>
      <div v-else-if="cornerFilter && detailError" class="timing-detail-state is-error">
        <i class="ri-error-warning-line" aria-hidden="true" />
        <span
          :data-error-code="detailError"
          :title="t('timingAnalysisPanelTimingDetailErrorError', { error: detailError })"
          >{{ timingDetailErrorLabel(detailError) }}</span
        >
      </div>
      <p
        v-else-if="
          criticalPathsModel &&
          !criticalPathsModel.setup.length &&
          !criticalPathsModel.hold.length
        "
        class="timing-detail-state"
        role="status"
      >
        {{ t('timingAnalysisPanelNoTimingPathsWereExportedFor') }} {{ cornerFilter
        }}{{ t('timingAnalysisPanelThisIsSeparateFromTheTimingIssue') }}
      </p>
      <TimingCriticalPaths
        v-else-if="criticalPathsModel"
        :critical-paths="criticalPathsModel"
        :workspace-path="workspacePath"
        :focus-path="focusPath"
        :setup-corner="cornerTitle"
        :hold-corner="cornerTitle"
      />

      <TimingRunInfo :entries="runInfo ?? []" />
    </template>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from '@/i18n'
import { computed, ref, watch } from 'vue'
import {
  selectStaCriticalPaths,
  selectStaPathGroup,
  type StaCriticalPath,
  type StaOverviewModel,
} from '../flow-insights/flowInsightsData'
import TimingCornerTable from './TimingCornerTable.vue'
import TimingCriticalPaths from './TimingCriticalPaths.vue'
import TimingKpis from './TimingKpis.vue'
import TimingRunInfo from './TimingRunInfo.vue'
import TimingWnsChart from './TimingWnsChart.vue'
import { sortStaCornerRows } from './timingFormat'

const { t } = useI18n()

const props = defineProps<{
  workspacePath?: string
  overview: StaOverviewModel | null
  focusPath?: (path: StaCriticalPath) => void
  /** Per-corner paths; enables the corner scope tabs in the panel. */
  pathsByCorner?: Array<{ corner: string; paths: StaCriticalPath[] }> | null
  runInfo?: Array<{ id: string; label: string; value: string }>
  selectedCorner?: string | null
  detailLoading?: boolean
  detailError?: string | null
  emptyHint?: string
}>()

const emit = defineEmits<{
  'select-corner': [corner: string | null]
}>()

const negativeFirst = ref(false)
const selectedPathGroup = ref('summary')
const cornerFilter = computed(() => props.selectedCorner ?? null)

const pathGroupOptions = computed(() => props.overview?.pathGroups ?? [])

watch(pathGroupOptions, (groups) => {
  if (
    selectedPathGroup.value !== 'summary' &&
    !groups.includes(selectedPathGroup.value)
  ) {
    selectedPathGroup.value = 'summary'
  }
})

const cornerTabs = computed(() => {
  if (!props.pathsByCorner) return []
  const corners = props.overview?.corners.map((corner) => corner.corner) ?? []
  if (!corners.length) return []
  return [
    {
      id: 'timing-scope-summary',
      label: t('timingCornerTableSummary'),
      corner: null as string | null,
    },
    ...corners.map((corner) => ({
      id: `timing-scope-${corner}`,
      label: corner,
      corner,
    })),
  ]
})

const displayed = computed(() => {
  if (!props.overview) {
    return selectStaPathGroup(emptyStaOverview(), 'summary')
  }
  return selectStaPathGroup(props.overview, selectedPathGroup.value)
})

const sortedRows = computed(() =>
  sortStaCornerRows(displayed.value.corners, negativeFirst.value),
)

const criticalPathsModel = computed(() => {
  const corner = cornerFilter.value
  const groups = props.pathsByCorner?.filter((group) => group.corner === corner)
  if (!corner || !groups?.length) return null
  const filtered =
    selectedPathGroup.value === 'summary'
      ? groups
      : groups.map((group) => ({
          ...group,
          paths: group.paths.filter((path) => path.pathGroup === selectedPathGroup.value),
        }))
  return selectStaCriticalPaths(filtered, corner)
})

/** Corner attribution is redundant when the summary covers a single corner. */
const cornerTitle = computed(() =>
  displayed.value.corners.length > 1 ? cornerFilter.value : null,
)

function emptyStaOverview(): StaOverviewModel {
  return {
    corners: [],
    pathGroups: [],
    selectedPathGroup: 'summary',
    worstSetup: null,
    worstHold: null,
    frequencyMhz: null,
    setupViolationCount: 0,
    holdViolationCount: 0,
    allCornersMet: null,
  }
}

function timingDetailErrorLabel(code: string): string {
  switch (code) {
    case 'TIMING_ARTIFACT_READ_FAILED':
      return t('timingAnalysisPanelTimingPathDataCouldNotBeRead')
    case 'TIMING_ARTIFACT_INVALID':
      return t('timingAnalysisPanelTimingPathDataIsInvalid')
    case 'TIMING_ARTIFACT_UNAVAILABLE':
      return t('timingAnalysisPanelTimingPathDataIsUnavailableForThis')
    case 'ARTIFACT_TOO_LARGE':
    case 'ENGINEERING_ARTIFACT_TOO_LARGE':
    case 'FINDINGS_ARTIFACT_TOO_LARGE':
      return t('timingAnalysisPanelTimingPathDataIsTooLargeTo')
    case 'ARTIFACT_REVISION_MISMATCH':
      return t('timingAnalysisPanelTimingPathDataChangedAfterTheCommitted')
    default:
      return t('timingAnalysisPanelTimingPathDataIsUnavailable')
  }
}
</script>

<style scoped>
.timing-analysis-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.timing-empty {
  align-items: center;
  color: var(--text-secondary);
  display: flex;
  font-size: 12px;
  justify-content: center;
  min-height: 160px;
}

.timing-detail-state {
  align-items: center;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-secondary);
  display: flex;
  font-size: 11px;
  gap: 6px;
  justify-content: center;
  min-height: 96px;
}

.timing-detail-state.is-error {
  color: var(--danger-color);
}

.timing-corner-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.timing-corner-tabs button {
  background: color-mix(in srgb, var(--bg-primary) 74%, transparent);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 10px;
  max-width: 160px;
  overflow: hidden;
  padding: 2px 8px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.timing-corner-tabs button:hover {
  color: var(--text-primary);
}

.timing-corner-tabs button.is-active {
  background: color-mix(in srgb, var(--accent-color) 16%, transparent);
  border-color: color-mix(in srgb, var(--accent-color) 55%, transparent);
  color: var(--text-primary);
}
</style>
