<script setup lang="ts">
import { ref, watchEffect } from 'vue'
import { init, use } from 'echarts/core'
import { RadarChart } from 'echarts/charts'
import { LegendComponent, TooltipComponent } from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
import { useThemeStore } from '@/stores/themeStore'
import { buildQorRadarOption, type QorRadarData } from './engineeringAnalysisModels'
import { useWorkbenchI18n } from './workbenchV2I18n'

use([RadarChart, SVGRenderer, LegendComponent, TooltipComponent])
const props = defineProps<{ current: QorRadarData; baseline: QorRadarData | null }>()
const root = ref<HTMLDivElement>()
const theme = useThemeStore()
const { w } = useWorkbenchI18n()
watchEffect(
  (cleanup) => {
    const element = root.value
    void theme.themePreset
    if (!element) return
    const { isDark } = theme
    const style = getComputedStyle(element)
    const option = buildQorRadarOption(props.current, props.baseline, isDark(), {
      accent: style.getPropertyValue('--accent-color').trim(),
      secondary: style.getPropertyValue('--text-secondary').trim(),
      border: style.getPropertyValue('--border-color').trim(),
      current: w('current'),
      baseline: w('baseline'),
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
  { flush: 'post' },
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
