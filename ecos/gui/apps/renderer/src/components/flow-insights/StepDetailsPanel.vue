<template>
  <div class="insight-module step-details-panel">
    <div v-if="loading" class="insight-empty">
      {{ t('stepDetailsPanelLoading') }} {{ title }}…
    </div>
    <div v-else-if="error" class="insight-empty is-error">{{ error }}</div>
    <div v-else-if="!summary" class="insight-empty">
      {{ emptyMessage ?? t('analysisNoResults') }}
    </div>
    <template v-else>
      <header class="step-details-header">
        <div>
          <p class="step-details-eyebrow">{{ source }}</p>
          <h3>{{ title }}</h3>
        </div>
        <div
          v-if="summary.violationCount !== null"
          class="step-details-violation-count"
          :class="summary.violationCount === 0 ? 'is-clean' : 'is-dirty'"
        >
          <strong>{{ summary.violationCount }}</strong>
          <span>{{
            summary.violationCount === 0
              ? t('stepDetailsPanelViolationsClean')
              : t('drcPanelViolations')
          }}</span>
        </div>
      </header>

      <p v-if="summary.truncated" class="step-details-notice" role="status">
        <i class="ri-information-line" aria-hidden="true" />
        <span>
          {{
            label(
              `Showing bounded preview of ${summary.violationCount ?? 'many'} total records. Inspect full spatial violations in Chip Viewer.`,
              `当前展示总计 ${summary.violationCount ?? '多项'} 条记录的有界预览，完整空间违例请在 Chip Viewer 中查看。`,
            )
          }}
          <code v-if="summary.detailArtifact" class="step-details-artifact">{{
            summary.detailArtifact
          }}</code>
        </span>
      </p>

      <p v-if="!summary.sections.length" class="insight-empty">
        {{ t('stepDetailsEmpty', { source }) }}
      </p>

      <template v-else>
        <!-- Upper region: Summary tables (Entity, Connectivity, Distribution, Counters) -->
        <div v-if="summarySections.length" class="step-details-summary-grid">
          <section
            v-for="section in summarySections"
            :key="section.id"
            class="step-details-section"
          >
            <header class="step-details-section-header">
              <h4>{{ caption(section.title) }}</h4>
              <span>{{ rowSummary(section.rows.length) }}</span>
            </header>
            <div v-if="section.rows.length" class="step-details-table-scroll">
              <table class="step-details-table">
                <thead>
                  <tr>
                    <th
                      v-for="column in section.columns"
                      :key="column.key"
                      :title="column.key"
                    >
                      {{ caption(column.label) }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(row, rowIndex) in section.rows" :key="rowIndex">
                    <td v-for="(cell, cellIndex) in row" :key="cellIndex">
                      {{
                        section.columns[cellIndex]?.key === 'field' ? caption(cell) : cell
                      }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p v-else class="step-details-section-empty">
              {{ caption(section.emptyLabel) }}
            </p>
          </section>
        </div>

        <!-- Lower region: Master-Detail split pane with pagination for record/violation lists -->
        <section
          v-for="section in recordSections"
          :key="section.id"
          class="step-details-section step-details-records-card"
        >
          <header class="step-details-section-header step-details-records-toolbar">
            <div class="step-details-records-title">
              <h4>{{ caption(section.title) }}</h4>
              <span>{{ rowSummary(filteredEntries(section).length) }}</span>
            </div>
            <div v-if="section.rows.length" class="step-details-controls">
              <input
                :value="queryFor(section.id)"
                type="search"
                class="step-details-search"
                :placeholder="label('Filter records…', '按关键词筛选…')"
                :aria-label="label('Filter records', '筛选记录')"
                @input="
                  onQueryInput(section.id, ($event.target as HTMLInputElement).value)
                "
              />
              <select
                :value="pageSize"
                class="step-details-page-size"
                :aria-label="label('Rows per page', '每页条数')"
                @change="
                  onPageSizeChange(Number(($event.target as HTMLSelectElement).value))
                "
              >
                <option :value="25">25 / {{ label('page', '页') }}</option>
                <option :value="50">50 / {{ label('page', '页') }}</option>
                <option :value="100">100 / {{ label('page', '页') }}</option>
              </select>
              <div class="step-details-pager">
                <button
                  type="button"
                  class="step-details-pager-btn"
                  :disabled="pageFor(section) <= 1"
                  @click="setPage(section.id, pageFor(section) - 1)"
                >
                  {{ label('Prev', '上一页') }}
                </button>
                <span class="step-details-pager-info tabular-nums">
                  {{ pageFor(section) }} / {{ totalPagesFor(section) }}
                </span>
                <button
                  type="button"
                  class="step-details-pager-btn"
                  :disabled="pageFor(section) >= totalPagesFor(section)"
                  @click="setPage(section.id, pageFor(section) + 1)"
                >
                  {{ label('Next', '下一页') }}
                </button>
              </div>
            </div>
          </header>

          <p v-if="!section.rows.length" class="step-details-section-empty">
            {{ caption(section.emptyLabel) }}
          </p>
          <p
            v-else-if="!filteredEntries(section).length"
            class="step-details-section-empty"
          >
            {{
              label(
                'No matching records for the current filter.',
                '当前筛选条件下无匹配记录。',
              )
            }}
          </p>
          <div v-else class="step-details-split-pane">
            <!-- Left pane: paginated compact table -->
            <div class="step-details-master-pane">
              <div class="step-details-table-scroll">
                <table class="step-details-table">
                  <thead>
                    <tr>
                      <th class="step-details-index-col">#</th>
                      <th
                        v-for="column in masterColumns(section)"
                        :key="column.key"
                        :title="column.key"
                      >
                        {{ caption(column.label) }}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr
                      v-for="entry in pageEntries(section)"
                      :key="entry.index"
                      class="step-details-master-row"
                      :class="{
                        'is-selected': selectedIndexFor(section) === entry.index,
                        'layout-match': entry.row.some(
                          (cell) =>
                            cell === selection?.netName ||
                            cell === selection?.instanceName,
                        ),
                      }"
                      :aria-selected="selectedIndexFor(section) === entry.index"
                      @click="selectRow(section.id, entry.index)"
                    >
                      <td class="step-details-index-col tabular-nums">
                        {{ entry.index + 1 }}
                      </td>
                      <td v-for="column in masterColumns(section)" :key="column.key">
                        <LayoutInspectButton
                          v-if="
                            canInspectCell(
                              section,
                              column.key,
                              entry.row[column.colIndex],
                            )
                          "
                          :workspace-path="workspacePath!"
                          :step="kind === 'lvs' ? 'lvs' : 'antennaCheck'"
                          :kind="kind!"
                          :id="kind === 'antenna' ? String(entry.index) : undefined"
                          :name="entry.row[column.colIndex]"
                          @click.stop
                          >{{ entry.row[column.colIndex] }}</LayoutInspectButton
                        >
                        <template v-else>{{ entry.row[column.colIndex] }}</template>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>

            <!-- Right pane: detail inspector for the single selected row -->
            <aside class="step-details-detail-pane">
              <template v-if="selectedEntryFor(section)">
                <header class="step-details-detail-header">
                  <strong>
                    {{ label('Record', '记录') }} #{{
                      selectedEntryFor(section)!.index + 1
                    }}
                  </strong>
                  <div class="step-details-detail-actions">
                    <LayoutInspectButton
                      v-if="primaryInspectTarget(section, selectedEntryFor(section)!)"
                      :workspace-path="workspacePath!"
                      :step="kind === 'lvs' ? 'lvs' : 'antennaCheck'"
                      :kind="kind!"
                      :id="
                        kind === 'antenna'
                          ? String(selectedEntryFor(section)!.index)
                          : undefined
                      "
                      :name="primaryInspectTarget(section, selectedEntryFor(section)!)!"
                    >
                      {{ label('Locate in Chip Viewer', '在 Chip Viewer 中定位') }}
                    </LayoutInspectButton>
                  </div>
                </header>
                <dl class="step-details-detail-list">
                  <div
                    v-for="(column, colIndex) in section.columns"
                    :key="column.key"
                    class="step-details-detail-item"
                  >
                    <dt :title="column.key">{{ caption(column.label) }}</dt>
                    <dd>
                      <LayoutInspectButton
                        v-if="
                          canInspectCell(
                            section,
                            column.key,
                            selectedEntryFor(section)!.row[colIndex],
                          )
                        "
                        :workspace-path="workspacePath!"
                        :step="kind === 'lvs' ? 'lvs' : 'antennaCheck'"
                        :kind="kind!"
                        :id="
                          kind === 'antenna'
                            ? String(selectedEntryFor(section)!.index)
                            : undefined
                        "
                        :name="selectedEntryFor(section)!.row[colIndex]"
                      >
                        {{ selectedEntryFor(section)!.row[colIndex] }}
                      </LayoutInspectButton>
                      <template v-else>{{
                        selectedEntryFor(section)!.row[colIndex]
                      }}</template>
                    </dd>
                  </div>
                </dl>
              </template>
            </aside>
          </div>
        </section>
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import LayoutInspectButton from '@/components/LayoutInspectButton.vue'
import { useI18n, type MessageKey } from '@/i18n'
import { useWorkbenchI18n } from '@/components/workbench-v2/workbenchV2I18n'
import type { StepDetailsModel, StepDetailsSection } from './stepDetails'

const { t } = useI18n()
const { label } = useWorkbenchI18n()

const props = withDefaults(
  defineProps<{
    workspacePath?: string
    kind?: 'lvs' | 'antenna'
    selection?: import('@ecos-studio/shared').ChipViewerSelectionEvent
    title: string
    source: string
    summary: StepDetailsModel | null
    loading?: boolean
    error?: string | null
    emptyMessage?: string
  }>(),
  {
    loading: false,
    error: null,
  },
)

const INSPECTABLE_KEYS = new Set([
  'net',
  'instance',
  'inst',
  'net_name',
  'instance_name',
  'antenna_type',
  'type',
])
const PREFERRED_MASTER_KEYS = [
  'type',
  'antenna_type',
  'layer',
  'net',
  'net_name',
  'instance',
  'instance_name',
  'pin',
  'ratio',
  'total_shape_count',
]

const pageSize = ref(25)
const queries = reactive<Record<string, string>>({})
const pages = reactive<Record<string, number>>({})
const selectedRows = reactive<Record<string, number>>({})

watch(
  () => props.summary,
  () => {
    for (const key of Object.keys(pages)) pages[key] = 1
    for (const key of Object.keys(selectedRows)) delete selectedRows[key]
  },
)

const summarySections = computed(() =>
  (props.summary?.sections ?? []).filter((section) => section.kind !== 'records'),
)
const recordSections = computed(() =>
  (props.summary?.sections ?? []).filter((section) => section.kind === 'records'),
)

interface IndexedRow {
  index: number
  row: string[]
}

function queryFor(sectionId: string): string {
  return queries[sectionId] ?? ''
}

function onQueryInput(sectionId: string, value: string): void {
  queries[sectionId] = value
  pages[sectionId] = 1
}

function onPageSizeChange(next: number): void {
  if (!Number.isFinite(next) || next < 1) return
  pageSize.value = next
  for (const key of Object.keys(pages)) pages[key] = 1
}

function filteredEntries(section: StepDetailsSection): IndexedRow[] {
  const needle = queryFor(section.id).trim().toLowerCase()
  const all = section.rows.map((row, index) => ({ index, row }))
  if (!needle) return all
  return all.filter(({ row }) => row.some((cell) => cell.toLowerCase().includes(needle)))
}

function totalPagesFor(section: StepDetailsSection): number {
  return Math.max(1, Math.ceil(filteredEntries(section).length / pageSize.value))
}

function pageFor(section: StepDetailsSection): number {
  const raw = pages[section.id] ?? 1
  return Math.min(Math.max(1, raw), totalPagesFor(section))
}

function setPage(sectionId: string, next: number): void {
  pages[sectionId] = Math.max(1, next)
}

function pageEntries(section: StepDetailsSection): IndexedRow[] {
  const entries = filteredEntries(section)
  const current = pageFor(section)
  const start = (current - 1) * pageSize.value
  return entries.slice(start, start + pageSize.value)
}

function selectRow(sectionId: string, rowIndex: number): void {
  selectedRows[sectionId] = rowIndex
}

function selectedEntryFor(section: StepDetailsSection): IndexedRow | null {
  const entries = pageEntries(section)
  if (!entries.length) return null
  const chosen = selectedRows[section.id]
  return entries.find((entry) => entry.index === chosen) ?? entries[0] ?? null
}

function selectedIndexFor(section: StepDetailsSection): number | null {
  return selectedEntryFor(section)?.index ?? null
}

function masterColumns(section: StepDetailsSection) {
  const indexed = section.columns.map((column, colIndex) => ({ ...column, colIndex }))
  if (indexed.length <= 5) return indexed
  const chosen: typeof indexed = []
  const seen = new Set<number>()
  for (const preferred of PREFERRED_MASTER_KEYS) {
    const match = indexed.find(
      (col) => !seen.has(col.colIndex) && col.key.toLowerCase() === preferred,
    )
    if (match) {
      chosen.push(match)
      seen.add(match.colIndex)
      if (chosen.length >= 5) break
    }
  }
  for (const col of indexed) {
    if (chosen.length >= 5) break
    if (!seen.has(col.colIndex)) {
      chosen.push(col)
      seen.add(col.colIndex)
    }
  }
  return chosen
}

function canInspectCell(
  section: StepDetailsSection,
  columnKey: string,
  cellValue: string | undefined,
): boolean {
  return Boolean(
    props.kind &&
    section.id.toLowerCase().includes('violation') &&
    props.workspacePath &&
    cellValue &&
    cellValue !== '—' &&
    INSPECTABLE_KEYS.has(columnKey.toLowerCase()),
  )
}

function primaryInspectTarget(
  section: StepDetailsSection,
  entry: IndexedRow,
): string | null {
  for (let colIndex = 0; colIndex < section.columns.length; colIndex += 1) {
    const column = section.columns[colIndex]
    const value = entry.row[colIndex]
    if (column && canInspectCell(section, column.key, value)) {
      return value
    }
  }
  return null
}

const captions = new Map<string, MessageKey>([
  ['Entity', 'analysisEntity'],
  ['Connectivity', 'analysisConnectivity'],
  ['Violations', 'drcPanelViolations'],
  ['Antenna Check', 'analysisAntennaTitle'],
  ['Schema Version', 'analysisSchemaVersion'],
  ['Step', 'stepConfigPanelStep'],
  ['Difference', 'analysisDifference'],
  ['Netlist', 'analysisNetlist'],
  ['Connected Count', 'analysisConnectedCount'],
  ['Connected %', 'analysisConnectedPercent'],
  ['Open Count', 'analysisOpenCount'],
  ['Open %', 'analysisOpenPercent'],
  ['Short Count', 'analysisShortCount'],
  ['Short %', 'analysisShortPercent'],
  ['Total', 'drcPanelTotal'],
  ['Pins Missing Antenna Info', 'analysisPinsMissingAntennaInfo'],
  ['Components Without Gate', 'analysisComponentsWithoutGate'],
  ['Violation Count', 'analysisViolationCount'],
  ['Signal Net Count', 'analysisSignalNetCount'],
  ['Field', 'analysisField'],
  ['Value', 'analysisValue'],
  ['No violations reported.', 'analysisNoViolationsReported'],
  ['No records reported.', 'analysisNoRecordsReported'],
  ['No data reported.', 'analysisNoDataReported'],
])

function caption(text: string) {
  const key = captions.get(text)
  return key ? t(key) : text
}

function rowSummary(count: number): string {
  return t(count === 1 ? 'analysisRecord' : 'analysisRecords', { count })
}
</script>

<style scoped>
.step-details-header {
  align-items: flex-start;
  display: flex;
  gap: 16px;
  justify-content: space-between;
}

.step-details-header h3,
.step-details-eyebrow {
  margin: 0;
}

.step-details-header h3 {
  color: var(--text-primary);
  font-size: 20px;
}

.step-details-eyebrow {
  color: var(--text-secondary);
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  margin-bottom: 5px;
}

.step-details-violation-count {
  align-items: flex-end;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  display: flex;
  flex-direction: column;
  min-width: 134px;
  padding: 9px 14px;
}

.step-details-violation-count strong {
  color: var(--text-primary);
  font-size: 24px;
  line-height: 1;
}

.step-details-violation-count span {
  color: var(--text-secondary);
  font-size: 10px;
  margin-top: 5px;
  text-transform: uppercase;
}

.step-details-violation-count.is-clean {
  background: color-mix(in srgb, var(--success-color) 8%, transparent);
  border-color: color-mix(in srgb, var(--success-color) 40%, var(--border-color));
}

.step-details-violation-count.is-clean strong {
  color: var(--success-color);
}

.step-details-violation-count.is-dirty {
  background: color-mix(in srgb, var(--danger-color) 8%, transparent);
  border-color: color-mix(in srgb, var(--danger-color) 40%, var(--border-color));
}

.step-details-violation-count.is-dirty strong {
  color: var(--danger-color);
}

.step-details-notice {
  align-items: center;
  background: color-mix(in srgb, var(--accent-color) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--accent-color) 32%, var(--border-color));
  border-radius: 8px;
  color: var(--text-secondary);
  display: flex;
  font-size: 12px;
  gap: 8px;
  margin: 0;
  padding: 8px 12px;
}

.step-details-artifact {
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  margin-left: 6px;
}

.step-details-summary-grid {
  display: grid;
  gap: 12px;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
}

.step-details-section {
  background: color-mix(in srgb, var(--bg-secondary) 35%, transparent);
  border: 1px solid var(--border-color);
  border-radius: 10px;
  min-width: 0;
  overflow: hidden;
}

.step-details-section-header {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  justify-content: space-between;
  padding: 10px 14px;
}

.step-details-section-header h4 {
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 700;
  margin: 0;
}

.step-details-section-header span {
  color: var(--text-secondary);
  font-size: 10px;
  text-transform: uppercase;
}

.step-details-records-title {
  align-items: baseline;
  display: flex;
  gap: 10px;
}

.step-details-controls {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.step-details-search,
.step-details-page-size {
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-primary);
  font-size: 11px;
  padding: 4px 8px;
}

.step-details-search {
  min-width: 170px;
}

.step-details-pager {
  align-items: center;
  display: inline-flex;
  gap: 6px;
}

.step-details-pager-btn {
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-primary);
  cursor: pointer;
  font-size: 11px;
  padding: 4px 8px;
}

.step-details-pager-btn:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.step-details-pager-info {
  color: var(--text-secondary);
  font-size: 11px;
  min-width: 44px;
  text-align: center;
}

.step-details-split-pane {
  border-top: 1px solid var(--border-color);
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(260px, 0.95fr);
  min-height: 280px;
}

.step-details-master-pane {
  border-right: 1px solid var(--border-color);
  max-height: 460px;
  min-width: 0;
  overflow: auto;
}

.step-details-master-pane .step-details-table-scroll {
  border-top: 0;
}

.step-details-master-row {
  cursor: pointer;
}

.step-details-master-row.is-selected {
  background: color-mix(in srgb, var(--accent-color) 14%, transparent);
}

.step-details-index-col {
  color: var(--text-secondary);
  width: 40px;
}

.step-details-detail-pane {
  background: color-mix(in srgb, var(--bg-primary) 55%, transparent);
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 460px;
  min-width: 0;
  overflow: auto;
  padding: 12px 14px;
}

.step-details-detail-header {
  align-items: center;
  border-bottom: 1px solid var(--border-color);
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: space-between;
  padding-bottom: 8px;
}

.step-details-detail-header strong {
  color: var(--text-primary);
  font-size: 12px;
}

.step-details-detail-list {
  display: grid;
  gap: 8px;
  margin: 0;
}

.step-details-detail-item {
  display: grid;
  gap: 2px;
}

.step-details-detail-item dt {
  color: var(--text-secondary);
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
}

.step-details-detail-item dd {
  color: var(--text-primary);
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  margin: 0;
  overflow-wrap: anywhere;
}

.step-details-table-scroll {
  border-top: 1px solid var(--border-color);
  overflow: auto;
}

.step-details-table {
  border-collapse: collapse;
  color: var(--text-primary);
  font-size: 11px;
  min-width: 100%;
}

.step-details-table th,
.step-details-table td {
  border-bottom: 1px solid color-mix(in srgb, var(--border-color) 65%, transparent);
  padding: 7px 11px;
  text-align: left;
  white-space: nowrap;
}

.step-details-table th {
  background: color-mix(in srgb, var(--bg-primary) 88%, transparent);
  color: var(--text-secondary);
  font-weight: 600;
  position: sticky;
  top: 0;
  z-index: 1;
}

.step-details-table tbody tr:last-child td {
  border-bottom: 0;
}

.step-details-table tbody tr:hover {
  background: color-mix(in srgb, var(--accent-color) 6%, transparent);
}

.step-details-section-empty {
  border-top: 1px solid var(--border-color);
  color: var(--text-secondary);
  font-size: 12px;
  margin: 0;
  padding: 18px 14px;
  text-align: center;
}

@media (max-width: 860px) {
  .step-details-split-pane {
    grid-template-columns: 1fr;
  }

  .step-details-master-pane {
    border-bottom: 1px solid var(--border-color);
    border-right: 0;
    max-height: 300px;
  }
}

@media (max-width: 560px) {
  .step-details-header {
    align-items: stretch;
    flex-direction: column;
  }

  .step-details-violation-count {
    align-items: flex-start;
  }
}
</style>
<style scoped>
.layout-match {
  background: var(--p-highlight-background, #23709444);
}
</style>
