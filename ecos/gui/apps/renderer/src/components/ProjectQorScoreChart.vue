<template>
  <section class="qor-score-panel" :aria-label="ui('QoR score by workspace')">
    <header class="qor-score-header">
      <div class="qor-score-heading">
        <span>{{ ui('QoR score by workspace') }}</span>
        <strong v-if="highestScore !== null" class="qor-best-chip">
          {{ formatScore(highestScore) }}
          <em>{{ ui('best') }}</em>
        </strong>
        <strong v-else class="qor-best-chip muted">{{ ui('NR') }}</strong>
      </div>
      <small>{{ chartCaption }}</small>
    </header>

    <div
      v-if="trendPoints.length > 0"
      ref="chartViewport"
      class="qor-chart-viewport"
      :aria-label="ui('QoR score by workspace')"
    >
      <svg
        class="qor-score-chart"
        :viewBox="chartViewBox"
        role="img"
        :aria-label="ui('Overall QoR score by workspace from 0 to 100')"
        aria-describedby="qor-chart-description"
      >
        <rect
          class="qor-chart-plot-bg"
          :x="CHART_LEFT"
          :y="CHART_TOP"
          :width="Math.max(0, chartPlotRight - CHART_LEFT)"
          :height="Math.max(0, CHART_BOTTOM - CHART_TOP)"
          rx="1.2"
        />
        <g v-for="score in SCORE_TICKS" :key="score">
          <line
            class="qor-chart-gridline"
            :x1="CHART_LEFT"
            :x2="chartPlotRight"
            :y1="scoreToChartY(score)"
            :y2="scoreToChartY(score)"
          />
          <text
            class="qor-chart-score-label"
            :x="CHART_LEFT - 2.4"
            :y="scoreToChartY(score)"
            text-anchor="end"
            dominant-baseline="middle"
          >
            {{ score }}
          </text>
        </g>
        <g v-for="band in BAND_LINES" :key="band">
          <line
            class="qor-chart-bandline"
            :x1="CHART_LEFT"
            :x2="chartPlotRight"
            :y1="scoreToChartY(band)"
            :y2="scoreToChartY(band)"
          />
        </g>
        <line
          class="qor-chart-axis"
          :x1="CHART_LEFT"
          :x2="CHART_LEFT"
          :y1="CHART_TOP"
          :y2="CHART_BOTTOM"
        />
        <line
          class="qor-chart-axis"
          :x1="CHART_LEFT"
          :x2="chartPlotRight"
          :y1="CHART_BOTTOM"
          :y2="CHART_BOTTOM"
        />
        <g
          v-for="point in chartPoints"
          :key="point.workspaceId"
          class="qor-lollipop"
          :class="pointClasses(point)"
          role="button"
          tabindex="0"
          :aria-label="pointDescription(point)"
          @click="emit('select-workspace', point.workspaceId)"
          @keydown.enter.prevent="emit('select-workspace', point.workspaceId)"
          @keydown.space.prevent="emit('select-workspace', point.workspaceId)"
        >
          <title>{{ pointDescription(point) }}</title>
          <rect
            class="qor-chart-hit"
            :x="point.x - hitHalfWidth"
            :y="CHART_TOP"
            :width="hitHalfWidth * 2"
            :height="CHART_BOTTOM - CHART_TOP"
          />
          <line
            class="qor-chart-stem"
            :class="pointClasses(point)"
            :x1="point.x"
            :x2="point.x"
            :y1="CHART_BOTTOM"
            :y2="point.y"
          />
          <circle
            v-if="!point.isNotRated"
            class="qor-chart-point"
            :class="pointClasses(point)"
            :cx="point.x"
            :cy="point.y"
            :r="point.isSelected ? selectedPointRadius : pointRadius"
          />
          <text
            v-if="!point.isNotRated && point.showValueLabel"
            class="qor-chart-value-label"
            :class="pointClasses(point)"
            :x="point.x"
            :y="point.y - 5.2"
            text-anchor="middle"
          >
            {{ formatScore(point.score) }}
          </text>
          <g v-if="point.isNotRated" class="qor-chart-nr-marker">
            <template v-if="notRatedPillFits || point.isEmphasized">
              <rect
                class="qor-chart-nr-pill"
                :x="point.x - NOT_RATED_PILL_WIDTH / 2"
                :y="point.y - 2.6"
                :width="NOT_RATED_PILL_WIDTH"
                height="5.2"
                rx="1.4"
              />
              <text
                class="qor-chart-not-rated"
                :x="point.x"
                :y="point.y"
                text-anchor="middle"
                dominant-baseline="middle"
              >
                {{ ui('NR') }}
              </text>
            </template>
            <circle
              v-else
              class="qor-chart-nr-dot"
              :cx="point.x"
              :cy="point.y"
              :r="pointRadius"
            />
          </g>
          <g class="qor-chart-tick" :transform="`translate(${point.x}, ${CHART_BOTTOM})`">
            <line class="qor-chart-x-tick" x1="0" y1="0" x2="0" y2="2.4" />
            <text
              v-if="point.showAxisLabel"
              class="qor-chart-workspace-label"
              :class="pointClasses(point)"
              x="0"
              y="9.2"
              text-anchor="end"
              :transform="`rotate(-${AXIS_LABEL_ROTATION_DEGREES})`"
            >
              {{ shortenLabel(point.workspaceId) }}
            </text>
          </g>
        </g>
      </svg>
    </div>
    <p v-else class="qor-score-empty">{{ ui('No workspace has a QoR score yet.') }}</p>

    <p id="qor-chart-description" class="sr-only">{{ accessibleSummary }}</p>

    <div class="qor-chart-legend" role="list" :aria-label="ui('QoR chart legend')">
      <span role="listitem"
        ><i class="legend-selected" aria-hidden="true"></i>{{ ui('Selected') }}</span
      >
      <span role="listitem"
        ><i class="legend-baseline" aria-hidden="true"></i>{{ ui('Baseline') }}</span
      >
      <span role="listitem"
        ><i class="legend-pass" aria-hidden="true"></i
        >{{ ui('QoR bands 60 · 75 · 90') }}</span
      >
      <span role="listitem"
        ><i class="legend-nr" aria-hidden="true"></i>{{ ui('Not rated') }}</span
      >
    </div>
  </section>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed, ref, watch } from 'vue'
import type { ProjectQorTrendPoint } from '@ecos-studio/shared'

const SCORE_TICKS = [0, 20, 40, 60, 80, 100] as const
/** qor-v3/qor-v4 scalar band boundaries: ORANGE 60, YELLOW 75, GREEN 90. */
const BAND_LINES = [60, 75, 90] as const
const CHART_LEFT = 20
const CHART_RIGHT = 8
const CHART_TOP = 10
const CHART_BOTTOM = 68
const CHART_NOT_RATED_Y = 56
const VALUE_LABEL_FONT_SIZE = 3.6
const AXIS_LABEL_FONT_SIZE = 3.1
const AXIS_LABEL_ROTATION_DEGREES = 40
const AXIS_LABEL_MAX_CHARS = 8
/** Line box as a multiple of font size, the clearance one rotated label needs. */
const AXIS_LABEL_LINE_SPACING = 1.3
/** Advance width of one character as a fraction of font size, for the fonts in use here. */
const CHARACTER_ADVANCE_RATIO = 0.62
/** Clear space a label needs beside the next one before the two read as one word. */
const LABEL_GAP = 1.1
const POINT_RADIUS = 1.85
const SELECTED_POINT_RADIUS = 2.4
const NOT_RATED_PILL_WIDTH = 8.4

interface ChartPoint extends ProjectQorTrendPoint {
  isBest: boolean
  isNotRated: boolean
  isSelected: boolean
  isBaseline: boolean
  /** Selected, baseline, or best: the points a reader is tracking by name. */
  isEmphasized: boolean
  x: number
  y: number
  showValueLabel: boolean
  showAxisLabel: boolean
}

const props = defineProps<{
  trendPoints: ProjectQorTrendPoint[]
  baselineWorkspaceId: string | null
  baselineLabel: string
  selectedWorkspaceId: string
}>()

const emit = defineEmits<{
  'select-workspace': [workspaceId: string]
}>()

const chartViewport = ref<HTMLElement | null>(null)
const chartViewportSize = ref({ width: 0, height: 0 })

function measureChartViewport() {
  const element = chartViewport.value
  if (!element) return

  const rect = element.getBoundingClientRect()
  const width = element.clientWidth || rect.width
  const height = element.clientHeight || rect.height
  if (width <= 0 || height <= 0) return

  chartViewportSize.value = { width, height }
}

watch(
  chartViewport,
  (element, _, onCleanup) => {
    if (!element) return
    let chartResizeObserver: ResizeObserver | undefined
    let chartMeasureFrame: number | null = null
    onCleanup(() => {
      chartResizeObserver?.disconnect()
      if (chartMeasureFrame !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(chartMeasureFrame)
      }
    })

    // Read the settled layout before the first paint; ResizeObserver can arrive a frame late.
    measureChartViewport()
    if (typeof requestAnimationFrame === 'function') {
      chartMeasureFrame = requestAnimationFrame(() => {
        chartMeasureFrame = null
        measureChartViewport()
      })
    }

    if (typeof ResizeObserver === 'undefined') return

    chartResizeObserver = new ResizeObserver(([entry]) => {
      if (!entry || element !== chartViewport.value) return
      chartViewportSize.value = {
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      }
    })
    chartResizeObserver.observe(element)
  },
  { immediate: true, flush: 'post' },
)

const highestScore = computed(() =>
  props.trendPoints.reduce<number | null>(
    (best, point) =>
      point.score === null
        ? best
        : best === null
          ? point.score
          : Math.max(best, point.score),
    null,
  ),
)

const chartCoordinateWidth = computed(() => {
  const { width, height } = chartViewportSize.value
  if (width <= 0 || height <= 0) return 180
  return Math.max(120, (width / height) * 100)
})
const chartPlotRight = computed(() => chartCoordinateWidth.value - CHART_RIGHT)
const chartViewBox = computed(() => `0 0 ${chartCoordinateWidth.value.toFixed(2)} 100`)

/**
 * Horizontal room one workspace owns. Every density decision below is made against this
 * rather than against the workspace count, because the count alone cannot say whether a
 * label fits: the same fifty workspaces are legible in a wide panel and illegible in a
 * narrow one.
 */
const pointSlot = computed(() => {
  const plotWidth = Math.max(0, chartPlotRight.value - CHART_LEFT)
  return props.trendPoints.length === 0 ? plotWidth : plotWidth / props.trendPoints.length
})

/** Width one printed score needs, taken from the longest score actually on the chart. */
const valueLabelWidth = computed(() => {
  const widest = props.trendPoints.reduce(
    (chars, point) =>
      point.score === null ? chars : Math.max(chars, formatScore(point.score).length),
    0,
  )
  return widest * VALUE_LABEL_FONT_SIZE * CHARACTER_ADVANCE_RATIO
})

/**
 * Horizontal distance two axis labels need between them. Rotating the labels is what buys
 * the axis its density: neighbours are parallel lines of text, so what has to clear is the
 * height of a line across their perpendicular separation, not the length of the name.
 */
const axisLabelMinimumGap = computed(
  () =>
    (AXIS_LABEL_FONT_SIZE * AXIS_LABEL_LINE_SPACING) /
    Math.sin((AXIS_LABEL_ROTATION_DEGREES * Math.PI) / 180),
)

/**
 * Whether every score can be printed above its own point. When it cannot, only the points
 * a reader is tracking keep a printed value; the rest are read off the axis and the
 * threshold line, with the exact number on hover.
 */
const valueLabelsFit = computed(
  () =>
    valueLabelWidth.value === 0 || pointSlot.value >= valueLabelWidth.value + LABEL_GAP,
)

interface PlacedPoint extends ProjectQorTrendPoint {
  index: number
  isBest: boolean
  isNotRated: boolean
  isSelected: boolean
  isBaseline: boolean
  isEmphasized: boolean
  x: number
  y: number
}

const placedPoints = computed<PlacedPoint[]>(() => {
  const slot = pointSlot.value
  return props.trendPoints.map((point, index) => {
    const isSelected = point.workspaceId === props.selectedWorkspaceId
    const isBaseline = point.workspaceId === props.baselineWorkspaceId
    const isBest = point.score !== null && point.score === highestScore.value
    return {
      ...point,
      index,
      isBest,
      isNotRated: point.score === null,
      isSelected,
      isBaseline,
      isEmphasized: isSelected || isBaseline || isBest,
      // Centred in its own slot, so the first lollipop does not sit on the value axis.
      x: CHART_LEFT + slot * (index + 0.5),
      y: point.score === null ? CHART_NOT_RATED_Y : scoreToChartY(point.score),
    }
  })
})

/**
 * Thinning by a stride alone still collides, because the points a reader is tracking are
 * kept regardless of where they land and are often neighbours: a baseline beside the
 * selected workspace beside the first column. Labels are therefore placed one at a time,
 * most important first, and a label is only drawn where nothing already occupies the
 * room it needs.
 */
function placeLabels(
  candidates: PlacedPoint[],
  minimumGapX: number,
  minimumGapY: number,
): Set<number> {
  const byImportance = [...candidates].sort(
    (left, right) => importance(left) - importance(right) || left.index - right.index,
  )
  const placed: PlacedPoint[] = []
  for (const point of byImportance) {
    const collides = placed.some(
      (other) =>
        Math.abs(other.x - point.x) < minimumGapX &&
        Math.abs(other.y - point.y) < minimumGapY,
    )
    if (!collides) placed.push(point)
  }
  return new Set(placed.map((point) => point.index))
}

/** Selected first, then baseline, then best, then left to right. */
function importance(point: PlacedPoint): number {
  if (point.isSelected) return 0
  if (point.isBaseline) return 1
  if (point.isBest) return 2
  return 3
}

const shownValueLabels = computed(() => {
  const rated = placedPoints.value.filter((point) => !point.isNotRated)
  if (valueLabelsFit.value) return new Set(rated.map((point) => point.index))
  // Two scores at different heights do not collide even when their points are neighbours.
  return placeLabels(
    rated.filter((point) => point.isEmphasized),
    valueLabelWidth.value + LABEL_GAP,
    VALUE_LABEL_FONT_SIZE + LABEL_GAP,
  )
})

// Axis labels all sit on one row, so only their horizontal room can separate them.
const shownAxisLabels = computed(() =>
  placeLabels(placedPoints.value, axisLabelMinimumGap.value, Number.POSITIVE_INFINITY),
)

const chartPoints = computed<ChartPoint[]>(() =>
  placedPoints.value.map((point) => ({
    ...point,
    showValueLabel: shownValueLabels.value.has(point.index),
    showAxisLabel: shownAxisLabels.value.has(point.index),
  })),
)

/** Shrinks the marker rather than letting neighbours collide once slots get tight. */
const pointRadius = computed(() => Math.min(POINT_RADIUS, pointSlot.value * 0.36))
const selectedPointRadius = computed(() =>
  Math.min(
    SELECTED_POINT_RADIUS,
    Math.max(pointRadius.value * 1.3, pointSlot.value * 0.46),
  ),
)
/** The NR pill needs its own width; below that the unrated point keeps only a marker. */
const notRatedPillFits = computed(
  () => pointSlot.value >= NOT_RATED_PILL_WIDTH + LABEL_GAP,
)

// Widens the pointer target so thin lollipops stay clickable at any workspace count.
const hitHalfWidth = computed(() => Math.min(12, pointSlot.value / 2))

const workspaceCount = computed(() => {
  const count = props.trendPoints.length
  return `${count} ${count === 1 ? 'workspace' : 'workspaces'}`
})

/**
 * Says where the scores went when the plot is too dense to print them, so a reader does
 * not read the missing labels as missing data.
 */
const chartCaption = computed(() => {
  const scope = `${workspaceCount.value} · baseline ${props.baselineLabel}`
  return valueLabelsFit.value ? scope : `${scope} · hover a point for its score`
})

const accessibleSummary = computed(() => {
  const rated = props.trendPoints.filter((point) => point.score !== null).length
  return `QoR score by workspace from 0 to 100. ${rated} of ${workspaceCount.value} ${rated === 1 ? 'is' : 'are'} rated. Dashed lines mark the QoR band boundaries at 60, 75, and 90; they are informational and do not determine signoff. Baseline: ${props.baselineLabel}.`
})

function scoreToChartY(score: number): number {
  const normalized = Math.max(0, Math.min(100, score))
  return Number(
    (CHART_BOTTOM - (normalized / 100) * (CHART_BOTTOM - CHART_TOP)).toFixed(2),
  )
}

function pointClasses(point: ChartPoint): Record<string, boolean> {
  return {
    rated: !point.isNotRated,
    best: point.isBest && !point.isNotRated,
    selected: point.isSelected,
    baseline: point.isBaseline,
  }
}

function pointDescription(point: ChartPoint): string {
  const tags: string[] = []
  if (point.isSelected) tags.push('selected')
  if (point.isBaseline) tags.push('baseline')
  if (point.score === null) {
    tags.push('not rated')
  } else if (point.scalarStatus) {
    tags.push(`QoR ${point.scalarStatus} band`)
  }
  const description = `${point.label}: ${formatScore(point.score)}`
  return tags.length ? `${description} (${tags.join(', ')})` : description
}

function shortenLabel(label: string): string {
  return label.length > AXIS_LABEL_MAX_CHARS
    ? `...${label.slice(-AXIS_LABEL_MAX_CHARS)}`
    : label
}

function formatScore(score: number | null): string {
  return score === null ? ui('Not rated') : score.toFixed(1)
}
</script>

<style scoped src="./ProjectQorScoreChart.css"></style>
