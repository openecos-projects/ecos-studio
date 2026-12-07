<template>
  <div class="insight-module">
    <div v-if="!model" class="insight-empty">
      {{ t('drcPanelWaitingForDRCStatistics') }}
    </div>
    <template v-else>
      <div class="drc-hero-row">
        <div
          class="drc-hero"
          :class="drcCount === null ? '' : isClean ? 'is-clean' : 'is-dirty'"
          :title="heroTitle"
        >
          <strong class="drc-count">{{ displayDrcCount }}</strong>
          <span class="drc-status">{{ drcStatus }}</span>
        </div>
        <div class="drc-related">
          <div class="drc-related-card" :class="toneClass(related.routeDrViolations)">
            <span>{{ t('drcPanelRouteDR') }}</span>
            <strong>{{ formatCount(related.routeDrViolations) }}</strong>
          </div>
          <div class="drc-related-card" :class="toneClass(related.routeLaOverflow)">
            <span>{{ t('drcPanelLAOverflow') }}</span>
            <strong>{{ formatCount(related.routeLaOverflow) }}</strong>
          </div>
        </div>
      </div>

      <section class="drc-card">
        <header class="drc-subheader">
          <h3>
            {{
              chartMode === 'pie'
                ? t('drcPanelViolationShare')
                : t('drcPanelViolationsByLayer')
            }}
          </h3>
          <div class="drc-mode">
            <span class="drc-hint">{{
              selectedTypeName
                ? humanize(selectedTypeName)
                : t('drcPanelCountLayers', { count: model.layerColumns.length })
            }}</span>
            <button
              type="button"
              class="drc-chip"
              :class="{ 'is-active': chartMode === 'bar' }"
              @click="chartMode = 'bar'"
            >
              {{ t('drcPanelBars') }}
            </button>
            <button
              type="button"
              class="drc-chip"
              :class="{ 'is-active': chartMode === 'pie' }"
              @click="chartMode = 'pie'"
            >
              {{ t('drcPanelPie') }}
            </button>
          </div>
        </header>
        <FlowTrendChart
          :label="
            chartMode === 'pie'
              ? t('drcPanelDRCViolationShare')
              : t('drcPanelDRCViolationsByLayer')
          "
          :categories="chartCategories"
          :series="layerSeries"
          :mode="chartMode === 'pie' ? 'pie' : 'cartesian'"
          :left-unit="t('drcCountUnit')"
          :y-max="isClean && chartMode === 'bar' ? 1 : undefined"
          height="220px"
        />
        <p v-if="isClean" class="drc-clean-baseline">
          <i class="ri-checkbox-circle-line" aria-hidden="true" />
          <span>{{ t('drcPanelAllLayersClean') }}</span>
        </p>
      </section>

      <section class="drc-card" v-if="model.types.length">
        <header class="drc-subheader">
          <h3>{{ t('drcPanelViolationsByType') }}</h3>
          <div class="drc-mode">
            <input
              v-model="ruleFilter"
              type="search"
              class="drc-search"
              :placeholder="label('Filter rules…', '筛选规则…')"
              :aria-label="label('Filter DRC rules', '筛选 DRC 规则')"
            />
            <div v-if="ruleTotalPages > 1" class="drc-pager">
              <button
                type="button"
                class="drc-chip"
                :disabled="rulePage <= 1"
                @click="rulePage = Math.max(1, rulePage - 1)"
              >
                {{ label('Prev', '上一页') }}
              </button>
              <span class="drc-hint tabular-nums"
                >{{ rulePage }} / {{ ruleTotalPages }}</span
              >
              <button
                type="button"
                class="drc-chip"
                :disabled="rulePage >= ruleTotalPages"
                @click="rulePage = Math.min(ruleTotalPages, rulePage + 1)"
              >
                {{ label('Next', '下一页') }}
              </button>
            </div>
          </div>
        </header>
        <div class="drc-split-pane">
          <div class="drc-master-pane">
            <ul class="drc-type-list">
              <li
                v-for="type in pagedTypes"
                :key="type.name"
                :class="{
                  'is-active': selectedTypeName === type.name,
                  'layout-match':
                    selectedLayer && type.values[layerIndexOf(selectedLayer)] > 0,
                }"
                @click="toggleType(type.name)"
              >
                <strong class="drc-type-name" :title="type.name">{{
                  humanize(type.name)
                }}</strong>
                <span class="drc-type-bar" aria-hidden="true">
                  <span :style="{ width: `${typeShare(type.total)}%` }" />
                </span>
                <span class="drc-type-count">{{ type.total }}</span>
                <span class="drc-type-share"
                  >{{ typeShare(type.total).toFixed(1) }}%</span
                >
                <span class="drc-type-layer">{{
                  type.maxLayer ? t('drcPanelMainLayer', { layer: type.maxLayer }) : ''
                }}</span>
                <button
                  v-if="workspacePath && type.total > 0"
                  type="button"
                  class="drc-type-focus"
                  :title="t('chipViewerHighlight')"
                  :aria-label="t('chipViewerHighlight')"
                  @click.stop="void focusRule(type.name)"
                >
                  <i class="ri-focus-3-line" aria-hidden="true" />
                </button>
                <button
                  v-if="!inline && type.total > 0"
                  type="button"
                  class="drc-type-focus"
                  :title="t('askCopilot')"
                  :aria-label="t('askCopilot')"
                  @click.stop="diagnoseRule(type)"
                >
                  <i class="ri-sparkling-2-line" aria-hidden="true" />
                </button>
              </li>
            </ul>
            <p v-if="!pagedTypes.length" class="drc-clean-baseline">
              {{
                label('No rules match the current filter.', '当前筛选条件下无匹配规则。')
              }}
            </p>
          </div>
          <aside v-if="inspectedType" class="drc-detail-pane">
            <header class="drc-detail-header">
              <div>
                <strong>{{ humanize(inspectedType.name) }}</strong>
                <p class="drc-detail-meta tabular-nums">
                  {{ inspectedType.total }} {{ t('drcPanelViolations') }} ·
                  {{ typeShare(inspectedType.total).toFixed(1) }}%
                </p>
              </div>
              <button
                v-if="workspacePath && inspectedType.total > 0"
                type="button"
                class="drc-chip is-active"
                @click="
                  void focusRule(inspectedType.name, inspectedType.maxLayer || undefined)
                "
              >
                {{ label('Locate in Chip Viewer', '在 Chip Viewer 中定位') }}
              </button>
            </header>
            <ul class="drc-detail-layers">
              <li
                v-for="item in inspectedTypeLayers"
                :key="item.layer"
                class="drc-detail-layer-row"
              >
                <span class="drc-detail-layer-name">{{ item.layer }}</span>
                <span class="drc-type-bar" aria-hidden="true">
                  <span
                    :style="{
                      width: `${inspectedType.total ? (item.count / inspectedType.total) * 100 : 0}%`,
                    }"
                  />
                </span>
                <strong class="tabular-nums">{{ item.count }}</strong>
                <button
                  v-if="workspacePath"
                  type="button"
                  class="drc-chip"
                  @click="void focusRule(inspectedType.name, item.layer)"
                >
                  {{ label('Locate', '定位') }}
                </button>
              </li>
            </ul>
          </aside>
        </div>
      </section>

      <section v-if="!inline" class="drc-card">
        <header class="drc-subheader">
          <h3>{{ t('drcPanelLayerTypeMatrix') }}</h3>
          <label class="drc-toggle">
            <input v-model="nonZeroOnly" type="checkbox" />
            {{ t('drcPanelNonZeroOnly') }}
          </label>
        </header>
        <div class="drc-matrix-scroll">
          <table class="drc-matrix">
            <thead>
              <tr>
                <th class="drc-type-col">{{ t('drcPanelType') }}</th>
                <th v-for="layer in visibleLayers" :key="layer">{{ layer }}</th>
                <th>{{ t('drcPanelTotal') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="type in visibleTypes" :key="type.name">
                <th class="drc-type-col" :title="type.name">{{ humanize(type.name) }}</th>
                <td
                  v-for="layer in visibleLayers"
                  :key="layer"
                  :class="{ 'is-hot': type.values[layerIndexOf(layer)] > 0 }"
                >
                  <button
                    v-if="workspacePath && type.values[layerIndexOf(layer)]"
                    type="button"
                    @click="focusRule(type.name, layer)"
                    :aria-label="`${type.name} · ${layer}`"
                  >
                    {{ type.values[layerIndexOf(layer)] }}
                  </button>
                  <template v-else>{{
                    type.values[layerIndexOf(layer)] || '·'
                  }}</template>
                </td>
                <td class="drc-row-total">{{ type.total || '·' }}</td>
              </tr>
              <tr class="drc-total-row">
                <th class="drc-type-col">{{ t('drcPanelTotal') }}</th>
                <td v-for="layer in visibleLayers" :key="layer">
                  {{ model.totalByLayer[layerIndexOf(layer)] || '·' }}
                </td>
                <td>{{ model.totalCount ?? '—' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      <p v-if="model.truncated" class="drc-clean-baseline">
        {{ t('drcBoundedEntries', { count: model.reportedCount ?? model.types.length }) }}
      </p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { StepEnum, getStepMetadata } from '@/api/type'
import { chipViewerActions } from '@/composables/useChipViewerBridge'
import { useAskCopilot } from '@/composables/useAskCopilot'
import { useI18n } from '@/i18n'
import { useWorkbenchI18n } from '@/components/workbench-v2/workbenchV2I18n'
import FlowTrendChart from './FlowTrendChart.vue'
import type { FlowTrendSeries } from './FlowTrendChart.vue'
import type { DrcLayerTypeMatrix, DrcRelatedMetrics } from './flowInsightsData'
import { buildDrcRelatedMetrics } from './flowInsightsData'

const props = defineProps<{
  selectedLayer?: string | null
  inline?: boolean
  model: DrcLayerTypeMatrix | null
  workspacePath?: string
  related?: DrcRelatedMetrics | null
}>()

const { t } = useI18n()
const { label } = useWorkbenchI18n()
const emit = defineEmits<{ 'chip-viewer-error': [] }>()

const { askCopilot } = useAskCopilot()

function diagnoseRule(rule: DrcLayerTypeMatrix['types'][number]) {
  askCopilot({
    title: rule.name,
    step: related.value.drcStepName ?? StepEnum.DRC,
    workspacePath: props.workspacePath,
    prompt: t('askCopilotDrcPrompt', {
      rule: rule.name,
      count: rule.total,
      total: props.model?.totalCount ?? '—',
      layer: rule.maxLayer ?? '—',
      workspace: props.workspacePath ?? '—',
    }),
  })
}

async function focusRule(name: string, layer?: string): Promise<void> {
  const workspacePath = props.workspacePath
  if (!workspacePath) return
  const step = related.value.drcStepName ?? StepEnum.DRC
  try {
    // The summary contains rule counts. The native overlay resolves the first
    // matching violation and its bounds from the committed snapshot.
    await chipViewerActions.focusTarget({
      workspacePath,
      step: getStepMetadata(step)?.path ?? step,
      kind: 'drc',
      id: name,
      ...(layer ? { layer } : {}),
      name,
      bbox: null,
    })
  } catch {
    emit('chip-viewer-error')
  }
}

const nonZeroOnly = ref(false)
const selectedTypeName = ref<string | null>(null)
const chartMode = ref<'bar' | 'pie'>('bar')
const ruleFilter = ref('')
const rulePage = ref(1)
const RULE_PAGE_SIZE = 25

watch(ruleFilter, () => {
  rulePage.value = 1
})

const filteredTypes = computed(() => {
  const types = props.model?.types ?? []
  const needle = ruleFilter.value.trim().toLowerCase()
  if (!needle) return types
  return types.filter(
    (type) =>
      type.name.toLowerCase().includes(needle) ||
      humanize(type.name).toLowerCase().includes(needle) ||
      (type.maxLayer ?? '').toLowerCase().includes(needle),
  )
})
const ruleTotalPages = computed(() =>
  Math.max(1, Math.ceil(filteredTypes.value.length / RULE_PAGE_SIZE)),
)
const pagedTypes = computed(() => {
  const clamped = Math.min(Math.max(1, rulePage.value), ruleTotalPages.value)
  const start = (clamped - 1) * RULE_PAGE_SIZE
  return filteredTypes.value.slice(start, start + RULE_PAGE_SIZE)
})
const inspectedType = computed(() => {
  if (selectedTypeName.value) {
    const match = props.model?.types.find((type) => type.name === selectedTypeName.value)
    if (match) return match
  }
  return pagedTypes.value[0] ?? null
})
const inspectedTypeLayers = computed(() => {
  const type = inspectedType.value
  const layers = props.model?.layerColumns ?? []
  if (!type) return []
  return layers
    .map((layer, index) => ({ layer, count: type.values[index] ?? 0 }))
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count)
})

const related = computed(() => props.related ?? buildDrcRelatedMetrics({}))
const drcCount = computed(() => related.value.drcCount ?? props.model?.totalCount ?? null)
const displayDrcCount = computed(() => drcCount.value ?? '—')
const isClean = computed(() => drcCount.value === 0)
const drcStatus = computed(() =>
  drcCount.value === null
    ? t('drcPanelTotalUnavailable')
    : isClean.value
      ? t('drcPanelCLEANAllLayersPass')
      : t('drcPanelViolationsDetected'),
)

const chartCategories = computed(() => {
  if (!props.model) return []
  if (chartMode.value === 'pie' && !selectedTypeName.value) {
    return props.model.types.map((type) => humanize(type.name))
  }
  return props.model.layerColumns
})

const layerSeries = computed<FlowTrendSeries[]>(() => {
  if (!props.model) return []
  if (chartMode.value === 'pie' && !selectedTypeName.value) {
    return [
      {
        id: 'drc-by-type-pie',
        label: t('drcPanelViolations'),
        type: 'bar',
        values: props.model.types.map((type) => type.total),
        unit: t('drcCountUnit'),
      },
    ]
  }
  const types = selectedTypeName.value
    ? props.model.types.filter((type) => type.name === selectedTypeName.value)
    : props.model.types
  if (types.length > 0 && (types.length > 1 || selectedTypeName.value)) {
    return types.map((type) => ({
      id: `drc-type-${type.name}`,
      label: type.name,
      type: 'bar' as const,
      values: type.values,
      unit: t('drcCountUnit'),
    }))
  }
  return [
    {
      id: 'drc-by-layer',
      label: t('drcPanelViolations'),
      type: 'bar',
      values: props.model.totalByLayer,
      unit: t('drcCountUnit'),
    },
  ]
})

const visibleLayers = computed(() => {
  const layers = props.model?.layerColumns ?? []
  if (!nonZeroOnly.value) return layers
  return layers.filter((_, index) => (props.model?.totalByLayer[index] ?? 0) > 0)
})

const visibleTypes = computed(() => {
  const types = props.model?.types ?? []
  if (!nonZeroOnly.value) return types
  return types.filter((type) => type.total > 0)
})

function toggleType(name: string): void {
  selectedTypeName.value = selectedTypeName.value === name ? null : name
}

const heroTitle = computed(() => {
  if (!related.value.drcStepName) return t('drcPanelDRCStepUnavailable')
  if (drcCount.value === null)
    return t('drcPanelStepTotalUnavailable', { step: related.value.drcStepName })
  return isClean.value
    ? t('drcPanelStepIsClean', { step: related.value.drcStepName })
    : t('drcPanelStepViolations', { step: related.value.drcStepName })
})

function formatCount(value: number | null): string {
  return value === null ? '—' : String(value)
}

function toneClass(value: number | null): string {
  if (value === null) return ''
  return value === 0 ? 'is-clean' : 'is-dirty'
}

function layerIndexOf(layer: string): number {
  return props.model?.layerColumns.indexOf(layer) ?? -1
}

function typeShare(total: number): number {
  const all = props.model?.totalCount ?? 0
  if (!all) return 0
  return (total / all) * 100
}

function humanize(value: string): string {
  return value.replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
}
</script>

<style scoped>
.drc-type-focus {
  padding: 4px 8px;
  color: var(--accent-color);
  border-radius: 4px;
}

.drc-search {
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  color: var(--text-primary);
  font-size: 11px;
  min-width: 150px;
  padding: 3px 8px;
}

.drc-pager {
  align-items: center;
  display: inline-flex;
  gap: 6px;
}

.drc-split-pane {
  display: grid;
  gap: 12px;
  grid-template-columns: minmax(0, 1.3fr) minmax(240px, 0.9fr);
}

.drc-master-pane {
  max-height: 420px;
  min-width: 0;
  overflow: auto;
}

.drc-detail-pane {
  background: color-mix(in srgb, var(--bg-secondary) 40%, transparent);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 420px;
  min-width: 0;
  overflow: auto;
  padding: 10px 12px;
}

.drc-detail-header {
  align-items: flex-start;
  border-bottom: 1px solid var(--border-color);
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: space-between;
  padding-bottom: 8px;
}

.drc-detail-header strong {
  color: var(--text-primary);
  font-size: 13px;
}

.drc-detail-meta {
  color: var(--text-secondary);
  font-size: 11px;
  margin: 2px 0 0;
}

.drc-detail-layers {
  display: grid;
  gap: 6px;
  list-style: none;
  margin: 0;
  padding: 0;
}

.drc-detail-layer-row {
  align-items: center;
  display: grid;
  font-size: 11px;
  gap: 8px;
  grid-template-columns: minmax(56px, auto) 1fr auto auto;
}

.drc-detail-layer-name {
  color: var(--text-primary);
  font-family: var(--font-mono, monospace);
}

@media (max-width: 820px) {
  .drc-split-pane {
    grid-template-columns: 1fr;
  }
}

.insight-module {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.insight-empty {
  align-items: center;
  color: var(--text-secondary);
  display: flex;
  font-size: 12px;
  justify-content: center;
  min-height: 160px;
}

.drc-hero-row {
  align-items: stretch;
  display: grid;
  gap: 8px;
  grid-template-columns: minmax(0, 1.2fr) minmax(160px, 0.8fr);
}

.drc-hero {
  align-items: center;
  border-radius: 10px;
  display: flex;
  gap: 14px;
  padding: 12px 18px;
  text-align: left;
  width: 100%;
}

.drc-related {
  display: grid;
  gap: 8px;
}

.drc-related-card {
  background: color-mix(in srgb, var(--bg-primary) 74%, transparent);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  text-align: left;
}

.drc-related-card span {
  color: var(--text-secondary);
  font-size: 10px;
}

.drc-related-card strong {
  color: var(--text-primary);
  font-size: 16px;
  font-variant-numeric: tabular-nums;
}

.drc-related-card.is-clean strong {
  color: var(--success-color);
}

.drc-related-card.is-dirty strong {
  color: var(--danger-color);
}

@media (max-width: 720px) {
  .drc-hero-row {
    grid-template-columns: 1fr;
  }
}

.drc-hero.is-clean {
  background: color-mix(in srgb, var(--success-color) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--success-color) 45%, var(--border-color));
}

.drc-hero.is-dirty {
  background: color-mix(in srgb, var(--danger-color) 12%, transparent);
  border: 1px solid color-mix(in srgb, var(--danger-color) 45%, var(--border-color));
}

.drc-count {
  color: var(--text-primary);
  font-size: 30px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.drc-hero.is-clean .drc-count {
  color: var(--success-color);
}

.drc-hero.is-dirty .drc-count {
  color: var(--danger-color);
}

.drc-status {
  color: var(--text-secondary);
  font-size: 11px;
}

.drc-card {
  background: color-mix(in srgb, var(--bg-primary) 74%, transparent);
  border: 1px solid var(--border-color);
  border-radius: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px;
}

.drc-subheader {
  align-items: center;
  display: flex;
  gap: 8px;
  justify-content: space-between;
}

.drc-subheader h3 {
  color: var(--text-primary);
  font-size: 12px;
  margin: 0;
}

.drc-hint {
  color: var(--text-secondary);
  font-size: 9px;
}

.drc-mode {
  align-items: center;
  display: inline-flex;
  gap: 4px;
}

.drc-chip {
  background: transparent;
  border: 1px solid var(--border-color);
  border-radius: 999px;
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 10px;
  padding: 2px 8px;
}

.drc-chip.is-active {
  background: color-mix(in srgb, var(--accent-color, #3b82f6) 16%, transparent);
  border-color: color-mix(in srgb, var(--accent-color, #3b82f6) 62%, var(--border-color));
  color: var(--text-primary);
}

.drc-clean-baseline {
  align-items: center;
  color: var(--success-color);
  display: flex;
  font-size: 11px;
  gap: 6px;
  justify-content: center;
  margin: 0;
}

.drc-type-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  list-style: none;
  margin: 0;
  max-height: 200px;
  overflow-y: auto;
  padding: 0;
}

.drc-type-list li {
  align-items: center;
  border-radius: 6px;
  cursor: pointer;
  display: grid;
  gap: 8px;
  grid-template-columns:
    minmax(90px, 1.2fr) minmax(60px, 2fr) 40px 44px minmax(70px, 0.8fr)
    auto auto;
  padding: 2px 4px;
}

.drc-type-list li.is-active {
  background: color-mix(in srgb, var(--accent-color, #3b82f6) 14%, transparent);
}

.drc-type-name {
  color: var(--text-primary);
  font-size: 10px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.drc-type-bar {
  background: color-mix(in srgb, var(--border-color) 60%, transparent);
  border-radius: 4px;
  display: block;
  height: 6px;
  overflow: hidden;
}

.drc-type-bar span {
  background: var(--danger-color);
  display: block;
  height: 100%;
}

.drc-type-count,
.drc-type-share {
  color: var(--text-primary);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.drc-type-share {
  color: var(--text-secondary);
}

.drc-type-layer {
  color: var(--text-secondary);
  font-size: 9px;
  text-align: right;
}

.drc-toggle {
  align-items: center;
  color: var(--text-secondary);
  display: inline-flex;
  font-size: 10px;
  gap: 4px;
}

.drc-matrix-scroll {
  overflow-x: auto;
}

.drc-matrix {
  border-collapse: collapse;
  font-size: 10px;
  min-width: 100%;
}

.drc-matrix th,
.drc-matrix td {
  border: 1px solid color-mix(in srgb, var(--border-color) 70%, transparent);
  padding: 3px 6px;
  text-align: right;
  white-space: nowrap;
}

.drc-matrix thead th {
  color: var(--text-secondary);
  font-weight: 600;
}

.drc-type-col {
  background: color-mix(in srgb, var(--bg-primary) 92%, transparent);
  color: var(--text-secondary);
  font-weight: 600;
  left: 0;
  position: sticky;
  text-align: left;
  z-index: 1;
}

.drc-matrix td.is-hot {
  background: color-mix(in srgb, var(--danger-color) 16%, transparent);
  color: var(--danger-color);
  font-weight: 700;
}

.drc-row-total,
.drc-total-row td,
.drc-total-row th {
  font-weight: 700;
}

.drc-total-row {
  background: color-mix(in srgb, var(--bg-primary) 88%, transparent);
}
</style>

<style scoped>
.layout-match {
  outline: 2px solid var(--accent-color, #278db5);
}
</style>
