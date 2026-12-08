<template>
  <div class="insight-module">
    <header class="sta-overview-header">
      <div>
        <h3>{{ t('staPanelSTATimingAnalysis') }}</h3>
        <p>{{ t('staPanelCurrentWorkspaceCornerSummariesAndTimingPaths') }}</p>
      </div>
      <button
        type="button"
        class="sta-full-list-button"
        :disabled="summaryLoading"
        @click="void refresh()"
      >
        <i class="ri-refresh-line" aria-hidden="true" /> {{ t('staPanelReloadTiming') }}
      </button>
    </header>
    <p v-if="summaryLoading" class="sta-load-note" role="status">
      {{ t('staPanelLoadingSTACornerSummaries') }}
    </p>
    <p v-else-if="failedSummaryCorners.length" class="sta-issues-missing" role="status">
      {{ t('staPanelIncompleteCornerData') }} {{ failedSummaryCorners.join(', ')
      }}{{ t('staPanelReloadTimingToRetry') }}
    </p>
    <TimingAnalysisPanel
      :workspace-path="workspacePath"
      :overview="summaryLoading ? null : displayedOverview"
      :paths-by-corner="pathsByCorner"
      :selected-corner="selectedCorner"
      :detail-loading="selectedPathLoading"
      :detail-error="selectedPathError"
      :critical-path-limit="Number.POSITIVE_INFINITY"
      :run-info="selectedRunInfo"
      :focus-path="workspacePath ? focusTimingPath : undefined"
      corner-selector="select"
      :empty-hint="t('staPanelWaitingForSTACorners')"
      @select-corner="selectCorner"
      @retry-corner="retryCorner"
    />

    <div v-if="timingIssuesArtifact || criticalPaths" class="sta-full-list-entry">
      <button
        type="button"
        class="sta-full-list-button"
        @click="void openIssues(timingIssuesArtifact ?? null)"
      >
        <i class="ri-file-list-3-line" aria-hidden="true" />
        <span>{{ fullListButtonLabel }}</span>
      </button>
    </div>

    <template v-if="issuesVisible">
      <component :is="inline ? 'section' : Dialog" v-bind="issuesContainer">
        <button
          v-if="inline"
          type="button"
          class="sta-full-list-button"
          @click="closeIssues"
        >
          {{ t('close') }}
        </button>
        <div v-if="issuesState.status === 'loading'" class="sta-issues-state">
          <i class="ri-loader-4-line spin" aria-hidden="true" />
          <span>{{ t('staPanelLoadingTheFullTimingIssueList') }}</span>
        </div>
        <div
          v-else-if="issuesState.status === 'unavailable'"
          class="sta-issues-state is-error"
        >
          <i class="ri-error-warning-line" aria-hidden="true" />
          <span>{{ staTimingIssuesLabel(issuesState.code) }}</span>
        </div>
        <template v-else-if="issuesState.status === 'ready'">
          <p v-if="issuesState.missingCorners.length" class="sta-issues-missing">
            <i class="ri-error-warning-line" aria-hidden="true" />
            <span
              >{{ t('staPanelNoCommittedTimingPathsFor') }}
              {{ issuesState.missingCorners.join(', ') }}.</span
            >
          </p>
          <p v-if="!issuesState.issues.length" class="sta-issues-state" role="status">
            <i class="ri-checkbox-circle-line" aria-hidden="true" />
            {{ t('staPanelNoTimingIssuesWereReportedInThis') }}
          </p>
          <TimingCriticalPaths
            v-else
            :critical-paths="fullIssuesModel"
            :workspace-path="workspacePath"
            :focus-path="workspacePath ? focusTimingPath : undefined"
          />
        </template>
      </component>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import Dialog from 'primevue/dialog'
import { useI18n } from '@/i18n'
import type { WorkspaceArtifactDescriptor } from '@ecos-studio/shared'
import TimingAnalysisPanel from '../step-insights/TimingAnalysisPanel.vue'
import TimingCriticalPaths from '../step-insights/TimingCriticalPaths.vue'
import {
  staTimingIssuesLabel,
  useStaTimingIssues,
} from '@/composables/useStaTimingIssues'
import { StepEnum, getStepMetadata } from '@/api/type'
import { chipViewerActions } from '@/composables/useChipViewerBridge'
import { useStaCornerDetails } from '@/composables/useStaCornerDetails'
import type {
  StaCriticalPath,
  StaCriticalPathsModel,
  StaOverviewModel,
} from './flowInsightsData'

const props = defineProps<{
  inline?: boolean
  model: StaOverviewModel | null
  workspacePath?: string
  criticalPaths?: StaCriticalPathsModel | null
  timingArtifacts?: WorkspaceArtifactDescriptor[]
  /** Indexed sta_timing_issues artifact enabling the full-issue lazy load. */
  timingIssuesArtifact?: WorkspaceArtifactDescriptor | null
}>()

const emit = defineEmits<{ 'chip-viewer-error': [] }>()
const { t } = useI18n()
const issuesContainer = computed(() =>
  props.inline
    ? { class: 'sta-issues-inline' }
    : {
        visible: true,
        modal: true,
        maximizable: true,
        draggable: false,
        class: 'sta-issues-dialog workspace-report-dialog',
        header: t('staPanelSTATimingIssues'),
        style: { width: 'min(1080px, calc(100vw - 40px))' },
        contentStyle: { height: 'min(72vh, 680px)', overflow: 'auto' },
        'onUpdate:visible': closeIssues,
      },
)
defineExpose({ focusTimingPath })

async function focusTimingPath(path: StaCriticalPath): Promise<void> {
  const workspacePath = props.workspacePath
  if (!workspacePath) return
  const artifact =
    props.timingArtifacts?.find((entry) => entry.timingCorner === path.corner) ??
    props.timingIssuesArtifact
  const step = artifact?.stepId ?? StepEnum.STA
  const issuePrefix = `sta_timing:${path.corner}:${path.analysisType}:`
  const id = path.id.startsWith(issuePrefix)
    ? `${path.corner}:${path.id.slice(issuePrefix.length)}`
    : path.id
  // Top-level STA endpoints can be used as a net fallback. Hierarchical
  // endpoints identify instance pins and are resolved by the native viewer.
  const highlightNet = [path.startPoint, path.endPoint].find(
    (endpoint) => endpoint && !endpoint.includes(':') && !endpoint.includes('/'),
  )
  try {
    await chipViewerActions.focusTarget({
      workspacePath,
      step: getStepMetadata(step)?.path ?? step,
      kind: 'timing_path',
      id,
      name: id,
      highlightNet,
    })
  } catch {
    emit('chip-viewer-error')
  }
}

const {
  close: closeIssues,
  open: openIssues,
  state: issuesState,
  visible: issuesVisible,
} = useStaTimingIssues(computed(() => props.timingIssuesArtifact ?? null))

const {
  overview,
  summaryLoading,
  summaryErrors,
  pathsByCorner,
  pathLimits,
  pathErrors,
  pathLoading,
  selectedCorner,
  selectCorner,
  refresh,
} = useStaCornerDetails(computed(() => props.timingArtifacts ?? []))
const displayedOverview = computed(() => overview.value ?? props.model)
const failedSummaryCorners = computed(() => Object.keys(summaryErrors.value))
const selectedPathLoading = computed(
  () => selectedCorner.value !== null && pathLoading.value.includes(selectedCorner.value),
)
const selectedPathError = computed(() =>
  selectedCorner.value ? (pathErrors.value[selectedCorner.value] ?? null) : null,
)
const selectedRunInfo = computed(() => {
  const corner = selectedCorner.value
  if (!corner || pathLimits.value[corner] === undefined) return []
  const paths = pathsByCorner.value.find((entry) => entry.corner === corner)?.paths ?? []
  return [
    {
      id: 'path-limit',
      label: t('staPanelToolPathLimitPerAnalysisType'),
      value: String(pathLimits.value[corner]),
    },
    {
      id: 'setup-paths',
      label: t('staPanelSetupPathsAvailable'),
      value: String(paths.filter((path) => path.analysisType === 'setup').length),
    },
    {
      id: 'hold-paths',
      label: t('staPanelHoldPathsAvailable'),
      value: String(paths.filter((path) => path.analysisType === 'hold').length),
    },
  ]
})

function retryCorner(): void {
  selectCorner(selectedCorner.value)
}

const fullListButtonLabel = computed(() => {
  const preview = props.criticalPaths
  if (preview?.issuesTruncated && typeof preview.issueCount === 'number') {
    return t('staPanelViewAllCountTimingIssues', { count: preview.issueCount })
  }
  return t('staPanelViewFullTimingIssuesWithStages')
})

const fullIssuesModel = computed<StaCriticalPathsModel | null>(() => {
  if (issuesState.value.status !== 'ready') return null
  const issues = issuesState.value.issues
  return {
    setup: issues.filter((issue) => issue.analysisType === 'setup'),
    hold: issues.filter((issue) => issue.analysisType === 'hold'),
  }
})
</script>

<style scoped>
.insight-module {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.sta-overview-header {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: space-between;
}

.sta-overview-header h3 {
  color: var(--text-primary);
  font-size: 14px;
  margin: 0;
}

.sta-overview-header p,
.sta-load-note {
  color: var(--text-secondary);
  font-size: 12px;
  margin: 6px 0 0;
}

.sta-full-list-entry {
  display: flex;
  justify-content: flex-end;
}

.sta-full-list-button {
  align-items: center;
  background: transparent;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-secondary);
  cursor: pointer;
  display: flex;
  font-size: 10px;
  gap: 6px;
  padding: 4px 10px;
}

.sta-full-list-button:hover {
  border-color: color-mix(in srgb, var(--accent-color) 55%, transparent);
  color: var(--text-primary);
}

.sta-issues-state {
  align-items: center;
  color: var(--text-secondary);
  display: flex;
  font-size: 11px;
  gap: 6px;
  justify-content: center;
  min-height: 96px;
}

.sta-issues-state.is-error {
  color: var(--danger-color);
}

.sta-issues-missing {
  align-items: center;
  color: var(--warning-color, var(--text-secondary));
  display: flex;
  font-size: 10px;
  gap: 6px;
  margin: 0 0 8px;
}

.sta-issues-state .spin {
  animation: sta-issues-spin 1s linear infinite;
}

@keyframes sta-issues-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
