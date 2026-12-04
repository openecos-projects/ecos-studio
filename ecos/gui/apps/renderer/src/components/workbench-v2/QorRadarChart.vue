<script setup lang="ts">
import { ref, watch } from 'vue'
import { init, use } from 'echarts/core'
import { RadarChart } from 'echarts/charts'
import { LegendComponent, TooltipComponent } from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
import { useThemeStore } from '@/stores/themeStore'
import { readFlowInsightsChartTokens } from '@/components/flow-insights/flowInsightsChartTheme'
import { buildQorRadarOption, type QorRadarData } from './engineeringAnalysisModels'
import { useWorkbenchI18n } from './workbenchV2I18n'

use([RadarChart, SVGRenderer, LegendComponent, TooltipComponent])
const props = defineProps<{ current: QorRadarData; baseline: QorRadarData | null }>()
const root = ref<HTMLDivElement>()
const theme = useThemeStore()
const { w } = useWorkbenchI18n()
watch(
  [
    root,
    () => props.current,
    () => props.baseline,
    () => theme.themeName,
    () => theme.themePreset,
    () => w('current'),
    () => w('baseline'),
  ],
  ([element, current, baseline, mode, , currentLabel, baselineLabel], _, cleanup) => {
    if (!element) return
    const tokens = readFlowInsightsChartTokens(element, mode)
    const option = buildQorRadarOption(current, baseline, mode === 'dark', {
      accent: tokens.accent,
      secondary: tokens.textSecondary,
      border: tokens.border,
      current: currentLabel,
      baseline: baselineLabel,
    })
    const chart = init(element, undefined, { renderer: 'svg' })
    chart.setOption(option)
    const observer = new ResizeObserver(() => chart.resize())
    observer.observe(element)
    cleanup(() => {
      observer.disconnect()
      chart.dispose()
    })
  },
  { flush: 'post', immediate: true },
)
</script>
<template>
  <div ref="root" class="qor-radar" role="img" :aria-label="w('qor')" />
</template>
<style scoped>
.qor-radar {
  min-width: 0;
  height: 250px;
}
</style>
