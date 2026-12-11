<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { init, use } from 'echarts/core'
import { RadarChart } from 'echarts/charts'
import { LegendComponent, TooltipComponent } from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
import type { ProjectQorTrendWorkspaceSummary } from '@ecos-studio/shared'
import { useThemeStore } from '@/stores/themeStore'
import { readFlowInsightsChartTokens } from '@/components/flow-insights/flowInsightsChartTheme'
import { extractSpecMetricsFromComparison, finiteMetric } from './specContract'
import { useProjectHubI18n } from './projectHubI18n'

use([SVGRenderer, RadarChart, LegendComponent, TooltipComponent])

type RadarSource = Pick<
  ProjectQorTrendWorkspaceSummary,
  'workspaceId' | 'records' | 'comparisonRecords'
> & {
  qorSnapshotExtension?: { qphys: Record<string, { value: number | null }> }
}

const RADAR_AXES = [
  'timing',
  'interconnect',
  'area',
  'power',
  'drc',
  'robustness',
] as const

function buildRadarData(workspaces: readonly RadarSource[]) {
  const series = workspaces.map((workspace) => {
    const drc = extractSpecMetricsFromComparison(workspace).drcCount
    const qphys = workspace.qorSnapshotExtension?.qphys
    return {
      name: workspace.workspaceId,
      value: RADAR_AXES.map((axis) => {
        const score =
          axis === 'drc'
            ? finiteMetric(drc) && drc >= 0
              ? drc === 0
                ? 100
                : 100 / (1 + drc)
              : null
            : qphys?.[axis]?.value
        return finiteMetric(score) ? Math.max(0, Math.min(100, score)) : null
      }),
    }
  })
  const available = RADAR_AXES.map((axis, index) => ({ axis, index })).filter(
    ({ index }) => series.every(({ value }) => value[index] != null),
  )
  return {
    indicators: available.map(({ axis }) => ({ name: axis, max: 100 })),
    series: series.map(({ name, value }) => ({
      name,
      value: available.map(({ index }) => value[index]!),
    })),
  }
}

const props = defineProps<{
  selectedWorkspace?: RadarSource | null
  baselineWorkspace?: RadarSource | null
  fallbackWorkspace?: RadarSource | null
  selectedWorkspaceId?: string
  baselineWorkspaceId?: string | null
}>()

const t = useProjectHubI18n()
const theme = useThemeStore()
const chartEl = ref<HTMLElement>()

const radarState = computed(() => {
  const selected = props.selectedWorkspace
  const baseline = props.baselineWorkspace
  const isDistinctPair =
    Boolean(selected) &&
    Boolean(baseline) &&
    selected!.workspaceId !== baseline!.workspaceId

  if (isDistinctPair) {
    const pairRadar = buildRadarData([baseline!, selected!])
    if (pairRadar.indicators.length >= 3) {
      return {
        mode: 'pair' as const,
        radar: pairRadar,
        selectedId: selected!.workspaceId,
        baselineId: baseline!.workspaceId,
      }
    }
  }

  for (const candidate of [selected, props.fallbackWorkspace, baseline]) {
    if (!candidate) continue
    const singleRadar = buildRadarData([candidate])
    if (singleRadar.indicators.length >= 3) {
      return {
        mode: 'single' as const,
        radar: singleRadar,
        selectedId: candidate.workspaceId,
        baselineId: null,
      }
    }
  }

  return {
    mode: 'empty' as const,
    radar: null,
    selectedId: props.selectedWorkspaceId || '',
    baselineId: props.baselineWorkspaceId || null,
  }
})

const caption = computed(() => {
  const state = radarState.value
  if (state.mode === 'pair' && state.baselineId) {
    return t('qorRadarCaptionPair', {
      selected: state.selectedId,
      baseline: state.baselineId,
    })
  }
  if (state.mode === 'single' && state.selectedId) {
    return t('qorRadarCaptionSingle', { id: state.selectedId })
  }
  return state.selectedId || ''
})

watch(chartEl, (target, _previous, onCleanup) => {
  if (!target) return
  const instance = init(target, undefined, { renderer: 'svg' })
  const observer = new ResizeObserver(() => instance.resize())
  observer.observe(target)
  const stop = watch(
    [radarState, () => theme.themeName, () => theme.themePreset],
    ([state]) => {
      if (!state.radar || state.radar.indicators.length < 3) {
        instance.clear()
        return
      }
      const tokens = readFlowInsightsChartTokens(target, theme.themeName)
      const colors =
        state.mode === 'pair' ? [tokens.warn, tokens.accent] : [tokens.accent]
      instance.setOption(
        {
          animation: false,
          color: colors,
          tooltip: {
            trigger: 'item',
            confine: true,
            backgroundColor: tokens.bg,
            borderColor: tokens.border,
            textStyle: { color: tokens.textPrimary, fontSize: 12 },
          },
          legend: {
            bottom: 0,
            icon: 'circle',
            itemWidth: 8,
            itemHeight: 8,
            textStyle: { color: tokens.textSecondary, fontSize: 11 },
          },
          radar: {
            center: ['50%', '46%'],
            radius: '64%',
            splitNumber: 4,
            indicator: state.radar.indicators.map(({ name, max }) => ({
              name: t(name),
              max,
            })),
            axisName: {
              color: tokens.textSecondary,
              fontSize: 11,
            },
            splitLine: { lineStyle: { color: tokens.border } },
            axisLine: { lineStyle: { color: tokens.border } },
            splitArea: { areaStyle: { color: ['transparent'] } },
          },
          series: [
            {
              type: 'radar',
              symbolSize: 5,
              data: state.radar.series.map((entry, index) => ({
                ...entry,
                lineStyle: {
                  width: state.mode === 'pair' && index === 0 ? 1.5 : 2,
                  type: state.mode === 'pair' && index === 0 ? 'dashed' : 'solid',
                },
                areaStyle: {
                  opacity: state.mode === 'pair' && index === 0 ? 0.08 : 0.16,
                },
              })),
            },
          ],
        },
        true,
      )
    },
    { immediate: true, flush: 'post' },
  )
  onCleanup(() => {
    observer.disconnect()
    stop()
    instance.dispose()
  })
})
</script>

<template>
  <section class="qor-radar-panel" :aria-label="t('radar')">
    <header class="qor-radar-header">
      <div class="qor-radar-heading">
        <span>{{ t('radar') }}</span>
      </div>
      <small v-if="caption" :title="caption">{{ caption }}</small>
    </header>
    <div
      v-if="radarState.radar && radarState.radar.indicators.length >= 3"
      ref="chartEl"
      class="qor-radar-viewport"
      role="img"
      :aria-label="t('radar')"
    />
    <p v-else class="qor-radar-empty">{{ t('radarSingleUnavailable') }}</p>
  </section>
</template>

<style scoped>
.qor-radar-panel {
  display: flex;
  min-width: 0;
  width: 100%;
  flex-direction: column;
  gap: 8px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 14px 18px 15px;
  background: var(--bg-primary);
}

.qor-radar-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}

.qor-radar-heading {
  display: flex;
  align-items: baseline;
  gap: 8px;
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 750;
  white-space: nowrap;
}

.qor-radar-header small {
  min-width: 0;
  overflow: hidden;
  color: var(--text-secondary);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.qor-radar-viewport {
  width: 100%;
  min-height: 220px;
  height: 220px;
  flex: 1 1 auto;
}

.qor-radar-empty {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  justify-content: center;
  min-height: 220px;
  margin: 0;
  padding: 12px;
  border: 1px dashed var(--border-color);
  border-radius: 6px;
  color: var(--text-secondary);
  font-size: 12px;
  text-align: center;
}
</style>
