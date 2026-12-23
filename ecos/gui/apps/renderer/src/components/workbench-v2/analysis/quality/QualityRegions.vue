<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { QualityAnalysisReport } from '@ecos-studio/shared'
import type { QualityLocale } from './qualityLabels'

type Region = QualityAnalysisReport['evidence']['physical']['drc']['regions'][number]
const props = defineProps<{
  regions: Region[]
  scale: number | null
  locale: QualityLocale
}>()
const label = (en: string, zh: string) => (props.locale === 'zh' ? zh : en)
const selected = ref(0)
watch(
  () => props.regions,
  () => {
    selected.value = 0
  },
)
const chart = computed(() => {
  const boxes = props.regions.map((row) => row.bbox)
  const left = Math.min(...boxes.map((row) => row[0]))
  const right = Math.max(...boxes.map((row) => row[2]))
  const bottom = Math.min(...boxes.map((row) => row[1]))
  const top = Math.max(...boxes.map((row) => row[3]))
  const width = right - left
  const height = top - bottom
  const zoom = Math.min(width ? 300 / width : Infinity, height ? 180 / height : Infinity)
  if (!Number.isFinite(zoom)) return []
  // Place symbols at box centers, preserving aspect ratio. Area encodes count.
  const maxCount = Math.max(...props.regions.map((row) => row.count), 1)
  return props.regions.map(({ bbox: [x, y, x2, y2], count }) => ({
    cx: ((x + x2) / 2 - left) * zoom + (320 - width * zoom) / 2,
    cy: (top - (y + y2) / 2) * zoom + (200 - height * zoom) / 2,
    r: Math.max(2, 8 * Math.sqrt(count / maxCount)),
  }))
})
</script>

<template>
  <div class="ea-stack qa-divider">
    <h4>{{ label('Reported regions', '报告中的区域') }} · {{ regions.length }}</h4>
    <p class="ea-muted" v-if="chart.length > 1">
      {{
        label(
          'Each dot marks a reported region center. Larger dots indicate more markers. Select a row to highlight it.',
          '圆点表示报告区域中心，较大圆点对应更多标记。选择一行可高亮该区域。',
        )
      }}
    </p>
    <div class="qa-map" :class="{ single: chart.length < 2 }">
      <svg
        v-if="chart.length > 1"
        viewBox="0 0 320 200"
        role="img"
        :aria-label="label('Relative positions of reported regions', '报告区域相对位置')"
      >
        <circle v-for="(marker, i) in chart" :key="i" v-bind="marker">
          <title>
            {{ regions[i]?.rule }} · {{ regions[i]?.layer }} · {{ regions[i]?.count }}
          </title>
        </circle>
        <circle v-if="chart[selected]" class="selected" v-bind="chart[selected]" />
      </svg>
      <div class="ea-scroll">
        <table>
          <thead>
            <tr>
              <th>{{ label('Region', '区域') }}</th>
              <th>{{ label('Count', '数量') }}</th>
              <th>{{ label('Bounds', '边界框') }} ({{ scale ? 'µm' : 'DBU' }})</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, i) of regions" :key="i" :aria-selected="selected === i">
              <th class="qa-text">
                <button
                  type="button"
                  class="ea-link"
                  :aria-pressed="selected === i"
                  @click="selected = i"
                >
                  {{ row.rule }} {{ row.layer }}
                </button>
              </th>
              <td>{{ row.count }}</td>
              <td :title="row.bbox.join(', ')">
                {{ row.bbox.map((n) => n / (scale ?? 1)).join(', ') }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<style scoped>
.qa-map {
  display: grid;
  grid-template-columns: minmax(180px, 29%) minmax(0, 1fr);
  gap: 10px;
}
.qa-map svg {
  width: 100%;
  max-height: 200px;
  background: var(--bg-tertiary);
  border-radius: 6px;
}
.qa-map .ea-scroll {
  max-height: 200px;
}
.qa-map.single {
  grid-template-columns: minmax(0, 1fr);
}
.qa-map circle {
  fill: var(--text-secondary);
  fill-opacity: 0.32;
  stroke: var(--text-secondary);
  stroke-width: 1;
}
.qa-map .selected {
  stroke: var(--accent-color);
  fill: var(--accent-color);
  fill-opacity: 0.35;
  stroke-width: 3;
}
@container analysis (max-width: 680px) {
  .qa-map {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
