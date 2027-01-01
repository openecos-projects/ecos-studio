<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { TimingProps, TimingEvents, AnalysisKpi } from './analysisTypes'
import { useAnalysisI18n } from './analysisI18n'
import { num, mhz, ns, area, wire, width, time } from './analysisFormat'
import {
  allSetupCornersClosed,
  tnsText,
  worst,
  modes,
  slackTone,
  drvCounts,
  drvTone,
} from './timingModel'
import AnalysisEmptyState from './AnalysisEmptyState.vue'
import AnalysisKpiStrip from './AnalysisKpiStrip.vue'
import AnalysisSubTabs from './AnalysisSubTabs.vue'
import StaClosure from './StaClosure.vue'
const props = defineProps<TimingProps>()
const emit = defineEmits<TimingEvents>()
const { t } = useAnalysisI18n()
const sub = ref('sta')
watch(
  () => props.timing,
  (value) => (sub.value = !value?.available && value?.cts.available ? 'cts' : 'sta'),
  { immediate: true },
)
const cts = computed(() => props.timing?.cts)
const items = computed<AnalysisKpi[]>(() => {
  const m = props.timing
  if (!m) return []
  return [
    ...modes.map((mode) => {
      const c = worst(m, mode)
      const s = c?.[mode]
      return {
        label: t(mode === 'setup' ? 'worstSetup' : 'worstHold') + ' · WNS',
        value: ns(s?.wnsNs),
        detail: 'TNS ' + tnsText(s?.tnsNs) + ' ns · NVP ' + num(s?.nvp),
        tone: slackTone(s),
      }
    }),
    {
      label: t('frequency'),
      value: mhz(m.minimumFrequencyMhz),
      detail: t('target') + ' ' + mhz(m.targetFrequencyMhz),
      tone:
        m.minimumFrequencyMhz != null &&
        m.targetFrequencyMhz != null &&
        m.minimumFrequencyMhz < m.targetFrequencyMhz
          ? allSetupCornersClosed(m)
            ? 'warn'
            : 'bad'
          : 'neutral',
    },
    {
      label: t('drv'),
      value: drvCounts(m.drv)
        .map((n) => num(n))
        .join(' / '),
      detail: t('counts'),
      tone: drvTone(m.drv),
    },
  ]
})
const clocks = computed(() => {
  const timing = props.timing
  if (!timing) return []
  return [
    ...new Set(
      [
        ...timing.cts.clocks.map((c) => c.clock),
        ...timing.corners.flatMap((c) =>
          c.pathGroups.map((g) => g.name).filter((name) => !name.startsWith('**')),
        ),
        ...Object.values(timing.pathsByCorner).flatMap((paths) =>
          paths.flatMap((path) => [path.launchClock, path.captureClock]),
        ),
      ].filter(Boolean),
    ),
  ]
})
const overhead = computed<AnalysisKpi[]>(() => {
  const c = cts.value
  if (!c) return []
  const hasLegacyCts =
    c.bufferNum != null ||
    c.bufferArea != null ||
    c.maxLevel != null ||
    c.minBufferDepth != null ||
    c.maxBufferDepth != null ||
    c.clocks.length > 0
  const cards: AnalysisKpi[] = hasLegacyCts
    ? [
        { label: t('buffers'), value: num(c.bufferNum), detail: area(c.bufferArea) },
        { label: t('levels'), value: num(c.maxLevel) },
        {
          label: t('bufferDepth'),
          value: num(c.minBufferDepth) + ' – ' + num(c.maxBufferDepth),
        },
        {
          label: t('clockLength'),
          value: wire(c.totalClockWirelength),
          detail: wire(c.maxClockWirelength),
        },
      ]
    : []
  if (!hasLegacyCts && (c.clockCellCount != null || c.clockCellArea != null)) {
    cards.push({
      label: t('clockCells'),
      value: num(c.clockCellCount),
      detail: area(c.clockCellArea),
    })
  }
  if (c.setupWnsNs != null || c.setupTnsNs != null) {
    cards.push({
      label: t('setup') + ' · WNS',
      value: ns(c.setupWnsNs),
      detail: 'TNS ' + tnsText(c.setupTnsNs) + ' ns',
      tone: slackTone({
        wnsNs: c.setupWnsNs ?? null,
        tnsNs: c.setupTnsNs ?? null,
        nvp: null,
      }),
    })
  }
  if (c.holdWnsNs != null || c.holdTnsNs != null) {
    cards.push({
      label: t('hold') + ' · WNS',
      value: ns(c.holdWnsNs),
      detail: 'TNS ' + tnsText(c.holdTnsNs) + ' ns',
      tone: slackTone({
        wnsNs: c.holdWnsNs ?? null,
        tnsNs: c.holdTnsNs ?? null,
        nvp: null,
      }),
    })
  }
  if (!hasLegacyCts && (c.totalClockWirelength != null || c.maxClockWirelength != null)) {
    cards.push({
      label: t('clockLength'),
      value: wire(c.totalClockWirelength),
      detail: wire(c.maxClockWirelength),
    })
  }
  if (c.clocks.length === 0 && (c.worstSkewNs != null || c.worstLatencyNs != null)) {
    cards.push({
      label: t('skew'),
      value: time(c.worstSkewNs),
      detail: time(c.worstLatencyNs),
    })
  }
  return cards
})
</script>
<template>
  <div class="ea-view">
    <AnalysisEmptyState
      v-if="!timing || (!timing.available && !cts?.available)"
      :loading="loading"
      :step="t('cts') + ' → ' + t('sta')"
      @go-flow="emit('go-flow')"
    />
    <template v-else>
      <AnalysisKpiStrip v-if="timing.available" :items="items" />
      <div v-if="clocks.length" class="ea-row">
        {{ t('clock') }}
        <span class="ea-pill" v-for="clock in clocks" :key="clock">{{ clock }}</span>
      </div>
      <header class="ea-toolbar">
        <div class="ea-row">
          <AnalysisSubTabs
            v-model="sub"
            :options="[
              { id: 'sta', label: t('staView') },
              { id: 'cts', label: t('ctsView') },
            ]"
          />
          <span class="ea-muted">{{ t('analyzed', timing.corners.length) }}</span>
          <span v-if="timing.missingCorners.length" class="ea-pill" data-tone="warn">{{
            t('missing', timing.missingCorners.join(', '))
          }}</span>
        </div>
        <div class="ea-row">
          <button class="ea-btn" type="button" @click="emit('recipe')">
            {{ t('recipe') }}
          </button>
          <button
            class="ea-btn"
            type="button"
            :disabled="
              sub === 'cts'
                ? !(cts?.layoutAvailable ?? cts?.available)
                : !timing.available
            "
            @click="emit('open-layout', sub)"
          >
            {{ t('layoutStep', sub === 'cts' ? t('cts') : t('sta')) }} ↗
          </button>
        </div>
      </header>
      <StaClosure
        v-if="sub === 'sta' && timing.available"
        :timing="timing"
        @tune="emit('open-params-step', 'cts')"
      />
      <template v-else-if="sub === 'cts' && cts?.available">
        <AnalysisKpiStrip v-if="overhead.length" :items="overhead" />
        <section v-if="cts.clocks.length" class="ea-card">
          <h3>{{ t('clockTable') }}</h3>
          <div class="ea-scroll">
            <table>
              <thead>
                <tr>
                  <th
                    v-for="k in [
                      'clock',
                      'sinks',
                      'targetSkew',
                      'skew',
                      'latency',
                      'status',
                    ] as const"
                    :key="k"
                  >
                    {{ t(k) }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="c in cts.clocks" :key="c.clock">
                  <td>{{ c.clock }}</td>
                  <td>{{ num(c.sinkCount) }}</td>
                  <td>{{ time(c.targetSkewNs) }}</td>
                  <td>
                    {{ time(c.initialSkewNs) }} → {{ time(c.optimizedSkewNs) }}
                    <div
                      v-if="c.initialSkewNs && c.optimizedSkewNs != null"
                      class="ea-bar"
                    >
                      <span
                        :style="{
                          width: width(100 * (1 - c.optimizedSkewNs / c.initialSkewNs)),
                        }"
                      />
                    </div>
                  </td>
                  <td>
                    {{ time(c.minLatencyNs) }} / {{ time(c.meanLatencyNs) }} /
                    {{ time(c.maxLatencyNs) }}
                  </td>
                  <td>
                    <span
                      class="ea-pill"
                      :data-tone="
                        c.targetMet == null ? 'neutral' : c.targetMet ? 'good' : 'warn'
                      "
                      >{{
                        t(
                          c.targetMet == null
                            ? 'unknown'
                            : c.targetMet
                              ? 'pass'
                              : 'softTarget',
                        )
                      }}</span
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </template>
      <AnalysisEmptyState
        v-else
        :step="sub === 'cts' ? t('cts') : t('sta')"
        @go-flow="emit('go-flow')"
      />
    </template>
  </div>
</template>
