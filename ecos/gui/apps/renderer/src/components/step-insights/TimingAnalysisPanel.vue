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

      <details
        v-if="cornerSelector === 'select' && sortedRows.length > 1"
        class="timing-chart-disclosure"
        @toggle="activateChart"
      >
        <summary>
          {{ t('timingAnalysisPanelWNSTNSByCornerCompareTimingMargins') }}
        </summary>
        <TimingWnsChart v-if="chartActivated" :rows="sortedRows" />
      </details>
      <TimingWnsChart v-else :rows="sortedRows" />

      <label
        v-if="cornerTabs.length && cornerSelector === 'select'"
        class="timing-corner-selector"
      >
        <span>{{ t('timingAnalysisPanelTimingPathsCorner') }}</span>
        <select :value="cornerFilter ?? ''" @change="onCornerChange">
          <option value="">{{ t('timingAnalysisPanelSelectACorner') }}</option>
          <option
            v-for="tab in cornerTabs.slice(1)"
            :key="tab.id"
            :value="tab.corner ?? ''"
          >
            {{ tab.label }}
          </option>
        </select>
        <small>{{ t('timingAnalysisPanelSetupAndHoldLowestSlackFirstExpand') }}</small>
      </label>
      <div
        v-else-if="cornerTabs.length"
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
        <button
          v-if="cornerSelector === 'select'"
          type="button"
          @click="emit('retry-corner')"
        >
          {{ t('timingAnalysisPanelRetryPaths') }}
        </button>
      </div>
      <p
        v-else-if="
          cornerFilter &&
          showCriticalPaths &&
          !criticalPathsModel?.setup.length &&
          !criticalPathsModel?.hold.length
        "
        class="timing-detail-state"
        role="status"
      >
        {{ t('timingAnalysisPanelNoTimingPathsWereExportedFor') }} {{ cornerFilter
        }}{{ t('timingAnalysisPanelThisIsSeparateFromTheTimingIssue') }}
      </p>
      <TimingCriticalPaths
        v-else-if="showCriticalPaths"
        :critical-paths="criticalPathsModel"
        :workspace-path="workspacePath"
        :focus-path="focusPath"
        :setup-corner="setupCornerTitle"
        :hold-corner="holdCornerTitle"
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
  type StaCriticalPathsModel,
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
  /** Pre-selected worst paths; ignored when pathsByCorner is provided. */
  criticalPaths?: StaCriticalPathsModel | null
  focusPath?: (path: StaCriticalPath) => void
  /** Per-corner paths; enables the corner scope tabs in the panel. */
  pathsByCorner?: Array<{ corner: string; paths: StaCriticalPath[] }> | null
  runInfo?: Array<{ id: string; label: string; value: string }>
  selectedCorner?: string | null
  detailLoading?: boolean
  detailError?: string | null
  cornerSelector?: 'tabs' | 'select'
  criticalPathLimit?: number
  emptyHint?: string
}>()

const emit = defineEmits<{
  'select-corner': [corner: string | null]
  'retry-corner': []
}>()

const negativeFirst = ref(false)
const chartActivated = ref(false)
const selectedPathGroup = ref('summary')
const cornerFilter = computed(() => props.selectedCorner ?? null)

const pathGroupOptions = computed(() => props.overview?.pathGroups ?? [])
const lazyCornerDetails = computed(
  () => props.pathsByCorner !== undefined && props.pathsByCorner !== null,
)

watch(pathGroupOptions, (groups) => {
  if (
    selectedPathGroup.value !== 'summary' &&
    !groups.includes(selectedPathGroup.value)
  ) {
    selectedPathGroup.value = 'summary'
  }
})

const cornerTabs = computed(() => {
  if (!lazyCornerDetails.value) return []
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
  if (!lazyCornerDetails.value) return props.criticalPaths ?? null
  if (!cornerFilter.value) return null
  const groups = props.pathsByCorner
  if (groups && groups.length) {
    const filtered =
      selectedPathGroup.value === 'summary'
        ? groups
        : groups.map((group) => ({
            ...group,
            paths: group.paths.filter(
              (path) => path.pathGroup === selectedPathGroup.value,
            ),
          }))
    return selectStaCriticalPaths(
      filtered,
      cornerFilter.value,
      props.criticalPathLimit ?? 5,
    )
  }
  return props.criticalPaths ?? null
})
const selectedPathsLoaded = computed(() =>
  (props.pathsByCorner ?? []).some(({ corner }) => corner === cornerFilter.value),
)
const showCriticalPaths = computed(() =>
  lazyCornerDetails.value
    ? Boolean(cornerFilter.value && selectedPathsLoaded.value)
    : criticalPathsModel.value !== null,
)

/** Corner attribution is redundant when the summary covers a single corner. */
const attributesCorner = computed(() => displayed.value.corners.length > 1)

const setupCornerTitle = computed(() =>
  attributesCorner.value
    ? (cornerFilter.value ?? displayed.value.worstSetup?.corner ?? null)
    : null,
)

const holdCornerTitle = computed(() =>
  attributesCorner.value
    ? (cornerFilter.value ?? displayed.value.worstHold?.corner ?? null)
    : null,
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

function onCornerChange(event: Event): void {
  emit('select-corner', (event.target as HTMLSelectElement).value || null)
}

function activateChart(event: Event): void {
  if ((event.target as HTMLDetailsElement).open) chartActivated.value = true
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

.timing-corner-selector {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  color: var(--text-primary);
  font-size: 12px;
}

.timing-corner-selector select,
.timing-detail-state button {
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-primary);
  font: inherit;
  max-width: 100%;
  padding: 6px 10px;
}

.timing-corner-selector small {
  color: var(--text-secondary);
  font-size: 11px;
}

.timing-chart-disclosure summary {
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 12px;
  padding: 6px 0;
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
