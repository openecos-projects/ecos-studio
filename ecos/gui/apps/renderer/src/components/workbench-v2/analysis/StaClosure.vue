<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { EngineeringTimingEnrichment } from '@ecos-studio/shared'
import FlowTrendChart, {
  type FlowTrendSeries,
} from '@/components/flow-insights/FlowTrendChart.vue'
import { useAnalysisI18n } from './analysisI18n'
import { num, ns, pct, width } from './analysisFormat'
import {
  cornersBySlack,
  modes,
  slackText,
  slackTone,
  drvCounts,
  drvTone,
  worst,
} from './timingModel'
import AnalysisSubTabs from './AnalysisSubTabs.vue'
import AnalysisCopyText from './AnalysisCopyText.vue'
const props = defineProps<{ timing: EngineeringTimingEnrichment }>()
const emit = defineEmits<{ tune: [] }>()
const { t } = useAnalysisI18n()
const display = ref('table')
const selected = ref('')
const mode = ref<'setup' | 'hold'>('setup')
const group = ref('')
const keyword = ref('')
const violations = ref(false)
const expanded = ref<number | null>(null)
const corners = computed(() => cornersBySlack(props.timing, mode.value))
const current = computed(
  () => corners.value.find((c) => c.corner === selected.value) ?? corners.value[0],
)
watch(
  () => props.timing,
  (m) => {
    const setup = worst(m, 'setup')?.setup.wnsNs ?? Infinity
    const hold = worst(m, 'hold')?.hold.wnsNs ?? Infinity
    mode.value = hold < setup ? 'hold' : 'setup'
    selected.value = ''
    keyword.value = ''
    group.value = ''
  },
  { immediate: true },
)
watch([mode, selected], () => {
  group.value = ''
})
const paths = computed(() => {
  const key = current.value?.corner
  const search = keyword.value.trim().toLowerCase()
  return (key ? (props.timing.pathsByCorner[key] ?? []) : []).filter(
    (p) =>
      p.analysisType === mode.value &&
      (!group.value || p.pathGroup === group.value) &&
      (!violations.value || (p.slackNs ?? 0) < 0) &&
      [p.startPoint, p.endPoint, p.pathGroup, p.pathId].some((text) =>
        text.toLowerCase().includes(search),
      ),
  )
})
watch(paths, () => (expanded.value = null))
const tone = computed(() => drvTone(props.timing.drv))
const series = computed<FlowTrendSeries[]>(() =>
  modes.flatMap((mode) =>
    (['wnsNs', 'tnsNs'] as const).map((field) => ({
      id: mode + field,
      label: t(mode) + ' ' + (field === 'wnsNs' ? 'WNS' : 'TNS'),
      type: 'bar',
      values: corners.value.map((c) => c[mode][field]),
      unit: 'ns',
      yAxisIndex: field === 'wnsNs' ? 0 : 1,
    })),
  ),
)
</script>
<template>
  <section class="ea-card">
    <header class="ea-toolbar">
      <h3>{{ t('corners') }}</h3>
      <AnalysisSubTabs
        v-model="display"
        :options="[
          { id: 'table', label: t('table') },
          { id: 'bars', label: t('bars') },
        ]"
      />
    </header>
    <div v-if="!corners.length" class="ea-muted">{{ t('empty') }}</div>
    <div v-else-if="display === 'table'" class="ea-scroll">
      <table>
        <thead>
          <tr>
            <th>{{ t('corner') }}</th>
            <th>{{ t('rcCorner') }}</th>
            <th v-for="key in modes" :key="key">{{ t(key) }} · WNS / TNS (ns) / NVP</th>
            <th>Fmax (MHz)</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="c in corners"
            :key="c.corner"
            class="ea-click"
            :aria-selected="current?.corner === c.corner"
            @click="selected = c.corner"
          >
            <th scope="row">
              <button type="button" class="ea-link">{{ c.corner }}</button>
            </th>
            <td>{{ c.rcCorner ?? '—' }}</td>
            <td
              v-for="key in modes"
              :key="key"
              class="ea-value"
              :data-tone="slackTone(c[key])"
            >
              {{ slackText(c[key]) }}
            </td>
            <td>{{ num(c.setup.frequencyMhz) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <FlowTrendChart
      v-else
      :label="t('bars')"
      :categories="corners.map((c) => c.corner)"
      :series="series"
      left-unit="WNS (ns)"
      right-unit="TNS (ns)"
      :mark-line-y="0"
      @select-category="selected = $event"
    />
    <div v-if="current" class="ea-row">
      <strong>{{ current.corner }} · {{ t('group') }}</strong>
      <button class="ea-btn" type="button" :aria-pressed="!group" @click="group = ''">
        {{ t('all') }}
      </button>
      <button
        v-for="g in current.pathGroups"
        :key="g.name"
        class="ea-btn"
        type="button"
        :aria-pressed="group === g.name"
        @click="group = g.name"
      >
        {{ g.name }} · WNS {{ ns(g[mode]?.wnsNs) }} · NVP {{ num(g[mode]?.nvp) }}
      </button>
    </div>
  </section>
  <div class="ea-note ea-row" :data-tone="tone">
    <strong>{{ t('drv') }}</strong>
    <span class="ea-pill">{{
      t(
        tone === 'bad'
          ? 'blocked'
          : tone === 'warn'
            ? 'warn'
            : tone === 'good'
              ? 'pass'
              : 'unknown',
      )
    }}</span>
    <span v-for="(key, i) in ['transition', 'capacitance', 'fanout'] as const" :key="key"
      >{{ t(key) }} · {{ num(drvCounts(timing.drv)[i]) }}</span
    >
    <button v-if="tone === 'bad'" type="button" class="ea-link" @click="emit('tune')">
      {{ t('tune') }} →
    </button>
  </div>
  <section class="ea-card">
    <header class="ea-toolbar">
      <h3>{{ t('paths') }} · {{ paths.length }}</h3>
      <div class="ea-row">
        <AnalysisSubTabs
          v-model="mode"
          :options="modes.map((id) => ({ id, label: t(id) }))"
        />
        <label
          ><input v-model="violations" type="checkbox" /> {{ t('onlyViolations') }}</label
        >
        <input
          class="ea-search"
          v-model="keyword"
          type="search"
          :aria-label="t('search')"
          :placeholder="t('search')"
        />
      </div>
    </header>
    <div class="ea-scroll" v-if="paths.length">
      <table>
        <thead>
          <tr>
            <th
              v-for="key in [
                'slack',
                'group',
                'points',
                'depth',
                'delaySplit',
                'skewCppr',
              ] as const"
              :key="key"
              :class="{ 'ea-left': key === 'points' }"
            >
              {{ t(key) }}
            </th>
            <th />
          </tr>
        </thead>
        <tbody v-for="(p, index) in paths" :key="index">
          <tr class="ea-click" @click="expanded = expanded === index ? null : index">
            <td
              class="ea-value"
              :data-tone="p.slackNs == null ? 'neutral' : p.slackNs < 0 ? 'bad' : 'good'"
            >
              {{ num(p.slackNs, 5) }}
            </td>
            <td>{{ p.pathGroup }}</td>
            <td class="ea-left">
              <AnalysisCopyText :text="p.startPoint" /><br />→
              <AnalysisCopyText :text="p.endPoint" />
            </td>
            <td>{{ p.logicDepth }}</td>
            <td>
              {{ pct(p.cellDelayPct) }} / {{ pct(p.netDelayPct) }}
              <div class="ea-bar">
                <span :style="{ width: width(p.cellDelayPct) }" /><span
                  :style="{ width: width(p.netDelayPct) }"
                />
              </div>
            </td>
            <td>{{ ns(p.clockSkewNs) }} / {{ ns(p.cpprNs) }}</td>
            <td>
              <button
                class="ea-link"
                type="button"
                :aria-label="t('expand')"
                :aria-expanded="expanded === index"
              >
                {{ expanded === index ? '⌃' : '⌄' }}
              </button>
            </td>
          </tr>
          <tr v-if="expanded === index">
            <td colspan="7">
              <div class="ea-row">
                <strong>{{ t('slowest') }}</strong
                >{{ t('pathId') }} <AnalysisCopyText :text="p.pathId" />
              </div>
              <table class="slow-stages">
                <colgroup>
                  <col style="width: 44px" />
                  <col style="width: 96px" />
                  <col />
                  <col style="width: 150px" />
                  <col style="width: 100px" />
                  <col style="width: 116px" />
                </colgroup>
                <thead>
                  <tr>
                    <th>#</th>
                    <th
                      v-for="key in ['kind', 'pin', 'cell', 'delay', 'arrival'] as const"
                      :key="key"
                      :class="{ 'ea-left': key === 'pin' || key === 'kind' }"
                    >
                      {{ t(key) }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="s in [...p.topSlowStages]
                      .sort((a, b) => b.delayNs - a.delayNs)
                      .slice(0, 5)"
                    :key="s.index"
                  >
                    <td>{{ s.index }}</td>
                    <td class="ea-left">
                      <span class="ea-pill">{{ s.kind }}</span>
                    </td>
                    <td class="ea-left stage-path">
                      <AnalysisCopyText :text="s.pin" />
                      <AnalysisCopyText
                        v-if="s.instance && s.instance !== s.pin"
                        class="ea-muted"
                        :text="s.instance"
                      />
                    </td>
                    <td class="stage-cell" :title="s.cell">{{ s.cell }}</td>
                    <td>{{ num(s.delayNs, 5) }}</td>
                    <td>{{ num(s.arrivalNs, 5) }}</td>
                  </tr>
                </tbody>
              </table>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <span v-else class="ea-muted">{{ t('none') }}</span>
  </section>
</template>

<style scoped>
.slow-stages {
  table-layout: fixed;
  min-width: 760px;
  font-variant-numeric: tabular-nums;
}
.stage-path .ea-copy {
  display: flex;
}
.stage-path :deep(.ea-copy > span) {
  max-width: none;
}
.stage-cell {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
