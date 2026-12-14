<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { engineeringStage } from '../workspaceJourney'
import type {
  OverviewProps,
  OverviewEvents,
  AnalysisKpi,
  RedesignedAnalysisTab,
  AnalysisTone,
} from './analysisTypes'
import {
  buildClosureBlockers,
  computeAnalysisTabTones,
  gateTones,
  buildPowerInsights,
} from './analysisBlockers'
import {
  area,
  basename,
  mhz,
  mw,
  ns,
  num,
  pct,
  ratio,
  wire,
  unit,
} from './analysisFormat'
import { useAnalysisI18n } from './analysisI18n'
import { worst } from './timingModel'
import AnalysisEmptyState from './AnalysisEmptyState.vue'
import AnalysisKpiStrip from './AnalysisKpiStrip.vue'
const props = defineProps<OverviewProps>()
const emit = defineEmits<OverviewEvents>()
const { t, label, locale } = useAnalysisI18n()
const compare = ref(false)
watch(
  () => props.comparison?.baselineWorkspaceName,
  () => (compare.value = false),
)
const ext = computed(() => props.comparison?.qorSnapshotExtension)
const blockers = computed(() =>
  buildClosureBlockers(
    props.snapshot,
    props.comparison,
    props.specMetrics,
    props.findings,
    locale.value,
  ),
)
const tones = computed(() =>
  computeAnalysisTabTones(props.snapshot, props.comparison, props.findings),
)
const interim = computed(
  () =>
    ext.value?.feasibility.status === 'NOT_VERIFIED' ||
    (props.comparison?.score == null && ext.value?.interimScore != null),
)
const signoffDone = computed(() => {
  if (ext.value?.feasibility.status === 'NOT_VERIFIED') return false
  const steps = props.steps.filter((step) =>
    ['verification', 'delivery'].includes(engineeringStage(step.id)),
  )
  return (
    steps.some((step) => step.state === 'succeeded') &&
    steps.every((step) => ['succeeded', 'skipped'].includes(step.state))
  )
})
const verdict = computed(() => {
  const failures = blockers.value.filter((row) => row.severity !== 'warn').length
  if (failures) return { tone: 'bad', text: t('blocked') + ' (' + failures + ')' }
  if (blockers.value.length) return { tone: 'warn', text: t('warn') }
  if (!props.loading && ext.value?.feasibility.status === 'PASS')
    return { tone: 'good', text: t('pass') }
  return { tone: 'neutral', text: t('unverified') }
})
const destinations: RedesignedAnalysisTab[] = [
  'timing',
  'timing',
  'physical',
  'power',
  'physical',
  'verification',
]
const items = computed<AnalysisKpi[]>(() => {
  const { timing, physical, verification: v, power } = props.snapshot ?? {}
  const spec = props.specMetrics
  const w = physical?.wirelength
  const p = power?.power
  const gates = v ? gateTones(v) : null
  const emir = power?.emir
  const emTone: AnalysisTone = !emir?.available
    ? 'neutral'
    : (emir.emViolationCount ?? emir.emSummary?.violations ?? 0) > 0
      ? 'bad'
      : buildPowerInsights(power).some((i) => i.layoutStep === 'emir')
        ? 'warn'
        : emir.emViolationCount === 0
          ? 'good'
          : 'neutral'
  return [
    {
      label: t('frequency'),
      value: mhz(timing?.minimumFrequencyMhz ?? spec?.frequencyMhz),
      detail: [
        t('target') + ' ' + mhz(timing?.targetFrequencyMhz),
        timing?.minimumFrequencyCorner,
      ]
        .filter(Boolean)
        .join(' · '),
      tone: blockers.value.some((b) => b.id === 'frequency') ? 'bad' : 'neutral',
    },
    {
      label: t('timingDrv'),
      value:
        ns((timing && worst(timing, 'setup')?.setup.wnsNs) ?? spec?.setupWnsNs) +
        ' / ' +
        ns((timing && worst(timing, 'hold')?.hold.wnsNs) ?? spec?.holdWnsNs),
      detail:
        t('setup') +
        ' / ' +
        t('hold') +
        ' WNS · ' +
        t('transition') +
        ' / ' +
        t('capacitance') +
        ' ' +
        num(timing?.drv.maxTransitionViolations) +
        ' / ' +
        num(timing?.drv.maxCapacitanceViolations),
      tone: tones.value.timing,
    },
    {
      label: t('utilArea'),
      value: pct(physical?.area.coreUtilizationPct),
      detail:
        t('sizes') +
        ' · ' +
        area(physical?.area.dieAreaUm2 ?? spec?.dieAreaUm2) +
        ' / ' +
        area(physical?.area.coreAreaUm2),
    },
    {
      label: t('totalPower'),
      value: p?.totalUw != null ? mw(p.totalUw) : unit(spec?.powerMw, 'mW'),
      detail:
        t('dynamic') +
        ' ' +
        pct(p?.dynamicPct) +
        ' · ' +
        t('leakage') +
        ' ' +
        pct(p?.leakagePct),
      tone: tones.value.power,
    },
    {
      label: t('quality'),
      value: wire(w?.routedTotalUm),
      detail:
        t('detour') +
        ' ' +
        ratio(w?.detourRatio) +
        ' · ' +
        t('vias') +
        ' ' +
        num(w?.totalVias),
      tone: tones.value.physical,
    },
    {
      label: t('gates'),
      value: '',
      tone: tones.value.verification,
      dots: [
        ...(['drc', 'lvs', 'antenna', 'lec'] as const).map((key) => ({
          label: t(key),
          tone: gates?.[key] ?? ('neutral' as const),
        })),
        { label: t('emir'), tone: emTone },
      ],
    },
  ]
})
const stages = [
  ['synthesis', 'Synth', 'LEC'],
  ['floorplan', 'Floor'],
  ['placement', 'Place'],
  ['cts', 'CTS', 'Legal', 'Timing Opt'],
  ['routing', 'Route', 'Filler'],
  ['signoff'],
] as const
const groups = computed(() =>
  stages
    .map(([key], index) => ({
      key,
      rows:
        props.comparison?.metrics.filter((m) => {
          const i = stages.findIndex(([, ...ids]) => ids.some((id) => id === m.step))
          return (i < 0 ? stages.length - 1 : i) === index
        }) ?? [],
    }))
    .filter((group) => group.rows.length),
)
const available = computed(() => {
  const s = props.snapshot
  return !!(
    groups.value.length ||
    blockers.value.length ||
    s?.timing?.available ||
    s?.timing?.cts.available ||
    s?.physical?.available ||
    (s?.verification && Object.values(s.verification).some((v) => v.available)) ||
    (s?.power && Object.values(s.power).some((v) => v.available)) ||
    props.comparison?.score != null ||
    ext.value?.interimScore != null ||
    (props.specMetrics && Object.values(props.specMetrics).some((v) => v != null))
  )
})
</script>
<template>
  <div class="ea-view">
    <AnalysisEmptyState
      v-if="!available"
      :loading="loading"
      :step="t('synthesis') + ' → ' + t('signoff')"
      @go-flow="emit('go-flow')"
    />
    <template v-else>
      <header class="ea-toolbar">
        <h3>{{ comparison?.workspaceName || basename(snapshot?.workspacePath) }}</h3>
        <div class="ea-row">
          <span class="ea-pill"
            >{{ t(interim ? 'interim' : 'qor') }} ·
            {{
              num(
                interim ? (ext?.interimScore ?? comparison?.score) : comparison?.score,
                2,
              )
            }}</span
          >
          <span class="ea-pill" :data-tone="verdict.tone"
            >{{ t('gate') }} · {{ verdict.text }}</span
          >
        </div>
      </header>
      <AnalysisKpiStrip
        :items="items"
        interactive
        @select="emit('navigate-tab', destinations[$event])"
      />
      <section class="ea-card">
        <h3>{{ t('blockers') }} · {{ blockers.length }}</h3>
        <div v-if="blockers.length" class="ea-stack ea-queue">
          <div
            v-for="row in blockers"
            :key="row.id"
            class="ea-toolbar ea-note"
            :data-tone="row.severity === 'warn' ? 'warn' : 'bad'"
          >
            <div class="ea-row">
              <span class="ea-pill">{{ t(row.severity) }}</span
              ><strong>{{ row.title }}</strong
              ><span class="ea-muted">{{ row.detail }}</span>
            </div>
            <div class="ea-row">
              <button
                type="button"
                class="ea-link"
                @click="emit('navigate-tab', row.domainTab)"
              >
                {{ t('analyze') }}
              </button>
              <button
                v-if="row.paramStep"
                type="button"
                class="ea-btn"
                @click="emit('open-params-step', row.paramStep)"
              >
                {{ t('params') }}
              </button>
              <button
                v-if="row.layoutStep"
                type="button"
                class="ea-btn"
                @click="emit('open-layout', row.layoutStep)"
              >
                {{ t('layout') }}
              </button>
            </div>
          </div>
        </div>
        <div
          v-else
          class="ea-note ea-value"
          :data-tone="signoffDone && !loading ? 'good' : 'neutral'"
        >
          {{ t(loading ? 'loading' : signoffDone ? 'clear' : 'pending') }}
        </div>
      </section>
      <section class="ea-card">
        <header class="ea-toolbar">
          <h3>{{ t('milestones') }}</h3>
          <label
            ><input
              v-model="compare"
              type="checkbox"
              :disabled="!comparison?.baselineWorkspaceName"
            />
            {{ t('baseline') }}</label
          >
        </header>
        <div v-if="groups.length" class="ea-scroll">
          <table>
            <thead>
              <tr>
                <th>{{ t('stage') }}</th>
                <th class="ea-left">{{ t('metric') }}</th>
                <th>{{ t('currentValue') }}</th>
                <template v-if="compare"
                  ><th>{{ comparison?.baselineWorkspaceName }}</th>
                  <th>Δ</th>
                  <th>Δ %</th></template
                >
              </tr>
            </thead>
            <tbody v-for="group in groups" :key="group.key">
              <tr v-for="(m, i) in group.rows" :key="m.step + m.metricName">
                <td v-if="!i" :rowspan="group.rows.length">
                  <span class="ea-pill">{{ t(group.key) }}</span>
                </td>
                <td class="ea-left">
                  {{ label(m.step) }} · {{ label(m.metricName, m.displayName) }}
                </td>
                <td>{{ unit(m.currentValue, m.unit ?? '') }}</td>
                <template v-if="compare"
                  ><td>{{ unit(m.baselineValue, m.unit ?? '') }}</td>
                  <td>{{ num(m.absoluteDelta) }}</td>
                  <td
                    class="ea-value"
                    :data-tone="
                      m.state === 'improvement'
                        ? 'good'
                        : m.state === 'regression'
                          ? 'bad'
                          : 'neutral'
                    "
                  >
                    {{ pct(m.relativeDeltaPct) }}
                  </td></template
                >
              </tr>
            </tbody>
          </table>
        </div>
        <span v-else class="ea-muted">{{ t('pending') }}</span>
      </section>
    </template>
  </div>
</template>
