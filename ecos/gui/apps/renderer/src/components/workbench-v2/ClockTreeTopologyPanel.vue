<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { init, use, type ComposeOption } from 'echarts/core'
import { BarChart, type BarSeriesOption } from 'echarts/charts'
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  type DataZoomComponentOption,
  type GridComponentOption,
  type LegendComponentOption,
  type TooltipComponentOption,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { canonicalizeStageName, resolveContainedLocalPath } from '@ecos-studio/shared'
import {
  flowInsightsSeriesPalette,
  readFlowInsightsChartTokens,
} from '@/components/flow-insights/flowInsightsChartTheme'
import { readOptionalProjectTextFile } from '@/utils/projectFiles'
import { useThemeStore } from '@/stores/themeStore'
import { extractClockTreeSummary } from './clockTreeModel'
import { useWorkbenchI18n } from './workbenchV2I18n'

use([
  BarChart,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  CanvasRenderer,
])
type ChartOption = ComposeOption<
  | BarSeriesOption
  | DataZoomComponentOption
  | GridComponentOption
  | LegendComponentOption
  | TooltipComponentOption
>

const props = defineProps<{
  workspacePath?: string
  stepState?: string
  busy?: boolean
}>()
const emit = defineEmits<{ 'locate-clock': [name: string] }>()
const { label } = useWorkbenchI18n()
const theme = useThemeStore()
const model = shallowRef(extractClockTreeSummary(null))
const chartRoot = ref<HTMLDivElement>()

async function readJson(workspace: string, relativePath: string) {
  try {
    const path = resolveContainedLocalPath(workspace, relativePath)
    const text = await readOptionalProjectTextFile(path)
    return text ? (JSON.parse(text) as unknown) : null
  } catch {
    return null
  }
}

watch(
  [() => props.workspacePath, () => props.stepState],
  async ([workspace], _, onCleanup) => {
    model.value = extractClockTreeSummary(null)
    if (!workspace) return
    let active = true
    onCleanup(() => {
      active = false
    })
    const flow = (await readJson(workspace, 'home/flow.json')) as {
      steps?: Array<{ name?: unknown; directory?: unknown }>
    } | null
    const step = Array.isArray(flow?.steps)
      ? flow.steps.find(
          (entry) =>
            typeof entry?.name === 'string' &&
            canonicalizeStageName(entry.name) === 'CTS',
        )
      : undefined
    const paths = new Set([
      ...(typeof step?.directory === 'string'
        ? [
            `${step.directory}/feature/cts.step.json`,
            `${step.directory}/feature/CTS.step.json`,
          ]
        : []),
      '08_cts_ecc/feature/cts.step.json',
      'cts_ecc/feature/cts.step.json',
      'CTS_ecc/feature/CTS.step.json',
    ])
    for (const path of paths) {
      if (!active) return
      const result = extractClockTreeSummary(await readJson(workspace, path))
      if (!active) return
      if (result.available) {
        model.value = result
        return
      }
    }
  },
  { immediate: true },
)

const format = (value: number | null, unit = '') =>
  value === null
    ? '—'
    : `${value.toLocaleString(undefined, { maximumFractionDigits: 9 })}${unit}`
const formatNs = (value: number | null, unit = '') =>
  value === null
    ? '—'
    : `${value.toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 4 })}${unit}`
const chips = computed(() => {
  const s = model.value.summary
  return [
    { label: label('Clocks', '时钟'), value: format(s.clockCount) },
    {
      label: label('Buffers / Levels', '缓冲器 / 层数'),
      value: `${format(s.bufferCount)} / ${format(s.maxLevel)}`,
      detail:
        label('Buffer area', '缓冲器面积') +
        ' ' +
        format(s.bufferAreaUm2, ' µm²') +
        ' · ' +
        label('Buffers per path', '每条路径的缓冲器数') +
        ` ${format(s.minPathBuffers)}–${format(s.maxPathBuffers)}`,
    },
    { label: label('Worst Skew', '最差偏斜'), value: formatNs(s.worstSkewNs, ' ns') },
    { label: label('Max Latency', '最大延迟'), value: formatNs(s.worstLatencyNs, ' ns') },
    {
      label: label('Clock Wirelength', '时钟线长'),
      value: format(s.totalWirelength, ' µm'),
      detail:
        label('Longest clock net', '最长时钟网络') + ' ' + format(s.maxWirelength, ' µm'),
    },
  ]
})
const series = computed(
  () =>
    [
      { key: 'targetSkewNs', name: label('Target skew', '目标偏斜') },
      { key: 'initialSkewNs', name: label('Initial skew', '初始偏斜') },
      { key: 'optimizedSkewNs', name: label('Optimized skew', '优化后偏斜') },
      { key: 'minLatencyNs', name: label('Min latency', '最小延迟') },
      { key: 'meanLatencyNs', name: label('Mean latency', '平均延迟') },
      { key: 'maxLatencyNs', name: label('Max latency', '最大延迟') },
    ] as const,
)
const chartClocks = computed(() =>
  model.value.clocks.filter((clock) =>
    series.value.some(({ key }) => clock[key] !== null),
  ),
)
const chartLabel = computed(() =>
  label('Per-clock skew and insertion latency (ns)', '各时钟的偏斜和插入延迟 (ns)'),
)
const visibleRows = 8
watch(
  [chartRoot, chartClocks, series, () => theme.themeName, () => theme.themePreset],
  ([element, clocks, metrics, mode], _, onCleanup) => {
    if (!element) return
    const tokens = readFlowInsightsChartTokens(element, mode)
    const clockNames = clocks.map(({ name }) => name)
    const scrollable = clocks.length > visibleRows
    const option: ChartOption = {
      animation: false,
      color: flowInsightsSeriesPalette(tokens),
      textStyle: { color: tokens.textSecondary },
      grid: { top: 12, right: scrollable ? 38 : 12, bottom: 68, left: '24%' },
      legend: { type: 'scroll', bottom: 0, textStyle: { color: tokens.textSecondary } },
      tooltip: {
        trigger: 'axis',
        renderMode: 'richText',
        transitionDuration: 0,
        backgroundColor: tokens.bg,
        borderColor: tokens.border,
        textStyle: { color: tokens.textPrimary },
      },
      xAxis: {
        type: 'value',
        name: 'ns',
        nameLocation: 'middle',
        nameGap: 24,
        axisLabel: { color: tokens.textSecondary },
        splitLine: { lineStyle: { color: tokens.border } },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: clockNames,
        axisLabel: {
          color: tokens.textSecondary,
          width: Math.max(56, Math.min(element.clientWidth * 0.22, 200)),
          overflow: 'truncate',
        },
        axisTick: { show: false },
        axisLine: { lineStyle: { color: tokens.border } },
      },
      dataZoom: scrollable
        ? [
            {
              type: 'slider',
              yAxisIndex: 0,
              startValue: 0,
              endValue: visibleRows - 1,
              zoomLock: true,
              showDetail: false,
            },
          ]
        : [],
      series: metrics.map(({ key, name }) => ({
        type: 'bar',
        name,
        data: clocks.map((clock) => clock[key]),
        barMaxWidth: 12,
        emphasis: { disabled: true },
      })),
    }
    const chart = init(element, undefined, { renderer: 'svg' })
    chart.setOption(option)
    const observer = new ResizeObserver(() => chart.resize())
    observer.observe(element)
    onCleanup(() => {
      observer.disconnect()
      chart.dispose()
    })
  },
  { flush: 'post' },
)
</script>

<template>
  <section v-if="model.available" class="wb-card wb-stack cts-panel">
    <h3>{{ label('CTS Clock Tree', 'CTS 时钟树') }}</h3>
    <dl class="cts-kpis">
      <div v-for="chip in chips" :key="chip.label" :title="chip.detail">
        <dt>{{ chip.label }}</dt>
        <dd class="font-mono-tech">{{ chip.value }}</dd>
      </div>
    </dl>
    <div v-if="model.clocks.length" class="cts-table-wrap">
      <table class="cts-table">
        <thead>
          <tr>
            <th scope="col">{{ label('Clock', '时钟') }}</th>
            <th scope="col">{{ label('Sinks', '负载端') }}</th>
            <th scope="col">{{ label('Target skew (ns)', '目标偏斜 (ns)') }}</th>
            <th scope="col">
              {{ label('Initial → optimized skew (ns)', '初始 → 优化后偏斜 (ns)') }}
            </th>
            <th scope="col">
              {{ label('Min / mean / max latency (ns)', '最小 / 平均 / 最大延迟 (ns)') }}
            </th>
            <th scope="col">{{ label('Status', '状态') }}</th>
            <th scope="col">{{ label('Chip Viewer', '版图查看器') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(clock, index) in model.clocks" :key="index">
            <th scope="row" class="font-mono-tech">{{ clock.name }}</th>
            <td>{{ format(clock.sinkCount) }}</td>
            <td>{{ formatNs(clock.targetSkewNs) }}</td>
            <td>
              {{ formatNs(clock.initialSkewNs) }} → {{ formatNs(clock.optimizedSkewNs) }}
            </td>
            <td>
              {{ formatNs(clock.minLatencyNs) }} / {{ formatNs(clock.meanLatencyNs) }} /
              {{ formatNs(clock.maxLatencyNs) }}
            </td>
            <td :data-target-met="clock.targetMet ?? undefined">
              {{
                clock.targetMet === null
                  ? '—'
                  : clock.targetMet
                    ? label('Met', '达标')
                    : label('Unmet', '未达标')
              }}
            </td>
            <td>
              <button
                type="button"
                class="wb-button"
                :disabled="busy || !workspacePath"
                @click="emit('locate-clock', clock.name)"
              >
                {{ label('Locate in Chip Viewer', '在版图查看器中定位') }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div
      v-if="chartClocks.length"
      ref="chartRoot"
      class="cts-chart"
      role="img"
      :aria-label="chartLabel"
      :style="{ height: `${104 + Math.min(visibleRows, chartClocks.length) * 44}px` }"
    />
  </section>
  <p v-else class="wb-muted cts-empty">
    {{
      label(
        'CTS clock tree data will appear after the CTS step completes.',
        'CTS 步骤完成后将显示时钟树数据。',
      )
    }}
  </p>
</template>

<style scoped>
.cts-panel {
  min-width: 0;
}
.cts-kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 120px), 1fr));
  gap: 6px;
  margin: 0;
}
.cts-kpis > div {
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--border-color);
  border-radius: 5px;
}
.cts-kpis dt,
.cts-table thead,
.cts-empty {
  color: var(--text-secondary);
  font-size: 12px;
}
.cts-kpis dd {
  margin: 3px 0 0;
  font-size: 14px;
}
.cts-table-wrap {
  max-height: 250px;
  overflow: auto;
}
.cts-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  text-align: left;
}
.cts-table :is(th, td) {
  padding: 7px 8px;
  border-bottom: 1px solid var(--border-color);
}
.cts-table td {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.cts-table [data-target-met='true'] {
  color: var(--success-color);
}
.cts-table [data-target-met='false'] {
  color: var(--warn-color);
}
.cts-chart {
  min-width: 0;
  min-height: 190px;
}
.cts-empty {
  margin: 0;
}
</style>
