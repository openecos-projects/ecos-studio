<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from '@/i18n'
import { useWorkbenchI18n } from '../workbench-v2/workbenchV2I18n'
import { type StepMeasurements, formatDashboardValue } from './qorMetricPresentation'
import { metricGroups } from './stepMetricGroups'
import StepMetricTable from './StepMetricTable.vue'

const props = defineProps<{ data: StepMeasurements; step: string }>()
defineEmits<{ retry: [] }>()
const { label } = useWorkbenchI18n()
const { locale } = useI18n()
const query = ref('')
const groups = computed(() =>
  metricGroups(props.data, props.step, locale.value, query.value),
)
const expanded = ref(new Map<string, boolean>())
watch([query, () => props.step], () => expanded.value.clear())
function isOpen(key: string) {
  return (
    expanded.value.get(key) ??
    (Boolean(query.value.trim()) ||
      props.data.metrics.length <= 12 ||
      groups.value[0]?.key === key)
  )
}
const allOpen = computed(() => groups.value.every((group) => isOpen(group.key)))
function toggleAll() {
  const open = !allOpen.value
  for (const group of groups.value) expanded.value.set(group.key, open)
}
function highlight(text: string) {
  const needle = query.value.trim()
  const index = needle ? text.toLowerCase().indexOf(needle.toLowerCase()) : -1
  return index < 0
    ? [text]
    : [
        text.slice(0, index),
        text.slice(index, index + needle.length),
        text.slice(index + needle.length),
      ]
}
</script>

<template>
  <p v-if="data.status === 'loading'" class="wb-muted" role="status">
    {{ label('Loading metrics…', '正在加载指标…') }}
  </p>
  <div
    v-else-if="data.status === 'error' || data.status === 'unavailable'"
    class="wb-row"
    role="status"
  >
    {{
      data.status === 'error'
        ? label('Could not load metrics.', '指标加载失败。')
        : label('Metrics are unavailable for this revision.', '当前版本的指标不可用。')
    }}
    <button type="button" class="wb-button" @click="$emit('retry')">
      {{ label('Retry', '重试') }}
    </button>
  </div>
  <template v-else>
    <p v-if="data.status === 'partial'" class="wb-muted" role="status">
      {{ label('Only part of the step data is available.', '仅部分步骤数据可用。') }}
    </p>
    <p v-if="!data.metrics.length && !data.tables.length" class="wb-muted">
      {{ label('No saved metrics for this step.', '该步骤暂无已保存的指标。') }}
    </p>
    <div v-else class="step-metrics tabular-nums">
      <div class="metrics-tools">
        <i class="ri-search-line" aria-hidden="true" />
        <input
          v-model="query"
          type="search"
          :placeholder="
            label('Search metrics, groups or corners', '搜索指标、分类或工艺角')
          "
          :aria-label="label('Filter metrics', '筛选指标')"
        />
        <button v-if="groups.length" type="button" @click="toggleAll">
          {{
            allOpen ? label('Collapse all', '全部收起') : label('Expand all', '全部展开')
          }}
        </button>
        <button v-else type="button" @click="query = ''">
          {{ label('Clear', '清空') }}
        </button>
      </div>
      <p v-if="!groups.length" role="status">
        {{ label('No matching metrics.', '没有匹配的指标。') }}
      </p>
      <section v-for="group in groups" :key="group.key">
        <button
          class="group-header"
          type="button"
          :aria-expanded="isOpen(group.key)"
          @click="expanded.set(group.key, !isOpen(group.key))"
        >
          <i
            :class="isOpen(group.key) ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'"
            aria-hidden="true"
          />
          {{ group.title }}
          <span v-if="group.rows.length">{{ group.rows.length }}</span>
        </button>
        <div v-if="isOpen(group.key)" class="group-content">
          <dl v-if="group.rows.length">
            <template v-for="(row, i) in group.rows" :key="row.index">
              <div
                v-if="row.heading && row.heading !== group.rows[i - 1]?.heading"
                class="subheading"
              >
                {{ row.heading }}
              </div>
              <div class="metric-row">
                <dt>
                  <span :title="row.name" class="metric-name"
                    ><template v-for="(part, j) in highlight(row.name)" :key="j"
                      ><mark v-if="j === 1">{{ part }}</mark
                      ><template v-else>{{ part }}</template></template
                    ></span
                  >
                  <span v-if="row.corner" :title="row.corner" class="corner">{{
                    row.corner
                  }}</span>
                </dt>
                <dd>
                  {{
                    formatDashboardValue(
                      row.metric.value,
                      row.metric.unit ?? '',
                      locale === 'zh-CN',
                    )
                  }}
                </dd>
              </div>
            </template>
          </dl>
          <StepMetricTable
            v-for="(item, index) in group.tables"
            :key="item.table.id + index"
            :rows="item.rows"
            :title="item.title"
            :total="item.table.total"
          />
        </div>
      </section>
    </div>
  </template>
</template>
<style scoped>
.step-metrics {
  container-type: inline-size;
  min-width: 0;
  font-size: 12px;
  color: var(--text-primary);
}
button {
  font: inherit;
  color: inherit;
  border: 0;
  background: none;
  cursor: pointer;
}
.metrics-tools {
  display: flex;
  position: sticky;
  top: 0;
  z-index: 2;
  height: 36px;
  background: var(--bg-primary);
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}
.metrics-tools i {
  position: absolute;
  inset-inline-start: 8px;
  pointer-events: none;
  color: var(--text-secondary);
}
.metrics-tools input {
  min-width: 0;
  flex: 1;
  height: 28px;
  padding-inline: 26px 6px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 5px;
  color: inherit;
  font: inherit;
}
.metrics-tools button {
  color: var(--accent-color);
  padding: 4px;
}
.metrics-tools button:hover {
  text-decoration: underline;
}
section {
  margin-bottom: 5px;
}
.group-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-inline: 7px 10px;
  width: 100%;
  min-height: 30px;
  font-weight: 600;
  border-radius: 4px;
  background: var(--bg-tertiary);
}
.group-header i {
  font-size: 16px;
  color: var(--text-secondary);
}
.group-header:hover {
  color: var(--accent-color);
}
.group-header span {
  font-size: 11px;
  font-weight: 400;
  color: var(--text-secondary);
}
dl {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  column-gap: 16px;
  margin: 0;
}
@container (min-width:720px) {
  dl {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.subheading {
  grid-column: 1/-1;
  padding: 9px 10px 3px;
  font-size: 11px;
  color: var(--text-secondary);
  font-weight: 600;
}
.metric-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  min-height: 28px;
  padding-inline: 10px;
  border-bottom: 1px solid var(--border-subtle, var(--border-color));
  user-select: text;
}
.metric-row:hover {
  background: var(--bg-secondary);
}
dt {
  flex: 1;
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 6px;
}
.metric-name,
.corner {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.corner {
  flex: none;
  max-width: 48%;
  font-size: 11px;
  color: var(--text-secondary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 1px 5px;
}
dd {
  margin: 0;
  flex: none;
  max-width: 48%;
  text-align: end;
  overflow-wrap: anywhere;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
mark {
  background: color-mix(in srgb, var(--accent-color) 20%, transparent);
  color: inherit;
}
</style>
