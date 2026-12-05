<script setup lang="ts">
import { computed, ref, watch, watchEffect } from 'vue'
import { init, use, type ECharts } from 'echarts/core'
import { RadarChart } from 'echarts/charts'
import { LegendComponent, RadarComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import {
  flowStepRegistry,
  type BackendProjectComparison,
  type ChipViewerCompareLayoutRequest,
  type DesignSpecTargets,
} from '@ecos-studio/shared'
import {
  metricText,
  extractSpecMetricsFromComparison,
  signedMetricText,
} from './specContract'
import {
  buildParameterDiff,
  buildPpaDeltas,
  buildQorRadar,
  comparisonWorkspaces,
  selectedParameterSets,
} from './workspaceCompare'
import PpaParetoChart from './PpaParetoChart.vue'
import ParameterSensitivityCard from './ParameterSensitivityCard.vue'
import { buildProjectComparisonMarkdown } from './projectComparisonExport'
import type { ParetoAxes } from './ppaPareto'
import type { SensitivityWorkspace } from './parameterSensitivity'
import { useThemeStore } from '@/stores/themeStore'
import { useProjectHubI18n } from './projectHubI18n'

use([CanvasRenderer, LegendComponent, RadarComponent, RadarChart])

export interface HubComparisonWorkspace {
  id: string
  workspacePath: string
  parameters: Record<string, unknown>
  frequencyMhz?: number | null
  layoutSteps: string[]
}

const props = defineProps<{
  projectRoot: string
  projectName: string
  targets?: DesignSpecTargets | null
  analysisWorkspaces: SensitivityWorkspace[]
  workspaces: HubComparisonWorkspace[]
  comparison?: BackendProjectComparison | null
  a: string
  b: string
  disabled?: boolean
  layouts?: {
    available(request: ChipViewerCompareLayoutRequest): Promise<boolean>
    compare(request: ChipViewerCompareLayoutRequest): Promise<void>
  }
}>()
const emit = defineEmits<{
  'update:a': [id: string]
  'update:b': [id: string]
  fork: [id: string, sets: string[]]
  'layout-error': [error: unknown]
}>()
const t = useProjectHubI18n()
const theme = useThemeStore()
const workspaceA = computed(() => props.workspaces.find(({ id }) => id === props.a))
const workspaceB = computed(() => props.workspaces.find(({ id }) => id === props.b))
const pair = computed(() =>
  Boolean(workspaceA.value && workspaceB.value && props.a !== props.b),
)
const qor = computed(() => comparisonWorkspaces(props.comparison))
const qorA = computed(() => qor.value.find(({ workspaceId }) => workspaceId === props.a))
const qorB = computed(() => qor.value.find(({ workspaceId }) => workspaceId === props.b))
const metricsA = computed(() =>
  extractSpecMetricsFromComparison(qorA.value, workspaceA.value?.frequencyMhz),
)
const metricsB = computed(() =>
  extractSpecMetricsFromComparison(qorB.value, workspaceB.value?.frequencyMhz),
)
const ppa = computed(() => buildPpaDeltas(metricsA.value, metricsB.value))
const paretoAxes = ref<ParetoAxes>('fmax-area')
const analysisOpen = ref(false)
const exportStatus = ref<'markdownDownloaded' | 'markdownCopied' | 'markdownFailed'>()
let exportSequence = 0

function selectPoint(id: string) {
  if (id === props.a) {
    if (!pair.value) {
      const peer = props.workspaces.find((workspace) => workspace.id !== id)
      if (peer) emit('update:b', peer.id)
    }
    return
  }
  emit('update:b', id)
}

async function exportMarkdown() {
  if (!pair.value || !workspaceA.value || !workspaceB.value) return
  const sequence = ++exportSequence
  const report = buildProjectComparisonMarkdown({
    projectRoot: props.projectRoot,
    projectName: props.projectName,
    targets: props.targets,
    workspaces: props.analysisWorkspaces,
    axes: paretoAxes.value,
    a: { ...workspaceA.value, metrics: metricsA.value },
    b: { ...workspaceB.value, metrics: metricsB.value },
  })
  try {
    const url = URL.createObjectURL(
      new Blob([report], { type: 'text/markdown;charset=utf-8' }),
    )
    const link = document.createElement('a')
    link.href = url
    link.download = `${props.projectName.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+|[.-]+$/g, '') || 'project'}-comparison.md`
    try {
      link.click()
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(url), 0)
    }
    exportStatus.value = 'markdownDownloaded'
  } catch {
    exportStatus.value = 'markdownFailed'
  }
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(report)
      if (sequence === exportSequence && exportStatus.value === 'markdownDownloaded')
        exportStatus.value = 'markdownCopied'
    }
  } catch {
    // The download still works when clipboard permission is denied.
  }
}
const params = computed(() =>
  buildParameterDiff(
    workspaceA.value?.parameters ?? {},
    workspaceB.value?.parameters ?? {},
  ),
)
const selected = ref<string[]>([])
watch(
  () => [props.projectRoot, props.a, props.b],
  () => {
    selected.value = []
    exportSequence++
    exportStatus.value = undefined
  },
)
const sets = computed(() => selectedParameterSets(params.value, selected.value))
const radar = computed(() =>
  qorA.value && qorB.value ? buildQorRadar([qorA.value, qorB.value]) : null,
)
const chart = ref<HTMLElement>()
const layoutRequest = ref<ChipViewerCompareLayoutRequest>()
const comparing = ref(false)

watchEffect(async (onCleanup) => {
  layoutRequest.value = undefined
  const left = workspaceA.value
  const right = workspaceB.value
  const layouts = props.layouts
  if (!pair.value || !layouts || !left || !right) return
  let canceled = false
  onCleanup(() => {
    canceled = true
  })
  const candidates = flowStepRegistry
    .filter(
      ({ id, layout }) =>
        layout && left.layoutSteps.includes(id) && right.layoutSteps.includes(id),
    )
    .reverse()
  for (const { id } of candidates) {
    const request = {
      step: id,
      workspacePath: right.workspacePath,
      projectComparison: {
        projectRoot: props.projectRoot,
        baselineWorkspaceId: left.id,
        workspaceId: right.id,
      },
    }
    const available = await layouts.available(request).catch(() => false)
    if (canceled) return
    if (available) {
      layoutRequest.value = request
      return
    }
  }
})

watch(chart, (target, _old, onCleanup) => {
  if (!target) return
  const element = target
  const instance: ECharts = init(element)
  const observer = new ResizeObserver(() => instance.resize())
  observer.observe(element)
  function draw() {
    const data = radar.value
    if (!data || data.indicators.length < 3) return
    const css = getComputedStyle(element)
    instance.setOption({
      color: [
        css.getPropertyValue('--accent-color').trim(),
        css.getPropertyValue('--warn-color').trim(),
      ],
      legend: {
        bottom: 0,
        textStyle: { color: css.getPropertyValue('--text-secondary').trim() },
      },
      radar: {
        center: ['50%', '43%'],
        radius: '56%',
        axisNameGap: 8,
        axisName: { color: css.getPropertyValue('--text-secondary').trim() },
        axisLine: { lineStyle: { color: css.getPropertyValue('--border-color').trim() } },
        splitLine: {
          lineStyle: { color: css.getPropertyValue('--border-color').trim() },
        },
        splitArea: { show: false },
        indicator: data.indicators.map((axis) => ({ ...axis, name: t(axis.name) })),
      },
      series: [{ type: 'radar', data: data.series, areaStyle: { opacity: 0.12 } }],
    })
  }
  const stop = watch(
    [radar, () => t('timing'), () => theme.themeName, () => theme.themePreset],
    draw,
    { immediate: true, flush: 'post' },
  )
  onCleanup(() => {
    observer.disconnect()
    stop()
    instance.dispose()
  })
})

async function compareLayout() {
  if (!layoutRequest.value || comparing.value || !props.layouts) return
  comparing.value = true
  try {
    await props.layouts.compare(layoutRequest.value)
  } catch (error) {
    emit('layout-error', error)
  } finally {
    comparing.value = false
  }
}

function text(value: unknown): string {
  return value === undefined
    ? '—'
    : typeof value === 'string'
      ? value
      : JSON.stringify(value)
}
</script>

<template>
  <section class="hub-card tech-card">
    <div class="hub-row hub-between">
      <div class="hub-row">
        <label class="hub-field"
          ><span>{{ t('workspaceA') }}</span
          ><select
            :value="a"
            @change="emit('update:a', ($event.target as HTMLSelectElement).value)"
          >
            <option
              v-for="workspace in workspaces"
              :key="workspace.id"
              :value="workspace.id"
            >
              {{ workspace.id }}
            </option>
          </select></label
        >
        <label class="hub-field"
          ><span>{{ t('workspaceB') }}</span
          ><select
            :value="b"
            @change="emit('update:b', ($event.target as HTMLSelectElement).value)"
          >
            <option
              v-for="workspace in workspaces"
              :key="workspace.id"
              :value="workspace.id"
            >
              {{ workspace.id }}
            </option>
          </select></label
        >
      </div>
      <div v-if="pair" class="hub-row">
        <span v-if="exportStatus" class="hub-note" role="status">{{
          t(exportStatus)
        }}</span>
        <button type="button" @click="exportMarkdown">{{ t('exportMarkdown') }}</button>
        <button
          type="button"
          :disabled="!layoutRequest || comparing"
          :title="!layoutRequest ? t('layoutUnavailable') : undefined"
          @click="compareLayout"
        >
          {{ t('layoutCompare') }}
        </button>
      </div>
    </div>
    <p v-if="!pair" class="hub-note">{{ t('selectPair') }}</p>
    <template v-else>
      <div class="hub-comparison-grid">
        <div class="hub-table-scroll">
          <h2>{{ t('ppa') }}</h2>
          <table class="hub-table">
            <thead>
              <tr>
                <th>{{ t('metric') }}</th>
                <th>{{ a }}</th>
                <th>{{ b }}</th>
                <th>{{ t('delta') }}</th>
                <th>{{ t('verdict') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in ppa" :key="row.id">
                <th scope="row">{{ t(row.id) }}</th>
                <td class="tabular-nums">
                  {{ row.valueA === null ? '—' : metricText(row.valueA, row.unit) }}
                </td>
                <td class="tabular-nums">
                  {{ row.valueB === null ? '—' : metricText(row.valueB, row.unit) }}
                </td>
                <td class="tabular-nums">
                  <span>{{
                    row.delta === null ? '—' : signedMetricText(row.delta, row.unit)
                  }}</span
                  ><small v-if="row.relativePct !== null">
                    ({{ signedMetricText(row.relativePct, '%') }})</small
                  >
                </td>
                <td>
                  <span class="hub-pill" :data-tone="row.verdict">{{
                    t(row.verdict)
                  }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div>
          <h2>{{ t('radar') }}</h2>
          <div
            v-if="radar && radar.indicators.length >= 3"
            ref="chart"
            class="hub-radar"
            role="img"
            :aria-label="t('radar')"
          />
          <p v-else class="hub-note">{{ t('radarUnavailable') }}</p>
        </div>
      </div>
      <div class="hub-row hub-between">
        <h2>{{ t('paramDiff') }}</h2>
        <button
          type="button"
          :disabled="disabled || !sets.length"
          @click="emit('fork', a, sets)"
        >
          {{ t('forkMerged') }}
        </button>
      </div>
      <div class="hub-table-scroll">
        <table class="hub-table">
          <thead>
            <tr>
              <th>{{ t('parameter') }}</th>
              <th>{{ a }}</th>
              <th>{{ b }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row in params"
              :key="row.key"
              :class="{ 'hub-parameter-change': row.changed }"
            >
              <th scope="row" class="font-mono-tech">
                <label
                  ><input
                    v-model="selected"
                    type="checkbox"
                    :value="row.key"
                    :disabled="!row.selectable || disabled"
                  />
                  {{ row.key }}</label
                >
              </th>
              <td class="font-mono-tech">{{ text(row.valueA) }}</td>
              <td class="font-mono-tech">{{ text(row.valueB) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
    <details
      class="hub-comparison-analysis"
      @toggle="analysisOpen = ($event.currentTarget as HTMLDetailsElement).open"
    >
      <summary>{{ t('paretoSensitivity') }}</summary>
      <div v-if="analysisOpen" class="hub-stack">
        <PpaParetoChart
          v-model:axes="paretoAxes"
          :workspaces="analysisWorkspaces"
          @select="selectPoint"
        />
        <ParameterSensitivityCard :workspaces="analysisWorkspaces" />
      </div>
    </details>
  </section>
</template>
