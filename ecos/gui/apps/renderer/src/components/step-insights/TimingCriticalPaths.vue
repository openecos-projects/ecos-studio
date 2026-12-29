<template>
  <section
    v-if="criticalPaths && (criticalPaths.setup.length || criticalPaths.hold.length)"
    class="timing-paths-card"
  >
    <header class="timing-subheader">
      <div>
        <h3>{{ t('timingCriticalPathsCriticalPaths') }}</h3>
        <span class="timing-hint">{{
          t('timingCriticalPathsWorstSlackFirstStageDelayWaterfall')
        }}</span>
      </div>
      <div class="timing-controls">
        <div v-if="pathGroups.length > 1" class="timing-group-tabs" role="tablist">
          <button
            type="button"
            class="timing-chip"
            :class="{ 'is-active': activeGroup === 'all' }"
            @click="setGroup('all')"
          >
            {{ label('All', '全部') }} ({{ allItems.length }})
          </button>
          <button
            v-for="group in pathGroups"
            :key="group.id"
            type="button"
            class="timing-chip"
            :class="{ 'is-active': activeGroup === group.id }"
            @click="setGroup(group.id)"
          >
            {{ group.id === 'setup' ? ui('Setup') : ui('Hold') }} ({{
              group.paths.length
            }})
          </button>
        </div>
        <input
          v-model="query"
          type="search"
          class="timing-search"
          :placeholder="label('Filter paths, pins, corners…', '筛选路径、引脚、Corner…')"
          :aria-label="label('Filter timing paths', '筛选时序路径')"
        />
        <select
          v-model.number="pageSize"
          class="timing-page-size"
          :aria-label="label('Paths per page', '每页路径数')"
        >
          <option :value="25">25 / {{ label('page', '页') }}</option>
          <option :value="50">50 / {{ label('page', '页') }}</option>
          <option :value="100">100 / {{ label('page', '页') }}</option>
        </select>
        <div class="timing-pager">
          <button
            type="button"
            class="timing-chip"
            :disabled="currentPage <= 1"
            @click="page = Math.max(1, currentPage - 1)"
          >
            {{ label('Prev', '上一页') }}
          </button>
          <span class="timing-pager-info tabular-nums"
            >{{ currentPage }} / {{ totalPages }}</span
          >
          <button
            type="button"
            class="timing-chip"
            :disabled="currentPage >= totalPages"
            @click="page = Math.min(totalPages, currentPage + 1)"
          >
            {{ label('Next', '下一页') }}
          </button>
        </div>
      </div>
    </header>

    <p v-if="truncationNote" class="timing-truncation-note">
      <i class="ri-information-line" aria-hidden="true" />
      <span>{{ truncationNote }}</span>
    </p>

    <p v-if="!filteredItems.length" class="timing-empty">
      {{
        label(
          'No timing paths match the current filter.',
          '当前筛选条件下无匹配时序路径。',
        )
      }}
    </p>

    <div v-else class="timing-split-pane">
      <!-- Left pane: paginated path master list (renders ONLY current page) -->
      <div class="timing-master-pane">
        <ul
          class="timing-path-list"
          role="listbox"
          :aria-label="t('timingCriticalPathsCriticalPaths')"
        >
          <li
            v-for="item in pagedItems"
            :key="item.key"
            class="timing-path-row timing-path-card"
            :class="{
              'is-selected': selectedItem?.key === item.key,
              'layout-match':
                selection?.instanceName &&
                item.path.stages.some(
                  (s) => stageInstance(s.pin) === selection?.instanceName,
                ),
            }"
            role="option"
            :aria-selected="selectedItem?.key === item.key"
            @click="selectedKey = item.key"
          >
            <div class="timing-path-row-main">
              <div class="timing-path-row-top">
                <span class="timing-badge" :class="`is-${item.groupId}`">{{
                  item.groupId.toUpperCase()
                }}</span>
                <strong>{{
                  item.path.id.split(':').slice(1).join(':') || item.path.id
                }}</strong>
                <span class="timing-slack" :class="slackClass(item.path.slackNs)"
                  >{{ formatSlack(item.path.slackNs) }} ns</span
                >
              </div>
              <div class="timing-path-row-meta">
                <small
                  >{{ item.path.stageCount }} {{ t('timingCriticalPathsStages') }}
                  {{ item.path.corner }}</small
                >
                <small v-if="item.path.pathGroup"
                  >{{ t('timingCriticalPathsGroup') }} {{ item.path.pathGroup }}</small
                >
              </div>
              <span
                v-if="item.path.startPoint || item.path.endPoint"
                class="timing-path-endpoints"
                >{{ item.path.startPoint || '—' }} → {{ item.path.endPoint || '—' }}</span
              >
            </div>
            <div class="timing-path-row-actions">
              <button
                v-if="focusPath"
                type="button"
                class="timing-path-focus"
                :title="t('chipViewerHighlight')"
                :aria-label="t('chipViewerHighlight')"
                @click.stop="focusPath(item.path)"
              >
                <i class="ri-focus-3-line" aria-hidden="true" />
              </button>
              <button
                v-if="item.path.slackNs !== null && item.path.slackNs < 0"
                type="button"
                class="timing-path-focus"
                :title="t('askCopilot')"
                :aria-label="t('askCopilot')"
                @click.stop="diagnosePath(item.groupId, item.path)"
              >
                <i class="ri-sparkling-2-line" aria-hidden="true" />
              </button>
            </div>
          </li>
        </ul>
      </div>

      <!-- Right pane: detail waterfall + stage table for the SINGLE selected path -->
      <aside v-if="selectedItem" class="timing-detail-pane">
        <header class="timing-detail-header">
          <div>
            <div class="timing-path-row-top">
              <span class="timing-badge" :class="`is-${selectedItem.groupId}`">{{
                selectedItem.groupId.toUpperCase()
              }}</span>
              <strong>{{
                selectedItem.path.id.split(':').slice(1).join(':') || selectedItem.path.id
              }}</strong>
              <span class="timing-slack" :class="slackClass(selectedItem.path.slackNs)"
                >{{ formatSlack(selectedItem.path.slackNs) }} ns</span
              >
            </div>
            <p class="timing-detail-meta">
              {{ selectedItem.path.stageCount }} {{ t('timingCriticalPathsStages') }}
              <template v-if="selectedItem.path.corner">
                · {{ selectedItem.path.corner }}</template
              >
              <template v-if="selectedItem.path.pathGroup">
                · {{ t('timingCriticalPathsGroup') }}
                {{ selectedItem.path.pathGroup }}</template
              >
            </p>
            <p
              v-if="selectedItem.path.startPoint || selectedItem.path.endPoint"
              class="timing-path-endpoints"
            >
              {{ selectedItem.path.startPoint || '—' }} →
              {{ selectedItem.path.endPoint || '—' }}
            </p>
          </div>
        </header>

        <div class="timing-path-waterfall" aria-hidden="true">
          <span
            v-for="(stage, index) in selectedItem.path.stages"
            :key="`${selectedItem.key}-${index}`"
            :style="{ flexGrow: Math.max(stage.delayNs ?? 0, 0.01) }"
            :title="stageTitle(stage, index)"
          />
        </div>

        <div class="timing-path-stage-scroll">
          <table
            class="timing-path-stages"
            :aria-label="
              t('timingCriticalPathsPathStages', { path: selectedItem.path.id })
            "
          >
            <thead>
              <tr>
                <th scope="col">{{ t('timingCriticalPathsPin') }}</th>
                <th scope="col">{{ t('timingCriticalPathsCell') }}</th>
                <th scope="col">{{ t('timingCriticalPathsDelayNs') }}</th>
                <th scope="col">{{ t('timingCriticalPathsArrivalNs') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(stage, index) in selectedItem.path.stages"
                :key="`${selectedItem.key}-stage-${index}`"
              >
                <td>
                  {{ stage.pin || t('timingCriticalPathsStageN', { n: index + 1 }) }}
                </td>
                <td>
                  <LayoutInspectButton
                    v-if="workspacePath && stageInstance(stage.pin)"
                    :workspace-path="workspacePath"
                    step="sta"
                    kind="instance"
                    :name="stageInstance(stage.pin)"
                    >{{ stage.cell || stageInstance(stage.pin) }}</LayoutInspectButton
                  ><template v-else>{{ stage.cell || '—' }}</template>
                </td>
                <td>{{ formatDelay(stage.delayNs) }}</td>
                <td>{{ formatDelay(stage.arrivalNs) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </aside>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'

import LayoutInspectButton from '@/components/LayoutInspectButton.vue'
import { stageInstance, layoutSelectionKey } from '../layoutProbe'
import { computed, inject, ref, watch } from 'vue'
import { useAskCopilot } from '@/composables/useAskCopilot'
import { useI18n } from '@/i18n'
import { useWorkbenchI18n } from '@/components/workbench-v2/workbenchV2I18n'
import type {
  StaCriticalPath,
  StaCriticalPathsModel,
  StaPathStage,
} from '../flow-insights/flowInsightsData'
import { formatDelay, formatSlack, slackClass } from './timingFormat'

const props = defineProps<{
  workspacePath?: string
  criticalPaths: StaCriticalPathsModel | null
  focusPath?: (path: StaCriticalPath) => void
  /** Corner attribution shown in the group titles, e.g. the worst-slack corner. */
  setupCorner?: string | null
  holdCorner?: string | null
}>()

const selection = inject(layoutSelectionKey, undefined)
const { t } = useI18n()
const { label } = useWorkbenchI18n()
const { askCopilot } = useAskCopilot()

const activeGroup = ref<'all' | 'setup' | 'hold'>('all')
const query = ref('')
const pageSize = ref(25)
const page = ref(1)
const selectedKey = ref<string | null>(null)

watch([activeGroup, query, pageSize], () => {
  page.value = 1
})

watch(
  () => props.criticalPaths,
  () => {
    page.value = 1
    selectedKey.value = null
  },
)

function setGroup(group: 'all' | 'setup' | 'hold'): void {
  activeGroup.value = group
}

function diagnosePath(type: string, path: StaCriticalPath) {
  askCopilot({
    title: path.id,
    workspacePath: props.workspacePath,
    prompt: t('askCopilotTimingPrompt', {
      type,
      corner: path.corner ?? '—',
      slack: path.slackNs ?? '—',
      start: path.startPoint || '—',
      end: path.endPoint || '—',
      stages: path.stageCount,
    }),
  })
}

const pathGroups = computed<
  Array<{ id: 'setup' | 'hold'; title: string; paths: StaCriticalPath[] }>
>(() => {
  const groups: Array<{ id: 'setup' | 'hold'; title: string; paths: StaCriticalPath[] }> =
    []
  if (props.criticalPaths?.setup.length) {
    groups.push({
      id: 'setup',
      title: `${t('timingWorstSetup')}${props.setupCorner ? ` @ ${props.setupCorner}` : ''}`,
      paths: props.criticalPaths.setup,
    })
  }
  if (props.criticalPaths?.hold.length) {
    groups.push({
      id: 'hold',
      title: `${t('timingWorstHold')}${props.holdCorner ? ` @ ${props.holdCorner}` : ''}`,
      paths: props.criticalPaths.hold,
    })
  }
  return groups
})

interface IndexedPathItem {
  key: string
  groupId: 'setup' | 'hold'
  groupTitle: string
  path: StaCriticalPath
}

const allItems = computed<IndexedPathItem[]>(() =>
  pathGroups.value.flatMap((group) =>
    group.paths.map((path, index) => ({
      key: `${group.id}:${index}:${path.id}`,
      groupId: group.id,
      groupTitle: group.title,
      path,
    })),
  ),
)

const filteredItems = computed<IndexedPathItem[]>(() => {
  const needle = query.value.trim().toLowerCase()
  return allItems.value.filter((item) => {
    if (activeGroup.value !== 'all' && item.groupId !== activeGroup.value) return false
    if (!needle) return true
    const p = item.path
    return (
      p.id.toLowerCase().includes(needle) ||
      (p.corner ?? '').toLowerCase().includes(needle) ||
      (p.pathGroup ?? '').toLowerCase().includes(needle) ||
      (p.startPoint ?? '').toLowerCase().includes(needle) ||
      (p.endPoint ?? '').toLowerCase().includes(needle)
    )
  })
})

const totalPages = computed(() =>
  Math.max(1, Math.ceil(filteredItems.value.length / pageSize.value)),
)
const currentPage = computed(() => Math.min(Math.max(1, page.value), totalPages.value))
const pagedItems = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value
  return filteredItems.value.slice(start, start + pageSize.value)
})
const selectedItem = computed<IndexedPathItem | null>(() => {
  const items = pagedItems.value
  if (!items.length) return null
  return items.find((item) => item.key === selectedKey.value) ?? items[0] ?? null
})

// Projection truncation truth: the preview carries issueCount/issuesTruncated;
// the GUI states the bound instead of assuming a tool-side path limit.
const truncationNote = computed(() => {
  const model = props.criticalPaths
  if (!model?.issuesTruncated) return ''
  const shown = model.setup.length + model.hold.length
  const total = model.issueCount
  return typeof total === 'number' && total > shown
    ? t('timingCriticalPathsShowingTheShownWorstSlackIssuesOf', { shown, total })
    : t('timingCriticalPathsShowingTheShownWorstSlackIssuesThe', { shown })
})

function stageTitle(stage: StaPathStage, index: number): string {
  const pin = stage.pin || t('timingCriticalPathsStageN', { n: index + 1 })
  const cell = stage.cell ? ` · ${stage.cell}` : ''
  return `${pin}${cell} · ${formatDelay(stage.delayNs)}`
}
</script>

<style scoped>
.timing-paths-card {
  background: color-mix(in srgb, var(--bg-primary) 74%, transparent);
  border: 1px solid var(--border-color);
  border-radius: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px;
}

.timing-subheader {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: space-between;
}

.timing-subheader h3 {
  color: var(--text-primary);
  font-size: 12px;
  margin: 0;
}

.timing-hint {
  color: var(--text-secondary);
  font-size: 10px;
}

.timing-controls {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.timing-group-tabs,
.timing-pager {
  align-items: center;
  display: inline-flex;
  gap: 4px;
}

.timing-chip,
.timing-search,
.timing-page-size {
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-primary);
  font-size: 11px;
  padding: 4px 8px;
}

.timing-chip {
  cursor: pointer;
}

.timing-chip.is-active {
  background: color-mix(in srgb, var(--accent-color) 16%, transparent);
  border-color: var(--accent-color);
  color: var(--accent-color);
}

.timing-chip:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.timing-search {
  min-width: 170px;
}

.timing-pager-info {
  color: var(--text-secondary);
  font-size: 11px;
  min-width: 44px;
  text-align: center;
}

.timing-truncation-note {
  align-items: center;
  background: color-mix(in srgb, var(--accent-color) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent-color) 30%, transparent);
  border-radius: 6px;
  color: var(--text-secondary);
  display: flex;
  font-size: 10px;
  gap: 6px;
  margin: 0;
  padding: 6px 8px;
}

.timing-empty {
  color: var(--text-secondary);
  font-size: 12px;
  margin: 8px 0;
  text-align: center;
}

.timing-split-pane {
  border-top: 1px solid var(--border-color);
  display: grid;
  gap: 12px;
  grid-template-columns: minmax(0, 1.15fr) minmax(300px, 1.1fr);
  padding-top: 8px;
}

.timing-master-pane {
  max-height: 460px;
  min-width: 0;
  overflow: auto;
}

.timing-path-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  list-style: none;
  margin: 0;
  padding: 0;
}

.timing-path-row {
  align-items: flex-start;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  cursor: pointer;
  display: flex;
  gap: 8px;
  justify-content: space-between;
  padding: 8px 10px;
}

.timing-path-row:hover {
  background: color-mix(in srgb, var(--accent-color) 6%, transparent);
}

.timing-path-row.is-selected {
  background: color-mix(in srgb, var(--accent-color) 12%, transparent);
  border-color: var(--accent-color);
}

.timing-path-row-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.timing-path-row-top {
  align-items: baseline;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.timing-path-row-top strong {
  color: var(--text-primary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.timing-path-row-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.timing-path-row-meta small,
.timing-detail-meta {
  color: var(--text-secondary);
  font-size: 11px;
  margin: 0;
}

.timing-path-row-actions {
  display: inline-flex;
  flex-shrink: 0;
  gap: 2px;
}

.timing-path-focus {
  border-radius: 4px;
  color: var(--accent-color);
  padding: 4px 6px;
}

.timing-badge {
  border-radius: 4px;
  font-size: 9px;
  font-weight: 700;
  padding: 1px 5px;
}

.timing-badge.is-setup {
  background: color-mix(in srgb, var(--accent-color) 16%, transparent);
  color: var(--accent-color);
}

.timing-badge.is-hold {
  background: color-mix(in srgb, var(--warning-color, #d97706) 16%, transparent);
  color: var(--warning-color, #d97706);
}

.timing-slack {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

.timing-slack.is-good {
  color: var(--success-color);
}

.timing-slack.is-bad {
  color: var(--danger-color);
}

.timing-slack.is-missing {
  color: var(--text-secondary);
}

.timing-path-endpoints {
  color: var(--text-secondary);
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  margin: 2px 0 0;
  overflow-wrap: anywhere;
}

.timing-detail-pane {
  background: color-mix(in srgb, var(--bg-secondary) 40%, transparent);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 460px;
  min-width: 0;
  overflow: hidden;
  padding: 10px 12px;
}

.timing-detail-header {
  border-bottom: 1px solid var(--border-color);
  padding-bottom: 8px;
}

.timing-path-waterfall {
  display: flex;
  flex-shrink: 0;
  gap: 1px;
  height: 10px;
  overflow: hidden;
}

.timing-path-waterfall span {
  background: color-mix(in srgb, var(--accent-color, #3b82f6) 70%, transparent);
  min-width: 2px;
}

.timing-path-waterfall span:nth-child(odd) {
  background: color-mix(in srgb, var(--accent-color, #3b82f6) 42%, transparent);
}

.timing-path-stage-scroll {
  flex: 1;
  overflow: auto;
}

.timing-path-stages {
  border-collapse: collapse;
  color: var(--text-secondary);
  font-size: 12px;
  width: 100%;
}

.timing-path-stages th,
.timing-path-stages td {
  border-bottom: 1px solid var(--border-color);
  padding: 6px 8px;
  text-align: left;
}

.timing-path-stages th {
  background: var(--bg-secondary);
  position: sticky;
  top: 0;
}

.timing-path-stages td:nth-child(n + 3) {
  font-variant-numeric: tabular-nums;
  text-align: right;
  white-space: nowrap;
}

@media (max-width: 900px) {
  .timing-split-pane {
    grid-template-columns: 1fr;
  }

  .timing-master-pane {
    max-height: 280px;
  }
}
</style>
<style scoped>
.layout-match {
  outline: 2px solid var(--accent-color, #278db5);
}
</style>

<style scoped>
.timing-path-stages tbody tr {
  position: relative;
}
.timing-path-stages tbody tr :deep(button::after) {
  content: '';
  position: absolute;
  inset: 0;
  cursor: pointer;
}
</style>
