<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { PowerProps, AnalysisEvents, AnalysisKpi } from './analysisTypes'
import { useAnalysisI18n } from './analysisI18n'
import { buildPowerInsights } from './analysisBlockers'
import {
  current,
  num,
  mw,
  mv,
  pct,
  width,
  unit,
  power as watts,
  cap,
  resistance,
} from './analysisFormat'
import AnalysisKpiStrip from './AnalysisKpiStrip.vue'
import AnalysisSubTabs from './AnalysisSubTabs.vue'
import AnalysisEmptyState from './AnalysisEmptyState.vue'
import EmirHotspots from './EmirHotspots.vue'
const props = defineProps<PowerProps>()
const emit = defineEmits<AnalysisEvents>()
const { t, label, locale } = useAnalysisI18n()
const p = computed(() => props.power?.power)
const e = computed(() => props.power?.emir)
const rc = computed(() => props.power?.rcx)
const sub = ref('integrity')
const layout = ref('power_analysis')
watch(
  () => props.power,
  (m) => {
    sub.value = !m?.emir.available && m?.rcx.available ? 'parasitics' : 'integrity'
    layout.value = m?.power.available ? 'power_analysis' : 'emir'
  },
  { immediate: true },
)
const groups = computed(() =>
  [...(p.value?.groups ?? [])].sort((a, b) => b.percent - a.percent),
)
const unverifiedMacro = computed(() => {
  const groupsForMacros = groups.value.filter((g) =>
    /^(memory|macro|black[ _-]?box)$/i.test(g.group),
  )
  return (
    (props.macroCount ?? groupsForMacros.length) > 0 &&
    !groupsForMacros.some((g) => g.totalUw > 0)
  )
})
const insights = computed(() => buildPowerInsights(props.power, locale.value))
const clock = computed(() => insights.value.find((i) => i.id === 'clock'))
const items = computed<AnalysisKpi[]>(() => {
  const m = e.value
  const ir = m?.topIrHotspots[0]
  const rails = [
    m?.vddWorstDropRatio != null && 'VDD ' + pct(m.vddWorstDropRatio * 100),
    m?.vssWorstBounceRatio != null && 'VSS ' + pct(m.vssWorstBounceRatio * 100),
  ].filter(Boolean)
  const em = m?.emViolationCount ?? m?.emSummary?.violations
  return [
    {
      label: t('totalPower'),
      value: mw(p.value?.totalUw),
      detail:
        t('dynamic') +
        ' ' +
        pct(p.value?.dynamicPct) +
        ' · ' +
        t('leakage') +
        ' ' +
        pct(p.value?.leakagePct),
    },
    {
      label: t('ir'),
      value: rails.length
        ? pct(m?.irDropRatio != null ? m.irDropRatio * 100 : null)
        : mv(ir?.dropMv),
      detail:
        rails.join(' · ') ||
        pct(m?.irDropRatio != null ? m.irDropRatio * 100 : ir?.dropPercent),
    },
    {
      label: t('em'),
      value: pct(m?.topEmHotspots[0]?.emRatioPercent),
      detail: t('violations') + ' ' + num(em),
      tone: (em ?? 0) > 0 ? 'bad' : 'neutral',
    },
    {
      label: t('spef'),
      value: num(rc.value?.spefFileCount) + ' / ' + num(rc.value?.expectedCornerCount),
      tone: (rc.value?.missingCornerCount ?? 0) > 0 ? 'warn' : 'neutral',
    },
  ]
})
const parts = computed(() => [
  { label: t('internal'), value: p.value?.internalUw },
  { label: t('switching'), value: p.value?.switchingUw },
  { label: t('leakage'), value: p.value?.leakageUw },
])
</script>
<template>
  <div class="ea-view">
    <div
      v-if="qor && (qor.power.normalizedUwPerMhzKgate != null || qor.priorsSource)"
      class="ea-row"
    >
      <strong v-if="qor.power.normalizedUwPerMhzKgate != null">
        {{ t('normalizedPower') }} · {{ num(qor.power.normalizedUwPerMhzKgate, 5) }} µW /
        (MHz·kCell) {{ qor.power.advisoryBand }}
      </strong>
      <span v-if="qor.priorsSource" class="ea-pill"
        >{{ t('priors') }} · {{ qor.priorsSource.releaseId ?? '—' }} ·
        {{ qor.priorsSource.matchLevel }}</span
      >
    </div>
    <AnalysisEmptyState
      v-if="!p?.available && !e?.available && !rc?.available"
      :loading="loading"
      :step="t('poweranalysis') + ' / ' + t('emir') + ' / ' + t('rcx')"
      @go-flow="emit('go-flow')"
    />
    <template v-else>
      <header class="ea-toolbar">
        <h3>{{ t('power') }}</h3>
        <div v-if="p?.available || e?.available" class="ea-row">
          <AnalysisSubTabs
            v-if="p?.available && e?.available"
            v-model="layout"
            :options="[
              { id: 'power_analysis', label: t('poweranalysis') },
              { id: 'emir', label: t('emir') },
            ]"
          />
          <button type="button" class="ea-btn" @click="emit('open-layout', layout)">
            {{ t('layout') }} ↗
          </button>
        </div>
      </header>
      <AnalysisKpiStrip :items="items" />
      <div v-if="p?.available" class="ea-split">
        <section class="ea-card">
          <header class="ea-toolbar">
            <h3>{{ t('composition') }}</h3>
            <span class="ea-pill">{{ unit(p.operatingVoltageV, 'V') }}</span>
          </header>
          <strong>{{ t('dynamic') }} · {{ pct(p.dynamicPct) }}</strong>
          <div
            v-if="p.totalUw && parts.every((part) => part.value != null)"
            class="ea-bar ea-power-bar"
          >
            <span
              v-for="part in parts"
              :key="part.label"
              :title="part.label + ' ' + watts(part.value)"
              :style="{ width: width((100 * (part.value ?? 0)) / p.totalUw) }"
            />
          </div>
          <div v-for="(part, i) in parts" :key="part.label" class="ea-toolbar">
            <span
              class="ea-dot"
              :style="{
                '--ea-tone': [
                  'var(--accent-color)',
                  'var(--success-color)',
                  'var(--warning-color)',
                ][i],
              }"
              >{{ part.label }}</span
            ><strong>{{ watts(part.value) }}</strong>
          </div>
          <div v-if="clock" class="ea-note ea-toolbar" data-tone="warn">
            <span>{{ clock.title }} · {{ clock.detail }}</span
            ><button
              class="ea-link"
              type="button"
              @click="emit('open-params-step', 'cts')"
            >
              {{ t('params') }} →
            </button>
          </div>
        </section>
        <section class="ea-card">
          <h3>{{ t('groups') }} · µW</h3>
          <div v-if="unverifiedMacro" class="ea-note ea-value" data-tone="warn">
            {{ t('macroModel') }}
          </div>
          <div class="ea-scroll">
            <table>
              <thead>
                <tr>
                  <th
                    v-for="k in [
                      'groups',
                      'internal',
                      'switching',
                      'leakage',
                      'total',
                    ] as const"
                    :key="k"
                  >
                    {{ t(k) }}
                  </th>
                  <th>%</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="g in groups" :key="g.group">
                  <td>{{ label(g.group.toLowerCase(), g.group) }}</td>
                  <td>{{ num(g.internalUw) }}</td>
                  <td>{{ num(g.switchingUw) }}</td>
                  <td>{{ num(g.leakageUw) }}</td>
                  <td>{{ num(g.totalUw) }}</td>
                  <td>
                    {{ pct(g.percent) }}
                    <div class="ea-bar">
                      <span :style="{ width: width(g.percent) }" />
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
      <div class="ea-row">
        <AnalysisSubTabs
          v-model="sub"
          :options="
            (['integrity', 'parasitics'] as const).map((id) => ({ id, label: t(id) }))
          "
        />
      </div>
      <template v-if="sub === 'integrity' && e?.available">
        <div class="ea-row">
          <span class="ea-pill"
            >{{ t('coverage') }} · {{ pct(e.supplyCoverage?.coveragePercent) }}</span
          >
          <span class="ea-pill"
            >{{ t('rules') }} · {{ num(e.emSummary?.evaluated) }} /
            {{ num(e.emSummary?.applicable) }} ·
            {{ pct(e.emSummary?.coveragePercent) }}</span
          >
        </div>
        <div
          v-for="row in insights.filter((i) => i.layoutStep === 'emir')"
          :key="row.id"
          class="ea-note ea-value"
          :data-tone="row.severity === 'warn' ? 'warn' : 'bad'"
        >
          {{ row.title }} · {{ row.detail }}
        </div>
        <div
          v-if="e.supplyCoverage && insights.some((row) => row.id === 'exploratory')"
          class="ea-note ea-value"
          data-tone="warn"
        >
          <strong v-if="e.supplyCoverage?.allowUnmappedPgPins">{{
            t('emirRisk')
          }}</strong>
          <div v-if="e.supplyCoverage">
            {{ t('missingContacts') }} ·
            {{ num(e.supplyCoverage.suppliesWithoutBothContacts) }} ·
            {{ t('unmappedCurrent') }} ·
            {{ current(e.supplyCoverage.unmappedPowerCurrentA) }} /
            {{ current(e.supplyCoverage.unmappedGroundCurrentA) }}
          </div>
        </div>
        <EmirHotspots :emir="e" />
      </template>
      <section v-else-if="sub === 'parasitics' && rc?.available" class="ea-card">
        <h3>{{ t('parasitics') }}</h3>
        <div class="ea-scroll">
          <table>
            <thead>
              <tr>
                <th
                  v-for="k in [
                    'rcCorner',
                    'staCoverage',
                    'nets',
                    'groundCap',
                    'couplingCap',
                    'coupling',
                    'totalCap',
                    'resistance',
                  ] as const"
                  :key="k"
                >
                  {{ t(k) }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in rc.corners" :key="r.corner">
                <td>{{ r.corner }}</td>
                <td>
                  <span class="ea-pill" :data-tone="r.usedBySta ? 'good' : 'neutral'">{{
                    t(r.usedBySta ? 'used' : 'only')
                  }}</span>
                </td>
                <td>{{ num(r.netCount) }}</td>
                <td>{{ cap(r.groundCapFf) }}</td>
                <td>{{ cap(r.couplingCapFf) }}</td>
                <td>{{ pct(r.couplingRatioPct) }}</td>
                <td :class="{ 'ea-highlight': r.totalCapFf === rc.worstTotalCapFf }">
                  {{ cap(r.totalCapFf) }}
                </td>
                <td :class="{ 'ea-highlight': r.totalResOhm === rc.worstTotalResOhm }">
                  {{ resistance(r.totalResOhm) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      <AnalysisEmptyState
        v-else
        :step="t(sub === 'integrity' ? 'emir' : 'rcx')"
        @go-flow="emit('go-flow')"
      />
    </template>
  </div>
</template>
<style scoped>
.ea-power-bar {
  height: 14px;
}
</style>
