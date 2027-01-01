<template>
  <section class="pareto-panel" :aria-label="ui('Sweep Pareto 比较')">
    <header class="recommendation">
      <div class="recommendation-heading">
        <strong>{{ ui('Sweep Pareto 比较') }}</strong>
        <span class="badge confirmation-badge">{{ ui('采纳前需人工确认') }}</span>
      </div>
      <p v-if="comparison.recommendedCandidateId">
        <span class="badge recommended">{{ ui('推荐') }}</span>
        <code>{{ comparison.recommendedCandidateId }}</code>
      </p>
      <p v-if="comparison.rationale">{{ comparison.rationale }}</p>
    </header>

    <svg
      v-if="plot.points.length"
      viewBox="0 0 360 194"
      role="group"
      :aria-label="ui('Pareto 散点图')"
    >
      <text x="58" y="15" class="axis-text">{{ ui('Setup WNS (ns)') }}</text>
      <path d="M 58 27 V 145 H 343" class="axes" />
      <line x1="58" x2="343" :y1="plot.zeroY" :y2="plot.zeroY" class="zero-line" />
      <text x="51" :y="plot.zeroY + 3" text-anchor="end" class="axis-text">0 ns</text>
      <text
        v-for="tick in plot.yTicks"
        :key="tick.y"
        x="51"
        :y="tick.y + 3"
        text-anchor="end"
        class="axis-text"
      >
        {{ tick.label }}
      </text>
      <text x="62" y="162" class="axis-text">{{ plot.minX }}</text>
      <text x="339" y="162" text-anchor="end" class="axis-text">{{ plot.maxX }}</text>
      <text x="200" y="183" text-anchor="middle" class="axis-text">{{ plot.label }}</text>
      <polyline v-if="plot.frontier" :points="plot.frontier" class="frontier" />
      <g
        v-for="point in plot.points"
        :key="point.row.key"
        :class="['point', point.row.kind]"
        :transform="`translate(${point.x} ${point.y})`"
        role="button"
        tabindex="0"
        :aria-label="`${point.row.workspaceId} · WNS ${point.row.metrics.wnsNs} ns`"
        :aria-pressed="selectedId === point.row.key"
        @click="select(point.row.key)"
        @keydown.enter.prevent="select(point.row.key)"
        @keydown.space.prevent="select(point.row.key)"
        @pointerenter="hoveredId = point.row.key"
        @pointerleave="hoveredId = null"
        @focus="hoveredId = point.row.key"
        @blur="hoveredId = null"
      >
        <title data-user-content>{{ point.row.workspaceId }}</title>
        <circle r="10" class="point-hit" />
        <path
          v-if="!point.row.candidate"
          d="M 0 -5 L 5 0 L 0 5 L -5 0 Z"
          class="marker"
        />
        <path
          v-else-if="point.row.kind === 'dirty' || point.row.kind === 'failed'"
          d="M 0 -5 L 5 4 H -5 Z"
          class="marker"
        />
        <circle v-else r="4.5" class="marker" />
      </g>
    </svg>
    <p v-else class="empty">{{ ui('当前没有可绘制的 Setup WNS 数据。') }}</p>

    <div v-if="inspected" class="inspector" :aria-label="ui('候选详情')">
      <strong data-user-content>{{ inspected.workspaceId }}</strong>
      <span v-if="!inspected.candidate" class="badge">{{ ui('Baseline') }}</span>
      <span v-if="inspected.failedStep" class="badge"
        >{{ ui('失败步骤') }} {{ stepTitleFor(inspected.failedStep) }}</span
      >
      <dl class="metrics">
        <div v-for="metric in metricLabels" :key="metric.key">
          <dt>{{ metric.label }}</dt>
          <dd>{{ formatSweepMetric(inspected.metrics[metric.key]) }}</dd>
        </div>
      </dl>
      <template v-if="inspected.candidate?.paramDiffs?.length">
        <strong>{{ ui('参数差异') }}</strong>
        <ul class="diffs">
          <li v-for="(diff, index) in inspected.candidate.paramDiffs" :key="index">
            <code>{{ formatSweepParamDiff(diff) }}</code>
          </li>
        </ul>
      </template>
      <p v-if="inspected.candidate?.dominatedBy.length" class="secondary">
        {{ ui('支配候选') }} {{ uiList(inspected.candidate.dominatedBy) }}
      </p>
    </div>

    <div
      class="comparison-scroll"
      role="region"
      :aria-label="ui('候选比较表')"
      tabindex="0"
    >
      <table>
        <thead>
          <tr>
            <th scope="col">{{ ui('候选 ID') }}</th>
            <th scope="col">{{ ui('状态') }}</th>
            <th scope="col">WNS (ns) / Δ</th>
            <th scope="col">TNS (ns)</th>
            <th scope="col">{{ ui('Area (µm²)') }}</th>
            <th scope="col">{{ ui('DRC') }}</th>
            <th scope="col">{{ ui('参数差异') }}</th>
            <th scope="col">{{ ui('采纳') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in rows"
            :key="row.key"
            :class="{ highlighted: inspected?.key === row.key }"
            @pointerenter="hoveredId = row.key"
            @pointerleave="hoveredId = null"
          >
            <th scope="row">
              <button
                data-user-content
                class="select"
                type="button"
                :aria-pressed="selectedId === row.key"
                @click="select(row.key)"
              >
                {{ row.workspaceId }}
              </button>
              <small v-if="row.candidate?.label">{{ row.candidate.label }}</small>
              <span v-if="!row.candidate" class="badge">{{ ui('Baseline') }}</span>
              <span v-if="row.candidate?.paretoOptimal" class="badge pareto"
                >★ Pareto</span
              >
              <span
                v-if="row.candidate?.workspaceId === comparison.recommendedCandidateId"
                class="badge recommended"
                >{{ ui('推荐') }}</span
              >
            </th>
            <td :class="row.kind" :title="stepTitleFor(row.failedStep) || undefined">
              {{ row.status }}
            </td>
            <td class="number">
              {{ formatSweepMetric(row.metrics.wnsNs) }}
              <small v-if="row.candidate">{{
                formatSweepDelta(row.candidate.deltas?.wnsNs)
              }}</small>
            </td>
            <td class="number">{{ formatSweepMetric(row.metrics.tnsNs) }}</td>
            <td class="number">{{ formatSweepMetric(row.metrics.coreAreaUm2) }}</td>
            <td>
              <span
                v-if="row.metrics.drcCount !== null"
                :class="['badge', row.metrics.drcCount === 0 ? 'pareto' : 'dirty']"
              >
                {{ row.metrics.drcCount === 0 ? '0 · Clean' : row.metrics.drcCount }}
              </span>
              <span v-else>—</span>
            </td>
            <td class="param-cell">
              <template v-if="row.candidate?.paramDiffs?.length">
                <code>{{ formatSweepParamDiff(row.candidate.paramDiffs[0]!) }}</code>
                <small v-if="row.candidate.paramDiffs.length > 1">
                  +{{ row.candidate.paramDiffs.length - 1 }}
                </small>
              </template>
              <span v-else>—</span>
            </td>
            <td class="preview-cell">
              <span
                v-if="row.candidate"
                :title="
                  previewDisabledReason(row.candidate) ||
                  '预览将写入基线 Workspace 的参数'
                "
              >
                <button
                  type="button"
                  :disabled="Boolean(previewDisabledReason(row.candidate))"
                  @click="preview(row.candidate)"
                >
                  {{ ui('预览采纳') }}
                </button>
              </span>
              <span v-else>—</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { ui, uiList } from '@/i18n/messages'

import { computed, ref } from 'vue'
import {
  measuredComparison,
  sweepCandidateSucceeded,
  type CopilotPolicy,
  type CopilotSweepCandidate,
  type CopilotSweepComparison,
  type CopilotSweepMetrics,
} from '@ecos-studio/shared'
import {
  formatSweepDelta,
  formatSweepMetric,
  formatSweepParamDiff,
} from './copilotSweepFormat'

const props = defineProps<{
  comparison: CopilotSweepComparison
  policy?: CopilotPolicy
  previewUnavailable?: string
}>()
const comparison = computed(() => measuredComparison(props.comparison))
const emit = defineEmits<{ preview: [candidate: CopilotSweepCandidate] }>()
const selectedId = ref<string | null>(null)
const hoveredId = ref<string | null>(null)
const metricLabels: { key: keyof CopilotSweepMetrics; label: string }[] = [
  { key: 'wnsNs', label: 'WNS (ns)' },
  { key: 'tnsNs', label: 'TNS (ns)' },
  { key: 'coreAreaUm2', label: 'Area (µm²)' },
  { key: 'utilization', label: 'Utilization' },
  { key: 'drcCount', label: 'DRC' },
  { key: 'lvsClean', label: 'LVS' },
  { key: 'wirelengthUm', label: 'Wirelength (µm)' },
]

function markerKind(candidate: CopilotSweepCandidate): string {
  if (!sweepCandidateSucceeded(candidate)) return 'failed'
  if ((candidate.metrics.drcCount ?? 0) > 0) return 'dirty'
  if (candidate.paretoOptimal && candidate.metrics.drcCount === 0) return 'pareto'
  return 'dominated'
}

const rows = computed(() => [
  { ...comparison.value.baseline, key: 'baseline', candidate: null, kind: 'baseline' },
  ...comparison.value.candidates.map((candidate) => ({
    ...candidate,
    key: `candidate:${candidate.workspaceId}`,
    candidate,
    kind: markerKind(candidate),
  })),
])
const inspected = computed(
  () =>
    rows.value.find((row) => row.key === (hoveredId.value ?? selectedId.value)) ??
    rows.value.find(
      (row) => row.candidate?.workspaceId === comparison.value.recommendedCandidateId,
    ) ??
    rows.value[0],
)

const plot = computed(() => {
  const samples = rows.value.flatMap((row, index) => {
    const { wnsNs: wns } = row.metrics
    return wns === null ? [] : [{ row, index, wns }]
  })
  const hasArea = samples.every(({ row }) => row.metrics.coreAreaUm2 !== null)
  const hasUtilization = samples.every(({ row }) => row.metrics.utilization !== null)
  const label = hasArea
    ? 'Core Area (µm²)'
    : hasUtilization
      ? ui('Utilization')
      : 'Candidate Index'
  const values = samples.map((sample) => ({
    ...sample,
    value: hasArea
      ? sample.row.metrics.coreAreaUm2!
      : hasUtilization
        ? sample.row.metrics.utilization!
        : sample.index,
  }))
  const minX = Math.min(...values.map(({ value }) => value))
  const maxX = Math.max(...values.map(({ value }) => value))
  const minY = Math.min(0, ...values.map(({ wns }) => wns))
  const maxY = Math.max(0, ...values.map(({ wns }) => wns))
  const scaleY = (wns: number) =>
    minY === maxY ? 86 : 137 - ((wns - minY) / (maxY - minY)) * 102
  const points = values.map(({ row, value, wns }) => ({
    row,
    x: minX === maxX ? 200 : 67 + ((value - minX) / (maxX - minX)) * 267,
    y: scaleY(wns),
  }))
  const frontierIds = new Set(comparison.value.paretoFrontier)
  const frontier = points
    .filter(({ row }) => row.kind === 'pareto' && frontierIds.has(row.workspaceId))
    .sort((a, b) => a.x - b.x || a.y - b.y)
  const yTicks = [minY, maxY]
    .filter((wns) => wns !== 0 && Math.abs(scaleY(wns) - scaleY(0)) >= 12)
    .map((wns) => ({ y: scaleY(wns), label: formatSweepMetric(wns) }))
  return {
    points,
    yTicks,
    zeroY: scaleY(0),
    minX: formatSweepMetric(minX),
    maxX: minX === maxX ? '' : formatSweepMetric(maxX),
    label,
    frontier:
      frontier.length > 1 ? frontier.map(({ x, y }) => `${x},${y}`).join(' ') : '',
  }
})

function select(id: string): void {
  hoveredId.value = null
  selectedId.value = id
}

function previewDisabledReason(candidate: CopilotSweepCandidate): string {
  if (candidate.workspaceId === comparison.value.baselineWorkspaceId)
    return ui('基线 Workspace 无需采纳')
  if (!sweepCandidateSucceeded(candidate)) return ui('候选运行失败或未完成，无法预览采纳')
  if (props.policy !== 'workspace-write') return ui('预览采纳需要 workspace-write 权限')
  return props.previewUnavailable ?? ''
}

function preview(candidate: CopilotSweepCandidate): void {
  if (!previewDisabledReason(candidate)) emit('preview', candidate)
}
</script>

<style scoped>
.pareto-panel {
  display: grid;
  gap: 8px;
  min-width: 0;
  padding: 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-secondary);
}
.recommendation,
.inspector {
  display: grid;
  gap: 5px;
  padding: 7px;
  border-radius: 5px;
  background: var(--bg-primary);
  overflow-wrap: anywhere;
}
.recommendation {
  border-inline-start: 2px solid var(--accent-color);
}
.recommendation-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.recommendation code {
  margin-inline-start: 4px;
}
p,
dl,
dd {
  margin: 0;
}
.badge {
  display: inline-block;
  margin-inline-end: 3px;
  padding: 0 4px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  white-space: nowrap;
  font-size: 10px;
  color: var(--text-secondary);
}
.inspector > .badge {
  justify-self: start;
}
.confirmation-badge,
.recommended {
  color: var(--accent-color);
}
.pareto {
  color: var(--success-color);
}
.dirty {
  color: var(--warn-color);
}
.failed {
  color: var(--danger-color);
}
.baseline {
  color: var(--accent-color);
}
.dominated,
.secondary,
.empty {
  color: var(--text-secondary);
}
svg {
  display: block;
  width: 100%;
}
.axes,
.zero-line {
  fill: none;
  stroke: var(--text-secondary);
  stroke-width: 0.75;
}
.zero-line {
  stroke-dasharray: 4 4;
  opacity: 0.75;
}
.axis-text {
  fill: var(--text-secondary);
  font-size: 10px;
}
.frontier {
  fill: none;
  stroke: var(--success-color);
  stroke-width: 1.5;
}
.point {
  cursor: pointer;
}
.point-hit {
  fill: transparent;
  stroke: transparent;
}
.marker {
  fill: currentColor;
  stroke: var(--bg-secondary);
  stroke-width: 0.8;
}
.point:hover .point-hit,
.point:focus-visible .point-hit,
.point[aria-pressed='true'] .point-hit {
  stroke: currentColor;
}
.metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(82px, 1fr));
  gap: 5px;
  font-variant-numeric: tabular-nums;
}
.metrics dt {
  color: var(--text-secondary);
  font-size: 10px;
}
.diffs {
  margin: 0;
  padding-inline-start: 17px;
}
.comparison-scroll {
  overflow-x: auto;
}
table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 11px;
}
th,
td {
  padding: 4px 6px;
  border-bottom: 1px solid var(--border-color);
}
th {
  text-align: start;
}
thead,
.number,
.preview-cell {
  white-space: nowrap;
}
.number {
  font-variant-numeric: tabular-nums;
}
.highlighted {
  background: var(--bg-primary);
}
.param-cell {
  min-width: 110px;
  overflow-wrap: anywhere;
}
small {
  display: block;
  color: var(--text-secondary);
}
button {
  border: 1px solid var(--border-color);
  border-radius: 5px;
  padding: 3px 5px;
  color: var(--text-primary);
  background: var(--bg-primary);
  cursor: pointer;
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
.select {
  display: block;
  max-width: 135px;
  padding: 0;
  border-color: transparent;
  background: transparent;
  text-align: start;
  overflow-wrap: anywhere;
  font: inherit;
  text-decoration: underline;
  text-underline-offset: 2px;
}
</style>
