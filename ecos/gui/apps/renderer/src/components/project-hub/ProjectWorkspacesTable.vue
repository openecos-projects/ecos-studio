<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { ui } from '@/i18n/messages'

import { computed, ref, watch } from 'vue'
import type { BackendProjectActiveOperation } from '@ecos-studio/shared'
import { useI18n } from '@/i18n'
import type {
  ProjectManagementProject,
  ProjectMetricPoint,
  ProjectStepStatus,
  ProjectWorkspace,
} from '@/utils/projectManagement'
import ProjectExecutionStatus from '@/views/project-management/ProjectExecutionStatus.vue'
import ProjectResultStatus from '@/views/project-management/ProjectResultStatus.vue'
import {
  buildDashboardMetricRows,
  metricHasComparableData,
  metricSortAriaValue,
  metricValueClass,
  nextMetricSortState,
  type MetricTableSortDirection,
  type MetricTableSortKey,
  type MetricTableSortState,
} from '@/views/project-management/projectAnalysisPresentation'
import {
  buildDashboardWorkspaceRows,
  dashboardToneClass,
  sortDashboardWorkspaceRows,
  type DashboardWorkspaceRow,
} from '@/views/project-management/projectDashboard'
import { flattenWorkspaceLineage, type LineageNode } from './workspaceLineage'
import { useProjectHubI18n } from './projectHubI18n'
import type { WorkspaceMenuAction } from './useWorkspaceMenuActions'

export interface WorkspaceBranchPopoverRow {
  step: string
  nextStep: string
  status: ProjectStepStatus
  label: string
  canCreateWorkspace: boolean
  verilogPath: string | null
  defPath: string | null
}

interface UnifiedWorkspaceEntry {
  workspace: ProjectWorkspace
  metrics: DashboardWorkspaceRow | undefined
  depth: number
  isChild: boolean
  parentLabel: string | null
  branchStep: string | null
  tags: readonly string[]
}

const props = defineProps<{
  project: ProjectManagementProject
  selectedWorkspaceId: string
  lineageRoots: readonly LineageNode[]
  hasBranchingLineage: boolean
  baselineWorkspaceId?: string | null
  mutationsDisabled: boolean
  isPinned: (workspaceId: string) => boolean
  workspaceTags: (workspaceId: string) => readonly string[]
  executionOperations: (workspaceId: string) => BackendProjectActiveOperation[]
  flowHint: (workspace: ProjectWorkspace) => ProjectWorkspace['flowStatusHint']
  executionActions: (workspace: ProjectWorkspace) => readonly WorkspaceMenuAction[]
  isActionDisabled: (workspace: ProjectWorkspace, action: WorkspaceMenuAction) => boolean
  isDeleteLocked: (workspace: ProjectWorkspace) => boolean
  openMenuWorkspaceId: string | null
  popoverWorkspaceId: string
  popoverBranchRows: {
    status: 'loading' | 'error' | 'ready'
    rows: WorkspaceBranchPopoverRow[]
  }
  popoverStyle: Record<string, string>
  popoverAbove: boolean
}>()

const emit = defineEmits<{
  'select-workspace': [workspaceId: string]
  'open-workspace': [workspace: ProjectWorkspace]
  'goto-directory': [path: string]
  'toggle-menu': [workspaceId: string, event: MouseEvent]
  'close-menu': []
  'dispatch-menu': [workspace: ProjectWorkspace, action: WorkspaceMenuAction]
  'set-baseline': [workspaceId: string]
  'toggle-flow-popover': [workspaceId: string]
  'retry-step-outputs': []
  'start-from-popover-step': [workspaceId: string, row: WorkspaceBranchPopoverRow]
  'delete-workspace': [workspaceId: string]
  'compare-params': [workspaceA: string, workspaceB: string]
  'create-workspace': []
  'import-workspace': []
}>()

const { t } = useI18n()
const hubT = useProjectHubI18n()

const searchQuery = ref('')
const attentionOnly = ref(false)
const sortState = ref<MetricTableSortState | null>(null)
const viewMode = ref<'flat' | 'tree'>('flat')
const checkedIds = ref<string[]>([])
const menuFixedStyle = ref<Record<string, string>>({})
const menuPlacedAbove = ref(false)

const isBackend = computed(() => props.project.projectType === 'backend')
function stepLabel(name: string) {
  return isBackend.value ? stepTitleFor(name) : name
}

const showCompareCheckboxes = computed(
  () => isBackend.value && props.project.workspaces.length >= 2,
)

watch(
  () => props.project.path,
  () => {
    searchQuery.value = ''
    attentionOnly.value = false
    sortState.value = null
    viewMode.value = 'flat'
    checkedIds.value = []
  },
)

watch(
  () => props.project.workspaces.map((w) => w.id),
  (ids) => {
    const valid = new Set(ids)
    checkedIds.value = checkedIds.value.filter((id) => valid.has(id))
  },
)

watch(
  () => props.hasBranchingLineage,
  (hasBranching) => {
    if (!hasBranching && viewMode.value === 'tree') {
      viewMode.value = 'flat'
    }
  },
)

const dashboardMetricRows = computed(() =>
  isBackend.value
    ? buildDashboardMetricRows(
        props.project.metricsRows,
        props.project.dashboardSummary.flowMetricSummary,
      )
    : [],
)

const dashboardRowsById = computed(() => {
  if (!isBackend.value) return new Map<string, DashboardWorkspaceRow>()
  const rows = buildDashboardWorkspaceRows(
    props.project,
    dashboardMetricRows.value,
    props.project.bestWorkspaceId,
  )
  return new Map(rows.map((row) => [row.workspaceId, row]))
})

const workspaceById = computed(
  () => new Map(props.project.workspaces.map((workspace) => [workspace.id, workspace])),
)

const flattenedLineage = computed(() => flattenWorkspaceLineage(props.lineageRoots))
const lineageById = computed(
  () => new Map(flattenedLineage.value.map((node) => [node.id, node])),
)

const orderedWorkspaceIds = computed<string[]>(() => {
  if (viewMode.value === 'tree' && props.hasBranchingLineage) {
    const seen = new Set<string>()
    const treeIds: string[] = []
    for (const node of flattenedLineage.value) {
      if (workspaceById.value.has(node.id) && !seen.has(node.id)) {
        seen.add(node.id)
        treeIds.push(node.id)
      }
    }
    for (const workspace of props.project.workspaces) {
      if (!seen.has(workspace.id)) {
        seen.add(workspace.id)
        treeIds.push(workspace.id)
      }
    }
    return treeIds
  }

  if (isBackend.value && sortState.value) {
    const rows = Array.from(dashboardRowsById.value.values())
    const sorted = sortDashboardWorkspaceRows(rows, sortState.value)
    const seen = new Set<string>()
    const ids = sorted.map((row) => {
      seen.add(row.workspaceId)
      return row.workspaceId
    })
    for (const workspace of props.project.workspaces) {
      if (!seen.has(workspace.id)) ids.push(workspace.id)
    }
    return ids
  }

  return props.project.workspaces.map((workspace) => workspace.id)
})

const visibleEntries = computed<UnifiedWorkspaceEntry[]>(() => {
  const query = searchQuery.value.trim().toLocaleLowerCase()
  const entries: UnifiedWorkspaceEntry[] = []
  for (const id of orderedWorkspaceIds.value) {
    const workspace = workspaceById.value.get(id)
    if (!workspace) continue
    const metrics = dashboardRowsById.value.get(id)
    if (attentionOnly.value && metrics?.analysisState !== 'findings') continue
    const tags = props.workspaceTags(id)
    if (query) {
      const haystack = [
        workspace.id,
        workspace.name,
        workspace.sourceWorkspaceId ?? '',
        workspace.startStep,
        workspace.endStep,
        stepLabel(workspace.startStep),
        stepLabel(workspace.endStep),
        metrics?.statusLabel ?? '',
        metrics?.analysisLabel ?? '',
        metrics?.signoffLabel ?? '',
        ...tags,
      ]
        .join(' ')
        .toLocaleLowerCase()
      if (!haystack.includes(query)) continue
    }
    const lineageNode = lineageById.value.get(id)
    const parentId = lineageNode?.parentId ?? workspace.sourceWorkspaceId ?? null
    entries.push({
      workspace,
      metrics,
      depth: viewMode.value === 'tree' ? Math.min(lineageNode?.depth ?? 0, 8) : 0,
      isChild: viewMode.value === 'tree' && Boolean(lineageNode?.parentId),
      parentLabel: parentId,
      branchStep: lineageNode?.branchFrom?.source_step || workspace.branchStep || null,
      tags,
    })
  }
  return entries
})

const hasActiveFilter = computed(
  () => Boolean(searchQuery.value.trim()) || attentionOnly.value,
)

const selectedPopoverWorkspace = computed(
  () => workspaceById.value.get(props.popoverWorkspaceId) ?? null,
)
const openMenuWorkspace = computed(() =>
  props.openMenuWorkspaceId
    ? (workspaceById.value.get(props.openMenuWorkspaceId) ?? null)
    : null,
)
const openMenuMetrics = computed(() =>
  props.openMenuWorkspaceId
    ? dashboardRowsById.value.get(props.openMenuWorkspaceId)
    : undefined,
)

function toggleSort(key: MetricTableSortKey) {
  if (viewMode.value === 'tree') {
    viewMode.value = 'flat'
  }
  sortState.value = nextMetricSortState(sortState.value, key)
}

function sortIconClass(direction: MetricTableSortDirection): string {
  return direction === 'asc' ? 'ri-arrow-up-s-fill' : 'ri-arrow-down-s-fill'
}

function resetFilters() {
  searchQuery.value = ''
  attentionOnly.value = false
}

function isChecked(id: string): boolean {
  return checkedIds.value.includes(id)
}

function toggleChecked(id: string) {
  if (checkedIds.value.includes(id)) {
    checkedIds.value = checkedIds.value.filter((item) => item !== id)
    return
  }
  if (checkedIds.value.length >= 2) return
  checkedIds.value = [...checkedIds.value, id]
}

function triggerParamCompare() {
  if (checkedIds.value.length !== 2) return
  emit('compare-params', checkedIds.value[0]!, checkedIds.value[1]!)
}

function isBaselineWorkspace(
  workspaceId: string,
  metrics?: DashboardWorkspaceRow,
): boolean {
  return Boolean(
    metrics?.isBaseline ||
    (props.baselineWorkspaceId && props.baselineWorkspaceId === workspaceId),
  )
}

function canSetBaseline(
  workspace: ProjectWorkspace,
  metrics?: DashboardWorkspaceRow,
): boolean {
  return (
    !props.mutationsDisabled &&
    workspace.status !== 'archived' &&
    !isBaselineWorkspace(workspace.id, metrics)
  )
}

function handleToggleMenu(workspaceId: string, event: MouseEvent) {
  const trigger = event.currentTarget as HTMLElement | null
  if (trigger) {
    const rect = trigger.getBoundingClientRect()
    const viewportHeight = window.innerHeight || 900
    const viewportWidth = window.innerWidth || 1280
    // The expanded terminal covers the viewport below Project Hub.
    const hub = trigger.closest('.project-hub')?.getBoundingClientRect()
    const spaceBelow =
      Math.min(viewportHeight, hub?.bottom || viewportHeight) - rect.bottom - 12
    const spaceAbove = rect.top - Math.max(0, hub?.top ?? 0) - 12
    const maxMenuHeight = 480
    const placeAbove = spaceBelow < maxMenuHeight && spaceAbove > spaceBelow
    menuPlacedAbove.value = placeAbove
    const rightOffset = Math.max(8, viewportWidth - rect.right)
    const maxHeight = Math.min(maxMenuHeight, placeAbove ? spaceAbove : spaceBelow)
    menuFixedStyle.value = placeAbove
      ? {
          position: 'fixed',
          right: `${rightOffset}px`,
          bottom: `${Math.max(8, viewportHeight - rect.top + 6)}px`,
          top: 'auto',
          maxHeight: `${maxHeight}px`,
          zIndex: '1200',
        }
      : {
          position: 'fixed',
          right: `${rightOffset}px`,
          top: `${Math.min(viewportHeight - 40, rect.bottom + 6)}px`,
          bottom: 'auto',
          maxHeight: `${maxHeight}px`,
          zIndex: '1200',
        }
  }
  emit('toggle-menu', workspaceId, event)
}

function handleTableScroll() {
  if (props.openMenuWorkspaceId) {
    emit('close-menu')
  }
}

function issueCellTitle(row: DashboardWorkspaceRow): string {
  if (row.analysisState === 'findings') {
    return `${row.blockingCount} blocking · ${row.findingCount} total findings`
  }
  if (row.analysisState === 'clean') return 'No open findings reported'
  if (row.analysisState === 'incomplete') return 'Analysis incomplete'
  return 'No analysis data'
}

function metricCellTitle(
  workspaceId: string,
  metricLabel: string,
  point: ProjectMetricPoint,
): string {
  return `${workspaceId} · ${metricLabel}: ${point.label}`
}

function stepStatusClass(status: ProjectStepStatus): string {
  const map: Record<ProjectStepStatus, string> = {
    success: 'step-success',
    warning: 'step-warning',
    reused: 'step-reused',
    skipped: 'step-skipped',
    unstart: 'step-unstart',
    running: 'step-running',
    failed: 'step-failed',
    cancelled: 'step-unstart',
  }
  return map[status]
}
</script>

<template>
  <section class="project-workspaces-panel" aria-labelledby="project-workspaces-title">
    <header class="project-workspaces-header">
      <div class="workspaces-title-group">
        <h3 id="project-workspaces-title">{{ hubT('workspaces') }}</h3>
        <span class="hub-pill tabular-nums">
          <template v-if="hasActiveFilter">
            {{ visibleEntries.length }}/{{ project.workspaces.length }}
          </template>
          <template v-else>{{ project.workspaces.length }}</template>
        </span>
      </div>

      <div v-if="project.workspaces.length" class="workspaces-toolbar">
        <label class="workspaces-search">
          <i class="ri-search-line" aria-hidden="true"></i>
          <input
            v-model="searchQuery"
            type="search"
            :placeholder="hubT('searchWorkspacesPlaceholder')"
            :aria-label="hubT('searchWorkspacesPlaceholder')"
          />
        </label>

        <button
          v-if="isBackend"
          type="button"
          class="workspaces-tool-btn"
          :class="{ selected: attentionOnly }"
          :aria-pressed="attentionOnly"
          @click="attentionOnly = !attentionOnly"
        >
          {{ hubT('attentionOnly') }}
        </button>

        <button
          v-if="hasActiveFilter"
          type="button"
          class="workspaces-tool-btn"
          @click="resetFilters"
        >
          {{ hubT('resetFilters') }}
        </button>

        <div
          v-if="hasBranchingLineage"
          class="workspaces-view-toggle"
          role="group"
          :aria-label="hubT('viewMode')"
        >
          <button
            type="button"
            class="workspaces-tool-btn"
            :class="{ selected: viewMode === 'flat' }"
            :aria-pressed="viewMode === 'flat'"
            @click="viewMode = 'flat'"
          >
            <i class="ri-list-check-2" aria-hidden="true"></i>
            <span>{{ hubT('flatView') }}</span>
          </button>
          <button
            type="button"
            class="workspaces-tool-btn"
            :class="{ selected: viewMode === 'tree' }"
            :aria-pressed="viewMode === 'tree'"
            @click="viewMode = 'tree'"
          >
            <i class="ri-node-tree" aria-hidden="true"></i>
            <span>{{ hubT('treeView') }}</span>
          </button>
        </div>

        <div v-if="showCompareCheckboxes" class="workspaces-compare-group">
          <button
            type="button"
            class="workspaces-tool-btn workspaces-compare-btn"
            :class="{ ready: checkedIds.length === 2 }"
            :disabled="checkedIds.length !== 2"
            :title="hubT('selectTwoForDiff')"
            @click="triggerParamCompare"
          >
            <i class="ri-git-commit-line" aria-hidden="true"></i>
            <span>{{
              checkedIds.length === 2
                ? hubT('compareParams')
                : hubT('compareParamsCount', { count: checkedIds.length })
            }}</span>
          </button>
          <button
            v-if="checkedIds.length > 0"
            type="button"
            class="workspaces-tool-btn"
            @click="checkedIds = []"
          >
            {{ hubT('clearSelection') }}
          </button>
        </div>
      </div>
    </header>

    <div
      v-if="project.workspaces.length && visibleEntries.length"
      class="workspaces-table-scroll"
      :aria-label="t('projectsViewProjectWorkspaces')"
      @scroll.passive="handleTableScroll"
    >
      <table class="workspaces-unified-table">
        <thead>
          <tr>
            <th v-if="showCompareCheckboxes" scope="col" class="ws-col-check">
              <span class="sr-only">{{ hubT('compareParams') }}</span>
            </th>
            <th
              scope="col"
              class="ws-col-workspace"
              :aria-sort="
                isBackend ? metricSortAriaValue(sortState, 'workspace') : undefined
              "
            >
              <button
                v-if="isBackend"
                type="button"
                class="ws-sort-btn"
                :class="{ sorted: sortState?.key === 'workspace' }"
                :title="hubT('sortByColumn', { label: hubT('colWorkspace') })"
                @click="toggleSort('workspace')"
              >
                <span>{{ hubT('colWorkspace') }}</span>
                <i
                  v-if="sortState?.key === 'workspace'"
                  :class="sortIconClass(sortState.direction)"
                  aria-hidden="true"
                ></i>
              </button>
              <span v-else>{{ hubT('colWorkspace') }}</span>
            </th>
            <th
              scope="col"
              class="ws-col-status"
              :aria-sort="
                isBackend ? metricSortAriaValue(sortState, 'progress') : undefined
              "
            >
              <button
                v-if="isBackend"
                type="button"
                class="ws-sort-btn"
                :class="{ sorted: sortState?.key === 'progress' }"
                :title="hubT('sortByColumn', { label: hubT('colStatus') })"
                @click="toggleSort('progress')"
              >
                <span>{{ hubT('colStatus') }}</span>
                <i
                  v-if="sortState?.key === 'progress'"
                  :class="sortIconClass(sortState.direction)"
                  aria-hidden="true"
                ></i>
              </button>
              <span v-else>{{ hubT('colStatus') }}</span>
            </th>
            <template v-if="isBackend">
              <th
                scope="col"
                class="ws-col-num"
                :aria-sort="metricSortAriaValue(sortState, 'score')"
              >
                <button
                  type="button"
                  class="ws-sort-btn is-right"
                  :class="{ sorted: sortState?.key === 'score' }"
                  :title="hubT('sortByColumn', { label: hubT('colQor') })"
                  @click="toggleSort('score')"
                >
                  <span>{{ hubT('colQor') }}</span>
                  <i
                    v-if="sortState?.key === 'score'"
                    :class="sortIconClass(sortState.direction)"
                    aria-hidden="true"
                  ></i>
                </button>
              </th>
              <th
                scope="col"
                class="ws-col-num"
                :aria-sort="metricSortAriaValue(sortState, 'issues')"
              >
                <button
                  type="button"
                  class="ws-sort-btn is-right"
                  :class="{ sorted: sortState?.key === 'issues' }"
                  :title="hubT('sortByColumn', { label: hubT('colIssues') })"
                  @click="toggleSort('issues')"
                >
                  <span>{{ hubT('colIssues') }}</span>
                  <i
                    v-if="sortState?.key === 'issues'"
                    :class="sortIconClass(sortState.direction)"
                    aria-hidden="true"
                  ></i>
                </button>
              </th>
              <th
                scope="col"
                class="ws-col-signoff"
                :aria-sort="metricSortAriaValue(sortState, 'signoff')"
              >
                <button
                  type="button"
                  class="ws-sort-btn"
                  :class="{ sorted: sortState?.key === 'signoff' }"
                  :title="hubT('sortByColumn', { label: hubT('colSignoff') })"
                  @click="toggleSort('signoff')"
                >
                  <span>{{ hubT('colSignoff') }}</span>
                  <i
                    v-if="sortState?.key === 'signoff'"
                    :class="sortIconClass(sortState.direction)"
                    aria-hidden="true"
                  ></i>
                </button>
              </th>
              <th
                v-for="metric in dashboardMetricRows"
                :key="metric.id"
                scope="col"
                class="ws-col-metric"
                :class="{ 'is-sparse': !metricHasComparableData(metric) }"
                :aria-sort="metricSortAriaValue(sortState, metric.id)"
              >
                <button
                  type="button"
                  class="ws-sort-btn is-right"
                  :class="{ sorted: sortState?.key === metric.id }"
                  :title="hubT('sortByColumn', { label: metric.label })"
                  @click="toggleSort(metric.id)"
                >
                  <span>{{ metric.label }}</span>
                  <i
                    v-if="sortState?.key === metric.id"
                    :class="sortIconClass(sortState.direction)"
                    aria-hidden="true"
                  ></i>
                </button>
              </th>
            </template>
            <th scope="col" class="ws-col-actions">
              <span>{{ hubT('colActions') }}</span>
            </th>
          </tr>
        </thead>

        <tbody>
          <tr
            v-for="entry in visibleEntries"
            :key="entry.workspace.id"
            class="workspace-tree-row-shell"
            :class="{
              selected: entry.workspace.id === selectedWorkspaceId,
              'is-checked': isChecked(entry.workspace.id),
            }"
            :data-project-id="project.id"
            :data-workspace-id="entry.workspace.id"
          >
            <td v-if="showCompareCheckboxes" class="ws-col-check">
              <input
                type="checkbox"
                class="ws-compare-checkbox"
                :checked="isChecked(entry.workspace.id)"
                :disabled="!isChecked(entry.workspace.id) && checkedIds.length >= 2"
                :aria-label="hubT('selectForParamCompare', { id: entry.workspace.id })"
                @change="toggleChecked(entry.workspace.id)"
              />
            </td>

            <td class="ws-col-workspace">
              <div
                class="ws-identity-cell"
                :class="{ 'is-lineage-child': entry.isChild }"
                :style="{ '--ws-depth': entry.depth }"
              >
                <button
                  type="button"
                  class="workspace-tree-row"
                  :class="{ selected: entry.workspace.id === selectedWorkspaceId }"
                  :aria-pressed="entry.workspace.id === selectedWorkspaceId"
                  :title="entry.workspace.workspacePath || entry.workspace.id"
                  @click="emit('select-workspace', entry.workspace.id)"
                >
                  <span class="workspace-identity">
                    <strong data-user-content class="font-mono-tech">{{
                      entry.workspace.id
                    }}</strong>
                    <i
                      v-if="isBaselineWorkspace(entry.workspace.id, entry.metrics)"
                      class="ri-star-fill workspace-baseline-icon"
                      :title="hubT('baseline')"
                      :aria-label="hubT('baseline')"
                      role="img"
                    ></i>
                    <em v-if="entry.metrics?.isRecommended" class="ws-badge is-best">{{
                      ui('best')
                    }}</em>
                    <i
                      v-if="isPinned(entry.workspace.id)"
                      class="ri-lock-line workspace-lock-icon"
                      :title="hubT('pinned')"
                      :aria-label="hubT('pinned')"
                      role="img"
                    ></i>
                  </span>
                  <span class="ws-submeta">
                    <small
                      >{{ stepLabel(entry.workspace.startStep) }} →
                      {{ stepLabel(entry.workspace.endStep) }}</small
                    >
                    <small v-if="entry.parentLabel" class="workspace-fork-origin">
                      · {{ t('projectsViewFrom') }} {{ entry.parentLabel
                      }}<template v-if="entry.branchStep">
                        @ {{ stepLabel(entry.branchStep) }}</template
                      >
                    </small>
                    <span v-for="tag in entry.tags" :key="tag" class="ws-tag-chip">{{
                      tag
                    }}</span>
                  </span>
                </button>
              </div>
            </td>

            <td class="ws-col-status">
              <div class="ws-status-cell">
                <ProjectExecutionStatus
                  v-if="executionOperations(entry.workspace.id).length > 0"
                  :operations="executionOperations(entry.workspace.id)"
                  :flow-hint="flowHint(entry.workspace)"
                />
                <ProjectResultStatus
                  v-else
                  :hint="flowHint(entry.workspace)"
                  :result-state="entry.workspace.resultState"
                />
                <div
                  v-if="isBackend && entry.metrics && entry.metrics.stepsTotal > 0"
                  class="ws-progress-meta tabular-nums"
                >
                  <span>{{ entry.metrics.stepsLabel }}</span>
                  <span class="ws-minibar" aria-hidden="true">
                    <i :style="{ width: `${entry.metrics.stepsPercent}%` }"></i>
                  </span>
                </div>
              </div>
            </td>

            <template v-if="isBackend">
              <td
                class="ws-col-num ws-score-cell tabular-nums"
                :class="entry.metrics ? dashboardToneClass(entry.metrics.scoreTone) : ''"
              >
                {{ entry.metrics?.score ?? '—' }}
              </td>

              <td
                class="ws-col-num ws-issues-cell tabular-nums"
                :title="entry.metrics ? issueCellTitle(entry.metrics) : undefined"
              >
                <template v-if="entry.metrics?.analysisState === 'findings'">
                  <span
                    class="ws-issue-count"
                    :class="
                      entry.metrics.blockingCount > 0 ? 'is-critical' : 'is-neutral'
                    "
                    >{{ entry.metrics.blockingCount }}</span
                  >
                  <span class="ws-issue-total">/{{ entry.metrics.findingCount }}</span>
                </template>
                <span
                  v-else
                  class="ws-issue-count"
                  :class="{
                    'is-clean': entry.metrics?.analysisState === 'clean',
                    'is-neutral': entry.metrics?.analysisState !== 'clean',
                  }"
                  >{{ entry.metrics?.analysisLabel ?? '—' }}</span
                >
              </td>

              <td class="ws-col-signoff">
                <span
                  v-if="entry.metrics"
                  class="ws-signoff-pill"
                  :class="dashboardToneClass(entry.metrics.signoffTone)"
                >
                  {{ entry.metrics.signoffLabel }}
                </span>
                <span v-else class="ws-muted">—</span>
              </td>

              <td
                v-for="cell in entry.metrics?.cells ?? []"
                :key="`${entry.workspace.id}-${cell.metric.id}`"
                class="ws-col-metric tabular-nums"
                :class="[
                  metricValueClass(cell.point.state),
                  { 'is-sparse': !metricHasComparableData(cell.metric) },
                ]"
                :title="
                  metricCellTitle(entry.workspace.id, cell.metric.label, cell.point)
                "
              >
                {{ cell.point.label }}
              </td>
            </template>

            <td class="ws-col-actions">
              <div
                class="workspace-tree-actions"
                :aria-label="
                  t('projectsViewActionsForName', { name: entry.workspace.id })
                "
              >
                <button
                  type="button"
                  class="workspace-open-action row-primary-action"
                  :title="
                    t('projectsViewOpenWorkspaceName', { name: entry.workspace.id })
                  "
                  :aria-label="
                    t('projectsViewOpenWorkspaceName', { name: entry.workspace.id })
                  "
                  @click="emit('open-workspace', entry.workspace)"
                >
                  <span>{{ hubT('openShort') }}</span>
                  <i class="ri-arrow-right-up-line" aria-hidden="true"></i>
                </button>
                <button
                  type="button"
                  class="circle-action row-action-menu-trigger"
                  :aria-expanded="openMenuWorkspaceId === entry.workspace.id"
                  :aria-label="
                    t('projectsViewMoreActionsForName', { name: entry.workspace.id })
                  "
                  aria-haspopup="menu"
                  @click="handleToggleMenu(entry.workspace.id, $event)"
                >
                  <i class="ri-more-2-fill" aria-hidden="true"></i>
                </button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div
      v-if="openMenuWorkspace"
      class="row-action-menu"
      :class="{ 'row-action-menu--above': menuPlacedAbove }"
      :style="menuFixedStyle"
      role="group"
      :aria-label="t('projectsViewMoreActionsForName', { name: openMenuWorkspace.id })"
    >
      <template v-if="isBackend">
        <span class="row-action-menu-section">{{ hubT('execution') }}</span>
        <button
          v-for="action in executionActions(openMenuWorkspace)"
          :key="action"
          class="row-action-menu-item"
          type="button"
          :disabled="isActionDisabled(openMenuWorkspace, action)"
          @click="emit('dispatch-menu', openMenuWorkspace, action)"
        >
          {{ hubT(action) }}
        </button>
        <div class="row-action-menu-divider" />
        <span class="row-action-menu-section">{{ hubT('branchCompare') }}</span>
        <button
          class="row-action-menu-item"
          type="button"
          :disabled="isActionDisabled(openMenuWorkspace, 'forkWorkspace')"
          @click="emit('dispatch-menu', openMenuWorkspace, 'forkWorkspace')"
        >
          {{ hubT('forkWorkspace') }}
        </button>
        <button
          type="button"
          class="row-action-menu-item workspace-flow-trigger"
          :disabled="mutationsDisabled"
          @click="emit('toggle-flow-popover', openMenuWorkspace.id)"
        >
          <i class="ri-git-branch-line" aria-hidden="true"></i>
          <span>{{ t('projectsViewCreateFromOutput') }}</span>
        </button>
        <button
          type="button"
          class="row-action-menu-item"
          :disabled="!canSetBaseline(openMenuWorkspace, openMenuMetrics)"
          @click="emit('set-baseline', openMenuWorkspace.id)"
        >
          <i class="ri-star-line" aria-hidden="true"></i>
          <span>{{
            isBaselineWorkspace(openMenuWorkspace.id, openMenuMetrics)
              ? hubT('alreadyBaseline')
              : hubT('setBaseline')
          }}</span>
        </button>
        <div class="row-action-menu-divider" />
        <span class="row-action-menu-section">{{ hubT('maintenance') }}</span>
        <button
          v-for="action in [
            'refreshConfig',
            'resetFlow',
            'exportSignoff',
            'archiveWorkspace',
          ] as const"
          :key="action"
          type="button"
          class="row-action-menu-item"
          :disabled="isActionDisabled(openMenuWorkspace, action)"
          @click="emit('dispatch-menu', openMenuWorkspace, action)"
        >
          {{ hubT(action) }}
        </button>
      </template>
      <button
        type="button"
        class="row-action-menu-item danger"
        :disabled="
          mutationsDisabled ||
          isDeleteLocked(openMenuWorkspace) ||
          isPinned(openMenuWorkspace.id)
        "
        :title="isPinned(openMenuWorkspace.id) ? hubT('unlock') : undefined"
        @click="emit('delete-workspace', openMenuWorkspace.id)"
      >
        <i class="ri-delete-bin-line" aria-hidden="true"></i>
        <span>{{ t('projectsViewDeleteWorkspace') }}</span>
      </button>
      <button
        type="button"
        class="row-action-menu-item"
        :disabled="!openMenuWorkspace.workspacePath"
        :title="openMenuWorkspace.workspacePath"
        @click="emit('goto-directory', openMenuWorkspace.workspacePath)"
      >
        <i class="ri-terminal-box-line" aria-hidden="true"></i>
        <span>{{ hubT('goto') }}</span>
      </button>
    </div>

    <div
      v-if="popoverWorkspaceId && selectedPopoverWorkspace"
      class="workspace-flow-popover workspace-flow-popover--floating"
      :class="{ 'workspace-flow-popover--above': popoverAbove }"
      :style="popoverStyle"
      role="dialog"
      :aria-label="t('projectsViewWorkspaceFlowSteps')"
    >
      <header>
        <strong>{{ t('projectsViewWorkspaceFlowSteps') }}</strong>
        <small
          >{{ selectedPopoverWorkspace.id }} ·
          {{ stepLabel(selectedPopoverWorkspace.startStep) }} ->
          {{ stepLabel(selectedPopoverWorkspace.endStep) }}</small
        >
      </header>
      <p v-if="popoverBranchRows.status === 'loading'" class="popover-step-empty">
        {{ t('projectsViewLoadingStepOutputs') }}
      </p>
      <p v-else-if="popoverBranchRows.status === 'error'" class="popover-step-empty">
        {{ t('projectsViewStepOutputsUnavailable') }}
        <button
          type="button"
          class="popover-step-retry"
          @click="emit('retry-step-outputs')"
        >
          {{ t('retry') }}
        </button>
      </p>
      <p v-else-if="!popoverBranchRows.rows.length" class="popover-step-empty">
        {{ t('projectsViewNoCommittedFlowSteps') }}
      </p>
      <button
        v-for="row in popoverBranchRows.rows"
        :key="`${selectedPopoverWorkspace.id}-${row.step}`"
        type="button"
        class="popover-step-row"
        :disabled="!row.canCreateWorkspace"
        @click.stop="
          row.canCreateWorkspace &&
          emit('start-from-popover-step', selectedPopoverWorkspace.id, row)
        "
      >
        <span>{{ stepLabel(row.step) }}</span>
        <em :class="stepStatusClass(row.status)">{{ row.label }}</em>
        <span v-if="row.canCreateWorkspace" class="popover-step-add">
          <i class="ri-add-line"></i>
        </span>
      </button>
    </div>

    <div
      v-if="project.workspaces.length && !visibleEntries.length"
      class="workspace-tree-empty"
    >
      <p class="hub-note">{{ ui('No matching workspaces.') }}</p>
      <button type="button" class="workspaces-tool-btn" @click="resetFilters">
        {{ hubT('resetFilters') }}
      </button>
    </div>

    <div v-if="!project.workspaces.length" class="workspace-tree-empty">
      <strong>{{ hubT('noWorkspaces') }}</strong>
      <div class="project-toolbar-actions">
        <button
          type="button"
          class="project-toolbar-action primary"
          :disabled="mutationsDisabled"
          @click="emit('create-workspace')"
        >
          {{ t('projectsViewNewWorkspace') }}
        </button>
        <button
          type="button"
          class="project-toolbar-action"
          :disabled="mutationsDisabled"
          @click="emit('import-workspace')"
        >
          {{ t('projectsViewImportWorkspace') }}
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped src="./ProjectWorkspacesTable.css"></style>
