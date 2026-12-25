<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { formatValue, qualityLabel } from '../qualityLabels'
import type { Comparison, TuningProps } from './tuningModel'
import { displayMetrics, useTuningLabels } from './tuningLabels'

const props = defineProps<Pick<TuningProps, 'report' | 'locale' | 'pending'>>()
const emit = defineEmits<{ compare: [id: string]; open: [id: string] }>()
const { t, term, metric } = useTuningLabels(props)
const comparison = computed(() => props.report.comparison)
const workspaces = computed(
  () => new Map(props.report.history.workspaces.map((w) => [w.workspaceId, w])),
)
type Point = Comparison['points'][number]
const selectedId = ref('')
const selected = computed(() =>
  comparison.value.points.find((p) => p.workspaceId === selectedId.value),
)
const units = computed(
  () => new Map(comparison.value.catalog.map((m) => [m.metric, m.unit])),
)
const axes = computed(() =>
  displayMetrics(comparison.value, comparison.value.catalog).filter((m) =>
    comparison.value.points.some((p) => Object.hasOwn(p.metrics, m.metric)),
  ),
)
const xKey = ref('')
const yKey = ref('')
const columns = computed(() => [
  ...new Set(
    [
      ...comparison.value.objectives,
      ...axes.value.slice(0, 3).map((m) => m.metric),
      xKey.value,
      yKey.value,
    ].filter(Boolean),
  ),
])
const groups = ['candidate', 'screen', 'observation', 'excluded'] as const
const tone = {
  candidate: 'good',
  screen: 'neutral',
  observation: 'warn',
  excluded: 'bad',
} as const
const frontiers = computed(() =>
  groups.map((status) => {
    const points = comparison.value.points.filter((p) => p.status === status)
    return {
      status,
      count: points.length,
      frontier: points.filter((p) => p.pareto).map((p) => p.workspaceId),
    }
  }),
)
const selectedTrial = computed(() => props.report.tuning?.selection?.workspaceId)

watch(
  comparison,
  (current, before) => {
    const selected = axes.value.map((m) => m.metric)
    if (
      before &&
      current.policyDigest === before.policyDigest &&
      selected.includes(xKey.value) &&
      selected.includes(yKey.value)
    )
      return
    xKey.value = selected[0] ?? ''
    yKey.value = selected[1] ?? ''
  },
  { immediate: true },
)

function choose(axis: 'x' | 'y', event: Event) {
  const key = (event.currentTarget as HTMLSelectElement).value
  const [primary, other] = axis === 'x' ? [xKey, yKey] : [yKey, xKey]
  if (other.value === key) other.value = primary.value
  primary.value = key
}

const plot = computed(() => {
  const points = comparison.value.points.flatMap((p) => {
    const x = p.metrics[xKey.value]
    const y = p.metrics[yKey.value]
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      p.match === 'incompatible' ||
      p.match === 'insufficient'
    )
      return []
    return [{ point: p, x, y }]
  })
  if (points.length < 2) return null
  const bounds = (key: 'x' | 'y') => {
    const values = points.map((p) => p[key])
    const min = Math.min(...values)
    const max = Math.max(...values)
    return {
      min,
      max,
      position: (n: number) =>
        min === max ? '50%' : ((n - min) / (max - min)) * 100 + '%',
    }
  }
  return { points, x: bounds('x'), y: bounds('y') }
})

const guides = computed(() => {
  const area = plot.value
  if (!area) return []
  return comparison.value.constraints.flatMap((c) => {
    const axis = c.metric === xKey.value ? 'x' : c.metric === yKey.value ? 'y' : null
    if (!axis) return []
    const { min, max, position } = area[axis]
    if (min === max || c.value < min || c.value > max) return []
    return [
      {
        axis,
        offset: position(c.value),
        label: metric(c.metric) + ' ' + c.operator + ' ' + c.value + ' ' + c.unit,
      },
    ]
  })
})

function reading(p: Point, key: string) {
  return metric(key) + ' ' + formatValue(p.metrics[key], units.value.get(key))
}

function pointLabel(p: Point) {
  return [
    p.workspaceId,
    term(p.status),
    reading(p, xKey.value),
    reading(p, yKey.value),
  ].join(' · ')
}
</script>

<template>
  <section class="ea-stack">
    <div v-if="comparison.points.length" class="ea-scroll">
      <table :aria-label="t('Project measurements', '项目内实测值')">
        <thead>
          <tr>
            <th>{{ t('Workspace', '工作区') }}</th>
            <th>{{ t('Group', '组别') }}</th>
            <th>{{ t('Recorded gate', '已有门禁记录') }}</th>
            <th v-for="key in columns" :key="key" :title="key">
              {{ metric(key) }} · {{ units.get(key) }}
            </th>
            <th v-for="(c, index) in comparison.constraints" :key="'constraint-' + index">
              {{ t('Margin', '余量') }} · {{ metric(c.metric) }} {{ c.operator }}
              {{ c.value }} {{ c.unit }}
            </th>
            <th>{{ t('Actions', '操作') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="p in comparison.points"
            :key="p.workspaceId"
            :aria-selected="p.workspaceId === selected?.workspaceId"
          >
            <th scope="row" class="qt-wrap">
              <button
                data-user-content
                type="button"
                class="ea-link"
                :aria-pressed="p.workspaceId === selected?.workspaceId"
                @click="selectedId = selectedId === p.workspaceId ? '' : p.workspaceId"
              >
                {{ p.workspaceId }}
              </button>
              <span v-if="p.workspaceId === report.workspaceId" class="qt-note">{{
                term('current')
              }}</span>
              <span v-else-if="p.workspaceId === comparison.baselineId" class="qt-note">{{
                t('Baseline', '对照基线')
              }}</span>
              <span v-if="p.workspaceId === selectedTrial" class="qt-note">{{
                t('Guidance source', '建议依据')
              }}</span>
            </th>
            <td>{{ term(p.status) }} <strong v-if="p.pareto"> · Pareto</strong></td>
            <td>
              {{
                qualityLabel(
                  locale,
                  workspaces.get(p.workspaceId)?.states.gate ?? 'unknown',
                )
              }}
            </td>
            <td v-for="key in columns" :key="key">{{ formatValue(p.metrics[key]) }}</td>
            <td v-for="(c, index) in comparison.constraints" :key="'constraint-' + index">
              <span
                class="ea-value"
                :data-tone="
                  p.margins[index] != null && p.margins[index] < 0 ? 'bad' : 'neutral'
                "
              >
                {{ formatValue(p.margins[index], c.unit) }}
              </span>
            </td>
            <td class="qt-actions">
              <button
                v-if="
                  p.workspaceId !== report.workspaceId &&
                  p.workspaceId !== comparison.baselineId
                "
                type="button"
                class="ea-link"
                :disabled="pending"
                @click="emit('compare', p.workspaceId)"
              >
                {{ t('Use as baseline', '设为对照基线') }}
              </button>
              <button type="button" class="ea-link" @click="emit('open', p.workspaceId)">
                {{ t('Open workspace', '打开工作区') }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <details v-if="axes.length > 1">
      <summary>
        {{ t('Explore PPA chart and trade-offs', '查看 PPA 分布图与指标取舍') }}
      </summary>
      <div class="ea-stack">
        <div v-if="comparison.objectives.length" class="ea-stack">
          <div class="ea-row">
            <strong>{{
              report.tuning
                ? t('Active objectives', '已选目标')
                : t('Legacy comparison objectives', '旧版对照目标')
            }}</strong>
            <span v-for="key in comparison.objectives" :key="key" class="ea-pill">{{
              metric(key)
            }}</span>
          </div>
          <div class="ea-muted">
            {{
              t(
                'Rings show non-dominated measurements within each group. ECC considers constraints and the available evidence separately when selecting a change.',
                '圆环标记各组内的 Pareto 前沿。ECC 还会结合约束和证据判断是否提出参数调整。',
              )
            }}
          </div>
        </div>
        <div v-else class="ea-muted">
          {{
            t(
              'No objectives set. All samples are outside the frontier until objectives are selected.',
              '尚未设置目标，各工作区均不参与前沿筛选。当前坐标仅用于查看实测值。',
            )
          }}
        </div>
        <div v-if="comparison.objectives.length" class="ea-row">
          <template v-for="group in frontiers" :key="group.status">
            <span
              v-if="group.count"
              class="ea-dot qt-group"
              :data-tone="tone[group.status]"
            >
              {{ term(group.status) }} {{ group.count }}
              <strong v-if="group.frontier.length">
                · Pareto {{ group.frontier.join(', ') }}</strong
              >
            </span>
          </template>
        </div>
        <div v-if="axes.length > 1" class="ea-row">
          <label v-for="axis in ['x', 'y'] as const" :key="axis" class="ea-row qt-grow">
            {{ axis.toUpperCase() }}
            <select
              :value="axis === 'x' ? xKey : yKey"
              class="qt-input qt-grow"
              @change="choose(axis, $event)"
            >
              <option
                v-for="m in axes"
                :key="m.metric"
                :value="m.metric"
                :title="m.metric"
              >
                {{ metric(m.metric) }} · {{ m.unit }} · {{ term(m.direction) }}
              </option>
            </select>
          </label>
        </div>
        <div
          v-if="plot"
          class="qt-chart"
          role="group"
          :aria-label="t('PPA measurements', 'PPA 实测分布')"
        >
          <div class="qt-vertical">
            <span>{{ formatValue(plot.y.max) }}</span>
            <span>Y</span>
            <span>{{ formatValue(plot.y.min) }}</span>
          </div>
          <div class="qt-plot">
            <span
              v-for="line in guides"
              :key="line.label"
              :class="['qt-guide', 'qt-guide-' + line.axis]"
              :style="line.axis === 'x' ? { left: line.offset } : { bottom: line.offset }"
              aria-hidden="true"
            />
            <button
              v-for="{ point, x, y } in plot.points"
              :key="point.workspaceId"
              type="button"
              class="qt-point"
              :class="{ 'qt-frontier': point.pareto }"
              :aria-pressed="selected?.workspaceId === point.workspaceId"
              :title="pointLabel(point)"
              :aria-label="pointLabel(point)"
              :data-tone="comparison.objectives.length ? tone[point.status] : 'neutral'"
              :style="{ left: plot.x.position(x), bottom: plot.y.position(y) }"
              @click="selectedId = point.workspaceId"
            />
          </div>
          <div class="ea-toolbar qt-horizontal">
            <span>{{ formatValue(plot.x.min) }}</span>
            <span>X</span>
            <span>{{ formatValue(plot.x.max) }}</span>
          </div>
        </div>
        <div v-if="guides.length" class="qt-note">
          {{ t('Dashed lines', '图中虚线') }} ·
          {{ guides.map((g) => g.label).join(' · ') }}
        </div>
        <div v-if="plot" class="qt-note">
          {{
            t(
              'Chart includes comparable or observational pairs with both readings. Select a point or table row. Identical points overlap.',
              '图中显示两轴都有读数的可比或观察样本。点击数据点或表中工作区查看详情，相同读数会重叠。',
            )
          }}
        </div>
        <div v-if="comparison.constraints.length" class="ea-muted">
          {{
            t(
              'Constraint margins below zero indicate a violation. A dash means the measurement is missing.',
              '约束余量小于零表示未满足要求，横杠表示缺测。',
            )
          }}
        </div>
      </div>
    </details>
    <div v-if="selected" class="qt-panel ea-stack" aria-live="polite">
      <header class="ea-toolbar">
        <strong
          >{{ selected.workspaceId }}
          <template v-if="workspaces.has(selected.workspaceId)">
            · r{{ workspaces.get(selected.workspaceId)?.workspaceRevision }}</template
          >
          · {{ term(selected.match) }} · {{ term(selected.status) }}</strong
        >
      </header>
      <div v-if="selected.reasons.length">
        {{ selected.reasons.map(term).join(' · ') }}
      </div>
      <div v-if="selected.parameterChanges !== null">
        {{ t('Changed parameters vs current', '相对当前工作区发生变化的参数') }} ·
        {{ selected.parameterChanges }}
      </div>
      <details v-if="Object.keys(selected.metrics).length">
        <summary>
          {{ t('All measurements', '全部实测值') }} ·
          {{ Object.keys(selected.metrics).length }}
        </summary>
        <div class="ea-row">
          <span
            v-for="(_, key) in selected.metrics"
            :key="key"
            class="ea-pill"
            :title="key"
            >{{ reading(selected, key) }}</span
          >
        </div>
      </details>
    </div>
  </section>
</template>

<style scoped>
.qt-actions .ea-link + .ea-link {
  margin-inline-start: 10px;
}
.qt-group {
  white-space: normal;
  overflow-wrap: anywhere;
}
.qt-chart {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  grid-template-rows: 155px auto;
  gap: 12px;
  padding: 10px 12px 0 0;
  color: var(--text-secondary);
  font-size: 11px;
}
.qt-vertical {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  text-align: end;
}
.qt-horizontal {
  grid-column: 2;
}
.qt-plot {
  position: relative;
  background-image:
    linear-gradient(var(--border-subtle) 1px, transparent 1px),
    linear-gradient(90deg, var(--border-subtle) 1px, transparent 1px);
  background-size: 25% 50%;
  border-bottom: 1px solid var(--border-color);
  border-right: 1px solid var(--border-subtle);
}
.qt-guide {
  position: absolute;
  pointer-events: none;
}
.qt-guide-x {
  inset-block: 0;
  border-left: 1px dashed var(--text-secondary);
}
.qt-guide-y {
  inset-inline: 0;
  border-bottom: 1px dashed var(--text-secondary);
}
.qt-plot .qt-point {
  position: absolute;
  height: 12px;
  width: 12px;
  border-radius: 50%;
  padding: 0;
  border: 2px solid var(--bg-secondary);
  background: var(--ea-tone);
  transform: translate(-50%, 50%);
}
.qt-point.qt-frontier {
  box-shadow: 0 0 0 2px var(--ea-tone);
}
.qt-point[aria-pressed='true'] {
  z-index: 1;
}
.qt-point[aria-pressed='true']::after {
  content: '';
  position: absolute;
  inset: -7px;
  border: 2px solid var(--accent-color);
  border-radius: 4px;
}
</style>
