<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { duration } from '../../analysisFormat'
import { formatValue, qualityLabel, qualityTone } from '../qualityLabels'
import { limits, nonBlankNumber, type Query, type TuningProps } from './tuningModel'
import { useTuningLabels } from './tuningLabels'
import ResourceRange from './ResourceRange.vue'

const props = defineProps<TuningProps & { selection?: { step: string } }>()
const emit = defineEmits<{ preview: [changes: Query]; compare: [id: string] }>()
const { t, term } = useTuningLabels(props)
const history = computed(() => props.report.history)
const indexStatus = computed(() => ({
  absent: t('Not saved', '未保存'),
  current: t('Up to date', '当前版本'),
  partial: t('Incomplete', '部分记录缺失'),
  stale: t('Out of date', '已过期'),
  invalid: t('Invalid', '不可用'),
}))
const limit = ref(String(props.request.historyLimit ?? ''))
watch(
  () => props.request.historyLimit,
  (n) => {
    limit.value = String(n ?? '')
  },
)
const count = computed(() => nonBlankNumber(limit.value))
const invalid = computed(
  () =>
    limit.value.trim() !== '' &&
    (count.value == null ||
      !Number.isSafeInteger(count.value) ||
      count.value < 1 ||
      count.value > limits.historyLimit),
)

const search = ref('')
const order = ref<'flow' | 'elapsedSeconds' | 'peakRssMiB'>('flow')
const steps = computed(() => {
  const text = search.value.trim().toLowerCase()
  const rows = history.value.steps.filter((s) =>
    (s.step + ' ' + s.tool).toLowerCase().includes(text),
  )
  const key = order.value
  if (key !== 'flow') rows.sort((a, b) => (b[key]?.median ?? -1) - (a[key]?.median ?? -1))
  return rows
})
const timeMax = computed(() =>
  Math.max(0, ...history.value.steps.map((s) => s.elapsedSeconds?.max ?? 0)),
)
const memoryMax = computed(() =>
  Math.max(0, ...history.value.steps.map((s) => s.peakRssMiB?.max ?? 0)),
)
const chosen = ref('')
watch(
  () => props.selection,
  (selection) => {
    if (selection) {
      search.value = selection.step
      chosen.value = selection.step
    }
  },
  { immediate: true },
)
const selected = computed(
  () => steps.value.find((s) => s.step === chosen.value) ?? steps.value[0],
)

function preview() {
  if (invalid.value || props.pending) return
  emit('preview', { historyLimit: count.value ?? undefined })
}
</script>

<template>
  <div class="ea-stack">
    <section class="ea-card">
      <div class="ea-toolbar">
        <h3>
          {{ t('Project workspaces', '本项目工作区') }} · {{ history.sampled }} /
          {{ history.total }}
        </h3>
        <form class="ea-row" @submit.prevent="preview">
          <label class="ea-row">
            {{ t('Other workspaces to sample', '其他工作区采样上限') }}
            <input
              v-model="limit"
              class="qt-input qt-number"
              inputmode="numeric"
              :placeholder="t('Default', '默认')"
              :disabled="pending"
              :aria-invalid="invalid"
            />
          </label>
          <button class="ea-btn" :disabled="pending || invalid" type="submit">
            {{ t('Refresh history', '刷新历史') }}
          </button>
        </form>
      </div>
      <div v-if="invalid" role="alert" class="ea-value" data-tone="bad">
        {{ t('Use a whole number', '请输入整数') }} · 1 – {{ limits.historyLimit }}
      </div>
      <div v-if="history.skipped || history.truncated" class="ea-note" data-tone="warn">
        <span v-if="history.truncated"
          >{{ t('Limited sample.', '仅显示采样范围内的记录。') }}
        </span>
        {{ t('Unavailable', '无法读取') }} {{ history.skipped }}
      </div>
      <div v-if="history.index" class="ea-muted">
        {{ t('External index', '工作区外的项目索引') }} ·
        {{ indexStatus[history.index.status] }} ·
        {{ history.index.bytes.toLocaleString() }} B ·
        {{ t('Matching / stored', '匹配 / 已存') }} {{ history.index.matched }} /
        {{ history.index.stored }}
        <span class="qt-note">{{
          t(
            'Analysis reads live data. This view does not save an index.',
            '分析以现有实测数据为准。查看本页不会保存索引。',
          )
        }}</span>
      </div>
      <details>
        <summary>
          {{ t('View measurements and select a baseline', '查看各工作区实测与选择基线') }}
        </summary>
        <div class="ea-muted">
          {{
            t(
              'Time sums the recorded durations of successful steps. Memory is the highest sampled peak of those steps. Parallel scheduling can change both totals.',
              '耗时为成功步骤的已记录时间之和，内存取其中单步采样峰值的最大值。并行运行时，实际总耗时和峰值可能不同。',
            )
          }}
        </div>
        <div class="ea-scroll">
          <table :aria-label="t('Workspace measurements', '工作区实测')">
            <thead>
              <tr>
                <th>{{ t('Workspace', '工作区') }}</th>
                <th>{{ t('Match', '可比性') }}</th>
                <th>{{ t('Execution', '执行') }}</th>
                <th>{{ t('Gate', '门禁') }}</th>
                <th>{{ t('Delivery', '交付') }}</th>
                <th>{{ t('Elapsed', '耗时') }}</th>
                <th>{{ t('Peak RSS', '峰值 RSS') }}</th>
                <th>{{ t('Baseline', '基线') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="w in history.workspaces" :key="w.workspaceId">
                <th scope="row" class="qt-wrap">
                  {{ w.workspaceId }} · r{{ w.workspaceRevision }}
                  <span v-if="w.sourceWorkspaceId" class="qt-note"
                    >← {{ w.sourceWorkspaceId }}</span
                  >
                </th>
                <td>{{ term(w.match) }}</td>
                <td>
                  <span :data-tone="qualityTone(w.states.execution)" class="ea-value">{{
                    qualityLabel(locale, w.states.execution)
                  }}</span>
                </td>
                <td>
                  <span :data-tone="qualityTone(w.states.gate)" class="ea-value">{{
                    qualityLabel(locale, w.states.gate)
                  }}</span>
                </td>
                <td>{{ qualityLabel(locale, w.states.delivery) }}</td>
                <td>{{ duration(w.elapsedSeconds) }}</td>
                <td>{{ formatValue(w.peakRssMiB, 'MiB') }}</td>
                <td>
                  <button
                    v-if="w.workspaceId !== report.workspaceId"
                    type="button"
                    class="ea-link"
                    :disabled="pending"
                    @click="emit('compare', w.workspaceId)"
                  >
                    {{ t('Compare', '选作基线') }}
                  </button>
                  <span v-else>—</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </details>
    </section>

    <section class="ea-card">
      <header class="ea-toolbar">
        <h3>{{ t('Step estimates', '各步骤资源预估') }}</h3>
        <div class="ea-row">
          <input
            v-model="search"
            type="search"
            class="qt-input"
            :aria-label="t('Find a step or tool', '筛选步骤或工具')"
            :placeholder="t('Find a step or tool', '筛选步骤或工具')"
          />
          <select v-model="order" class="qt-input" :aria-label="t('Order', '排序')">
            <option value="flow">{{ t('Flow order', '流程顺序') }}</option>
            <option value="elapsedSeconds">
              {{ t('Longest first', '耗时从高到低') }}
            </option>
            <option value="peakRssMiB">
              {{ t('Most memory first', '内存从高到低') }}
            </option>
          </select>
          <button v-if="search" class="ea-link" type="button" @click="search = ''">
            {{ t('Show all steps', '显示全部步骤') }}
          </button>
        </div>
      </header>
      <div class="ea-muted">
        {{
          t(
            'Completed steps may include this workspace. A line spans the observed range and a tick marks the median. P90 is the 90th percentile. Usage can be higher.',
            '参考已完成步骤，可能包含当前工作区。横线表示实测范围，竖线表示中位数。P90 表示第 90 百分位，实际用量可能更高。',
          )
        }}
      </div>
      <div v-if="!steps.length" class="ea-note">
        {{ t('No matching step records.', '暂无匹配的步骤记录。') }}
      </div>
      <template v-else>
        <div class="ea-scroll">
          <table :aria-label="t('Resource estimates', '资源预估')">
            <thead>
              <tr>
                <th>{{ t('Step · tool', '步骤 · 工具') }}</th>
                <th class="ea-left">{{ t('Elapsed time', '运行时间') }}</th>
                <th class="ea-left">{{ t('Peak memory (RSS)', '峰值内存 RSS') }}</th>
                <th>{{ t('Source', '参考来源') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="row in steps"
                :key="row.step"
                :aria-selected="row.step === selected?.step"
              >
                <th scope="row" class="qt-wrap">
                  <button
                    type="button"
                    class="ea-link"
                    :aria-pressed="row.step === selected?.step"
                    @click="chosen = row.step"
                  >
                    {{ row.step }}
                  </button>
                  <span class="qt-note">{{ row.tool }}</span>
                </th>
                <td>
                  <ResourceRange
                    :locale="locale"
                    :data="row.elapsedSeconds"
                    :current="row.currentSeconds"
                    :ceiling="timeMax"
                    unit="s"
                  />
                </td>
                <td>
                  <ResourceRange
                    :locale="locale"
                    :data="row.peakRssMiB"
                    :current="row.currentPeakRssMiB"
                    :ceiling="memoryMax"
                    unit="MiB"
                  />
                </td>
                <td>
                  {{ term(row.reference) }}
                  <span class="qt-note">
                    {{ t('Failed', '失败') }} {{ row.failed }} ·
                    {{ t('Excluded', '排除') }} {{ row.excluded }}
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="selected" class="qt-panel ea-stack" aria-live="polite">
          <strong>{{ selected.step }} · {{ t('Sample details', '样本依据') }}</strong>
          <div>
            {{ t('Workspaces', '工作区') }} ·
            <code>{{ selected.sourceIds.join(', ') || '—' }}</code>
          </div>
          <div v-if="selected.conditions.length">
            {{ selected.conditions.map(term).join(' · ') }}
          </div>
        </div>
      </template>
    </section>
  </div>
</template>
