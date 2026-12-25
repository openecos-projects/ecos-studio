<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed, ref } from 'vue'
import FlowTrendChart, {
  type FlowTrendSeries,
} from '@/components/flow-insights/FlowTrendChart.vue'
import { useAnalysisI18n } from './analysisI18n'
import { area, num, pct, ratio, wire, width, unit } from './analysisFormat'
import { buildPhysicalInsights } from './analysisBlockers'
import type { PhysicalProps, AnalysisEvents } from './analysisTypes'
import AnalysisEmptyState from './AnalysisEmptyState.vue'
import AnalysisSubTabs from './AnalysisSubTabs.vue'
import AnalysisKpiStrip from './AnalysisKpiStrip.vue'
const props = defineProps<PhysicalProps>()
const emit = defineEmits<AnalysisEvents>()
const { t, label, locale } = useAnalysisI18n()
const snapshot = ref<'base' | 'filler'>('base')
const filled = computed(() =>
  snapshot.value === 'filler' || !props.physical?.sourceStepId
    ? props.physical?.fillerSnapshot
    : undefined,
)
const a = computed(() => filled.value?.area ?? props.physical?.area)
const w = computed(() => props.physical?.wirelength)
const insights = computed(() => buildPhysicalInsights(props.physical, locale.value))
const selected = ref('')
const layerView = ref<'metal' | 'cuts' | 'patch'>('metal')
const drView = ref<'vias' | 'wire'>('vias')
const congestion = computed(() => props.physical?.congestionByStep ?? [])
const stage = computed(
  () =>
    congestion.value.find((c) => c.stepId === selected.value) ??
    congestion.value[congestion.value.length - 1],
)
const sizes = computed(() => {
  const m = a.value
  function size(
    x: number | null | undefined,
    y: number | null | undefined,
    ar: number | null | undefined,
  ) {
    return x != null && y != null ? num(x) + ' × ' + unit(y, 'µm') : area(ar)
  }
  return (
    size(m?.dieWidthUm, m?.dieHeightUm, m?.dieAreaUm2) +
    ' / ' +
    size(m?.coreWidthUm, m?.coreHeightUm, m?.coreAreaUm2)
  )
})
const utilization = computed(() => [
  {
    label: t('coreUtil'),
    value: pct(a.value?.coreUtilizationPct),
    detail: t('coreDemand'),
  },
  {
    label: t('die_utilization'),
    value: pct(a.value?.dieUtilizationPct),
    detail: t('dieDemand'),
  },
  {
    label: t('effective_std_cell_utilization'),
    value: pct(a.value?.effectiveStdCellUtilizationPct),
    detail: t('cellDemand'),
  },
  {
    label: t('core_physical_occupancy'),
    value: pct(a.value?.corePhysicalOccupancyPct),
    detail: t('coreFootprint'),
  },
  {
    label: t('die_physical_occupancy'),
    value: pct(a.value?.diePhysicalOccupancyPct),
    detail: t('dieFootprint'),
  },
])
const items = computed(() => [
  {
    label: t('routed'),
    value: wire(w.value?.routedTotalUm),
    detail:
      t('signal') +
      ' ' +
      wire(w.value?.routedSignalUm) +
      ' · ' +
      t('clock') +
      ' ' +
      wire(w.value?.routedClockUm),
  },
  {
    label: t('detour'),
    value: ratio(w.value?.detourRatio),
    detail: t('routed') + ' / HPWL',
  },
  {
    label: t('vias'),
    value: num(w.value?.totalVias),
    detail: t('patches') + ' ' + num(w.value?.totalPatches),
  },
  {
    label: t('fanout'),
    value: num(props.physical?.fanout.maxFanout),
    detail:
      t('nets') +
      ' ' +
      num(props.physical?.area.totalNets) +
      ' · ' +
      t('instances') +
      ' ' +
      num(props.physical?.area.totalInstances),
  },
])
const funnel = computed(() => [
  { label: t('placement') + ' HPWL', v: w.value?.placementHpwlUm },
  { label: t('global'), v: w.value?.placementGrwlUm, delta: w.value?.grDetourPct },
  { label: t('detailed'), v: w.value?.routedTotalUm, delta: w.value?.drDetourPct },
])
const longest = computed(() => Math.max(1, ...funnel.value.map((item) => item.v ?? 0)))
const layers = computed(() => {
  const m = props.physical
  if (!m) return []
  const rows =
    layerView.value === 'cuts'
      ? m.cutLayers.map((l) => ({ ...l, value: l.viaNum }))
      : m.routingLayers.map((l) => ({
          ...l,
          value: layerView.value === 'metal' ? l.wireLenUm : l.patchNum,
        }))
  return rows.sort((a, b) => a.layerOrder - b.layerOrder)
})
const iterations = computed(() => props.physical?.drConvergence ?? [])
const drSeries = computed<FlowTrendSeries[]>(() => [
  {
    id: 'violations',
    type: 'bar',
    label: t('violations'),
    values: iterations.value.map((r) => r.violations),
    unit: '',
  },
  {
    id: drView.value,
    type: 'line',
    yAxisIndex: 1,
    label: t(drView.value),
    values: iterations.value.map((r) =>
      drView.value === 'wire' ? r.wireLengthUm : r.viaCount,
    ),
    unit: drView.value === 'wire' ? 'µm' : '',
  },
])
</script>
<template>
  <div class="ea-view">
    <AnalysisEmptyState
      v-if="!physical?.available || !a || !w"
      :step="t('placement') + ' → ' + t('routing')"
      :loading="loading"
      @go-flow="emit('go-flow')"
    />
    <template v-else>
      <header class="ea-toolbar">
        <h3>{{ t('physical') }}</h3>
        <AnalysisSubTabs
          v-if="physical.fillerSnapshot && physical.sourceStepId"
          v-model="snapshot"
          :options="[
            { id: 'base', label: label(physical.sourceStepId) },
            { id: 'filler', label: t('filler') },
          ]"
        />
        <span v-if="filled" class="ea-muted">{{ t('fillerSnapshotNote') }}</span>
        <button
          class="ea-btn"
          type="button"
          @click="
            emit('open-layout', filled?.stepId ?? physical.sourceStepId ?? 'routing')
          "
        >
          {{ t('layout') }} ↗
        </button>
      </header>
      <p class="ea-muted">
        {{
          ui(
            'Core util = (Demand + Macro) / Core · Occupancy = (Logic + Macro) / Core · Q_A = Logic / (Core − Macro)',
          )
        }}
      </p>
      <AnalysisKpiStrip :items="utilization" />
      <AnalysisKpiStrip :items="items" />
      <div v-if="insights.length" class="ea-note ea-stack" data-tone="warn">
        <div v-for="item in insights" :key="item.id" class="ea-toolbar">
          <span
            ><strong>{{ item.title }}</strong> · {{ item.detail }}</span
          >
          <button
            v-if="item.paramStep"
            type="button"
            class="ea-link"
            @click="emit('open-params-step', item.paramStep)"
          >
            {{ t('params') }} →
          </button>
        </div>
      </div>
      <div class="ea-split">
        <section class="ea-card">
          <h3>{{ t('lengthEvolution') }}</h3>
          <div v-for="row in funnel" :key="row.label">
            <div class="ea-toolbar">
              <span>{{ row.label }}</span>
              <strong
                >{{ wire(row.v) }}
                <span v-if="row.delta != null" class="ea-muted"
                  >({{ row.delta > 0 ? '+' : '' }}{{ pct(row.delta) }})</span
                ></strong
              >
            </div>
            <div v-if="row.v != null" class="ea-bar">
              <span :style="{ width: width((row.v * 100) / longest) }" />
            </div>
          </div>
          <div class="ea-toolbar">
            <span>{{ t('signal') }} · {{ wire(w.routedSignalUm) }}</span
            ><span
              >{{ t('clock') }} · {{ wire(w.routedClockUm) }} ({{
                pct(w.clockWireRatioPct)
              }})</span
            >
          </div>
          <div v-if="w.clockWireRatioPct != null" class="ea-bar">
            <span :style="{ width: width(100 - w.clockWireRatioPct) }" /><span
              :style="{ width: width(w.clockWireRatioPct) }"
            />
          </div>
        </section>
        <section class="ea-card">
          <h3>{{ t('direction') }}</h3>
          <template v-if="stage">
            <header class="ea-toolbar">
              <AnalysisSubTabs
                :model-value="stage.stepId"
                @update:model-value="selected = $event"
                :options="
                  congestion.map((c) => ({
                    id: c.stepId,
                    label: label(c.stepId, c.stepLabel),
                  }))
                "
              />
              <span
                class="ea-pill"
                :data-tone="(stage.vhRatio ?? 0) >= 1.8 ? 'warn' : 'neutral'"
                >V:H {{ ratio(stage.vhRatio) }}</span
              >
            </header>
            <div class="ea-scroll">
              <table>
                <thead>
                  <tr>
                    <th>{{ t('overflow') }}</th>
                    <th>{{ t('maximum') }}</th>
                    <th>{{ t('topAvg') }}</th>
                    <th>{{ t('total') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>{{ t('horizontal') }}</td>
                    <td>{{ num(stage.overflowMaxH) }}</td>
                    <td>{{ num(stage.overflowTopAvgH) }}</td>
                    <td>{{ num(stage.overflowTotalH) }}</td>
                  </tr>
                  <tr>
                    <td>{{ t('vertical') }}</td>
                    <td>{{ num(stage.overflowMaxV) }}</td>
                    <td>{{ num(stage.overflowTopAvgV) }}</td>
                    <td>{{ num(stage.overflowTotalV) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </template>
          <div class="ea-row">
            {{ t('sizes') }} {{ sizes }} · {{ t('logicClock') }}
            {{ area(a.logicAreaUm2) }} · {{ t('macros') }} {{ area(a.macroAreaUm2) }}
          </div>
          <span v-if="a.clockSubsetAreaPctOfTotal != null" class="ea-muted">{{
            t('clockArea', pct(a.clockSubsetAreaPctOfTotal))
          }}</span>
          <details v-if="physical.fanout.distribution.length">
            <summary>
              {{ t('distribution') }} · {{ t('fanout') }}
              {{ num(physical.fanout.maxFanout) }}
            </summary>
            <div class="ea-scroll">
              <table>
                <thead>
                  <tr>
                    <th>{{ t('pins') }}</th>
                    <th>{{ t('nets') }}</th>
                    <th>{{ t('instances') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="r in physical.fanout.distribution" :key="r.pinCount">
                    <td>
                      {{
                        physical.fanout.maxFanout != null &&
                        r.pinCount > physical.fanout.maxFanout
                          ? '≥'
                          : ''
                      }}{{ r.pinCount }}
                    </td>
                    <td>{{ num(r.netCount) }} · {{ pct(r.netRatioPct) }}</td>
                    <td>{{ num(r.instCount) }} · {{ pct(r.instRatioPct) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </details>
        </section>
        <section class="ea-card">
          <header class="ea-toolbar">
            <h3>{{ t('layers') }}</h3>
            <AnalysisSubTabs
              v-model="layerView"
              :options="
                (['metal', 'cuts', 'patch'] as const).map((id) => ({ id, label: t(id) }))
              "
            />
          </header>
          <template v-if="layers.length">
            <FlowTrendChart
              :label="t(layerView)"
              :categories="layers.map((l) => l.layerName)"
              :series="[
                {
                  id: layerView,
                  label: t(layerView),
                  type: 'bar',
                  unit: layerView === 'metal' ? 'µm' : '',
                  values: layers.map((l) => l.value),
                },
              ]"
              :left-unit="layerView === 'metal' ? 'µm' : t('count')"
            />
            <div class="ea-row">
              <span v-for="l in layers" :key="l.layerName" class="ea-muted"
                >{{ l.layerName }} ·
                {{ layerView === 'metal' ? wire(l.value) : num(l.value) }}</span
              >
            </div> </template
          ><span v-else class="ea-muted">{{ t('empty') }}</span>
        </section>
        <section class="ea-card">
          <header class="ea-toolbar">
            <h3>{{ t('dr') }}</h3>
            <span v-if="physical.committedDrIteration != null" class="ea-muted"
              >{{ t('committedDr') }} #{{ physical.committedDrIteration }}</span
            >
            <AnalysisSubTabs
              v-model="drView"
              :options="(['vias', 'wire'] as const).map((id) => ({ id, label: t(id) }))"
            />
          </header>
          <FlowTrendChart
            v-if="iterations.length"
            :label="t('dr')"
            :categories="iterations.map((r) => '#' + r.iter)"
            :series="drSeries"
            :left-unit="t('violations')"
            :right-unit="drView === 'wire' ? 'µm' : t('vias')"
          />
          <span v-else class="ea-muted">{{ t('empty') }}</span>
        </section>
      </div></template
    >
  </div>
</template>
