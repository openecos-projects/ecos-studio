<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { init, use } from 'echarts/core'
import { LineChart, ScatterChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
import { useThemeStore } from '@/stores/themeStore'
import { readFlowInsightsChartTokens } from '@/components/flow-insights/flowInsightsChartTheme'
import {
  buildParetoScatterPoints,
  paretoAxes,
  type ParetoAxes,
  type ParetoPoint,
  type ParetoWorkspace,
} from './ppaPareto'
import { finiteMetric } from './specContract'
import { useProjectHubI18n } from './projectHubI18n'

use([SVGRenderer, GridComponent, TooltipComponent, LineChart, ScatterChart])

const props = defineProps<{ workspaces: readonly ParetoWorkspace[] }>()
const axes = defineModel<ParetoAxes>('axes', { required: true })
const emit = defineEmits<{ select: [id: string] }>()
const t = useProjectHubI18n()
const theme = useThemeStore()
const chart = ref<HTMLElement>()
const data = computed(() => buildParetoScatterPoints(props.workspaces, axes.value))

function tooltip(point: ParetoPoint) {
  const workspace = point.workspace
  const details = [
    [t('fmax'), workspace.fmaxMhz, 'MHz'],
    [t('area'), workspace.dieAreaUm2, 'µm²'],
    [t('power'), workspace.totalPowerMw, 'mW'],
    [t('drc'), workspace.drcCount, ''],
    [t('qorScore'), workspace.qorScore, ''],
  ] as const
  const content = document.createElement('div')
  content.style.whiteSpace = 'pre-line'
  content.textContent = [
    workspace.id,
    point.optimal ? t('pareto') : t('dominated'),
    ...(workspace.isBaseline ? [t('baseline')] : []),
    ...details.map(
      ([label, value, unit]) =>
        `${label}  ${finiteMetric(value) ? [value, unit].filter((item) => item !== '').join(' ') : '—'}`,
    ),
  ].join('\n')
  return content
}

watch(
  chart,
  (element, _previous, onCleanup) => {
    if (!element) return
    const instance = init(element, undefined, { renderer: 'svg' })
    const observer = new ResizeObserver(() => instance.resize())
    observer.observe(element)
    instance.on('click', 'series.scatter', ({ data: datum }) => {
      if (
        datum &&
        typeof datum === 'object' &&
        'workspaceId' in datum &&
        typeof datum.workspaceId === 'string'
      ) {
        emit('select', datum.workspaceId)
      }
    })
    const stop = watch(
      [data, axes, () => theme.themeName, () => theme.themePreset, () => t('pareto')],
      () => {
        const tokens = readFlowInsightsChartTokens(element, theme.themeName)
        const config = paretoAxes[axes.value]
        const axis = (label: string, unit: string) => ({
          type: 'value',
          scale: true,
          name: unit ? `${label} (${unit})` : label,
          nameLocation: 'middle',
          nameTextStyle: { color: tokens.textPrimary },
          axisLabel: { color: tokens.textSecondary },
          splitLine: { lineStyle: { color: tokens.border } },
        })
        instance.setOption(
          {
            animation: false,
            grid: { left: 84, right: 28, top: 20, bottom: 52 },
            xAxis: { ...axis(t(config.xLabel), config.xUnit), nameGap: 32 },
            yAxis: { ...axis(t(config.yLabel), config.yUnit), nameGap: 62 },
            tooltip: {
              trigger: 'item',
              confine: true,
              transitionDuration: 0,
              backgroundColor: tokens.bg,
              borderColor: tokens.border,
              textStyle: { color: tokens.textPrimary },
              formatter: ({ dataIndex }: { dataIndex: number }) => {
                const point = data.value.points[dataIndex]
                return point ? tooltip(point) : ''
              },
            },
            series: [
              {
                type: 'line',
                data: data.value.frontier,
                step: 'start',
                symbol: 'none',
                silent: true,
                tooltip: { show: false },
                lineStyle: { color: tokens.accent, width: 1.5 },
              },
              {
                type: 'scatter',
                data: data.value.points.map((point) => ({
                  value: [point.x, point.y],
                  workspaceId: point.workspace.id,
                  symbol: point.workspace.isBaseline ? 'diamond' : 'circle',
                  symbolSize: point.workspace.isBaseline ? 12 : 9,
                  itemStyle: {
                    color: point.optimal ? tokens.accent : tokens.textSecondary,
                    opacity: point.optimal ? 1 : 0.55,
                  },
                })),
              },
            ],
          },
          { notMerge: true },
        )
      },
      { immediate: true, flush: 'post' },
    )
    onCleanup(() => {
      observer.disconnect()
      stop()
      instance.dispose()
    })
  },
  { flush: 'post' },
)
</script>

<template>
  <section>
    <div class="hub-row hub-between">
      <h2>{{ t('paretoChart') }}</h2>
      <label class="hub-field">
        <span>{{ t('paretoAxes') }}</span>
        <select v-model="axes">
          <option v-for="(axis, key) in paretoAxes" :key="key" :value="key">
            {{ t(axis.xLabel) }} / {{ t(axis.yLabel) }}
          </option>
        </select>
      </label>
    </div>
    <p v-if="data.points.length < 2" class="hub-note">{{ t('paretoEmpty') }}</p>
    <template v-else>
      <div
        ref="chart"
        class="hub-pareto-chart"
        role="img"
        :aria-label="t('paretoChart')"
      />
      <div class="hub-row hub-note hub-pareto-legend">
        <span><i aria-hidden="true" />{{ t('pareto') }}</span>
        <span><i aria-hidden="true" />{{ t('dominated') }}</span>
        <span v-if="data.points.some(({ workspace }) => workspace.isBaseline)">
          <i aria-hidden="true" />{{ t('baseline') }}
        </span>
      </div>
    </template>
  </section>
</template>
