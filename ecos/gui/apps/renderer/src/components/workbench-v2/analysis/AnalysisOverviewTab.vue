<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { computed, ref, watch } from 'vue'
import { ICS55_AUTO_CORE_UTIL_FLOOR, isProtectedWorkspaceParameter } from '@ecos/ai-core'
import type { EccQorSnapshotPrescription } from '@ecos-studio/shared'
import { useTuningEligibility } from '@/composables/useTuningEligibility'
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
  ratioOrPct,
  pct,
  ratio,
  wire,
  unit,
} from './analysisFormat'
import { useAnalysisI18n } from './analysisI18n'
import { worst } from './timingModel'
import {
  formatBottleneckClass,
  formatParamPatchEntries,
  formatRootCauseTitle,
} from '@/views/project-management/diagnosisFormat'
import PrescriptionPreview from './PrescriptionPreview.vue'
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
const pathType = computed(() => {
  const type = ext.value?.criticalPathAnatomy?.analysisType
  return type && /^(hold|min)$/i.test(type)
    ? 'Hold'
    : type && /^(setup|max)$/i.test(type)
      ? 'Setup'
      : type
})
const allowed = useTuningEligibility(() =>
  Boolean(ext.value?.prescriptions?.some((item) => item.paramPatch)),
)
// A copied command would apply the entire historical patch. Do not offer a
// partial or stale command when any of its settings fails the current checks.
function canPreview(item: EccQorSnapshotPrescription) {
  const patch = Object.entries(item.paramPatch)
  const metrics = props.specMetrics
  const fixed = metrics && 'fixedOutline' in metrics && metrics.fixedOutline === true
  return (
    patch.length > 0 &&
    patch.every(([key, value]) => {
      const name = key
        .slice(key.lastIndexOf(':') + 1)
        .trim()
        .toLowerCase()
      const literal = Array.isArray(value) ? JSON.stringify(value) : String(value)
      if (!allowed.value(key) || isProtectedWorkspaceParameter(name, literal))
        return false
      if (fixed && name.startsWith('floorplan.')) return false
      if (
        name !== 'floorplan.core_util' &&
        name !== 'floorplan.die_builder.die_util.utilization'
      )
        return true
      const ratio = typeof value === 'string' ? Number(value) : value
      return (
        typeof ratio === 'number' && ratio >= ICS55_AUTO_CORE_UTIL_FLOOR && ratio <= 1
      )
    })
  )
}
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
  const failures = blockers.value.filter(
    (row) => row.severity === 'fail' || row.severity === 'blocked',
  ).length
  const feasibilityVerdict = ext.value?.feasibility.verdict
  if (failures) {
    if (feasibilityVerdict === 'TIMING_FAIL') {
      return { tone: 'warn', text: t('timingFail') + ' (' + failures + ')' }
    }
    if (feasibilityVerdict === 'PHYSICAL_FAIL') {
      return { tone: 'bad', text: t('physicalFail') + ' (' + failures + ')' }
    }
    return { tone: 'bad', text: t('blocked') + ' (' + failures + ')' }
  }
  if (blockers.value.length) return { tone: 'warn', text: t('warn') }
  if (!props.loading && ext.value?.feasibility.status === 'PASS')
    return { tone: 'good', text: t('pass') }
  return { tone: 'neutral', text: t('unverified') }
})
const showQualityPotential = computed(
  () =>
    ext.value?.qualityPotentialScore != null &&
    (ext.value.feasibility.status === 'PHYSICAL_FAIL' ||
      props.comparison?.scalarStatus === 'FAIL'),
)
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
  const frequency = blockers.value.find((row) => row.id === 'frequency')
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
      tone: frequency ? (frequency.severity === 'warn' ? 'warn' : 'bad') : 'neutral',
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
      label: t('routingQuality'),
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
    ext.value?.prescriptions?.length ||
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
        <div>
          <h3>{{ comparison?.workspaceName || basename(snapshot?.workspacePath) }}</h3>
          <small v-if="ext?.feasibility.closureGap" class="ea-muted">
            {{ t('closureGap') }} · {{ ext.feasibility.closureGap }}
          </small>
        </div>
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
          <span v-if="showQualityPotential" class="ea-pill">
            {{ t('qualityPotential') }} · {{ num(ext?.qualityPotentialScore, 1) }}
          </span>
          <span class="ea-pill" :data-tone="verdict.tone"
            >{{ t('gate') }} · {{ verdict.text }}</span
          >
          <button
            v-if="comparison"
            type="button"
            class="ea-btn"
            :title="t('qorTuningNote')"
            @click="emit('navigate-tab', 'quality')"
          >
            {{ t('quality') }}
            <i class="ri-arrow-right-line" aria-hidden="true" />
          </button>
        </div>
      </header>
      <div
        v-if="ext?.preRouteEarlyWarning?.triggered"
        class="ea-note"
        data-tone="warn"
        role="status"
      >
        <div class="ea-toolbar">
          <div class="ea-row">
            <span class="ea-pill">{{ ext.preRouteEarlyWarning.severity }}</span>
            <strong>{{ t('earlyWarning') }}</strong>
            <span class="ea-muted">{{
              ext.preRouteEarlyWarning.reasons.join(' · ')
            }}</span>
          </div>
        </div>
        <div class="ea-muted">{{ t('preRouteAdvice') }}</div>
      </div>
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
      <section v-if="ext?.criticalPathAnatomy" class="ea-card">
        <header class="ea-toolbar">
          <h3>
            {{ t('criticalPath') }}
            <span class="ea-pill">{{ pathType }}</span>
          </h3>
          <div class="ea-row">
            <span class="ea-pill">{{
              formatBottleneckClass(ext.criticalPathAnatomy.bottleneckClass)
            }}</span>
            <span v-if="ext.criticalPathAnatomy.worstCorner" class="ea-muted">
              {{ ext.criticalPathAnatomy.worstCorner }}
            </span>
            <span v-if="ext.criticalPathAnatomy.slackNs != null" class="ea-muted">
              {{ ns(ext.criticalPathAnatomy.slackNs) }}
            </span>
          </div>
        </header>
        <div class="ea-stack">
          <div class="ea-row">
            <span
              >{{ t('logicLevels') }} · {{ ext.criticalPathAnatomy.logicLevels }}</span
            >
            <span class="ea-muted">
              {{ t('cellNetSplit') }} ·
              {{
                ratioOrPct(
                  ext.criticalPathAnatomy.cellDelayPct,
                  ext.criticalPathAnatomy.netDelayPct,
                )
              }}
            </span>
          </div>
          <small
            v-if="ext.criticalPathAnatomy.startPoint || ext.criticalPathAnatomy.endPoint"
            class="ea-muted"
          >
            {{ ext.criticalPathAnatomy.startPoint }} →
            {{ ext.criticalPathAnatomy.endPoint }}
          </small>
        </div>
      </section>
      <section v-if="ext?.prescriptions?.length" class="ea-card">
        <header class="ea-toolbar">
          <h3>{{ t('prescriptions') }} · {{ ext.prescriptions.length }}</h3>
          <span class="ea-pill">{{ t('qorReference') }}</span>
        </header>
        <p class="ea-muted">{{ t('qorTuningNote') }}</p>
        <div class="ea-stack ea-queue">
          <div
            v-for="item in ext.prescriptions"
            :key="`${item.priorityRank}-${item.rootCauseCode}-${item.title}`"
            class="ea-note ea-stack"
            data-tone="neutral"
          >
            <div class="ea-toolbar">
              <div class="ea-row">
                <span v-if="item.confidence" class="ea-pill">{{ item.confidence }}</span>
                <strong>{{ item.title }}</strong>
                <span class="ea-muted">{{
                  formatRootCauseTitle(item.rootCauseCode)
                }}</span>
              </div>
              <span v-if="item.rerunFromStep" class="ea-muted">
                {{ t('rerunFrom') }} · {{ stepTitleFor(item.rerunFromStep) }}
              </span>
            </div>
            <div class="ea-muted">{{ item.summary }}</div>
            <div
              v-if="formatParamPatchEntries(item.paramPatch, allowed).length"
              class="ea-row"
            >
              <code
                v-for="entry in formatParamPatchEntries(item.paramPatch, allowed)"
                :key="entry"
                class="ea-pill"
                >{{ entry }}</code
              >
            </div>
            <PrescriptionPreview
              v-if="canPreview(item)"
              :item="item"
              @open="emit('open-params-step', $event)"
            />
            <small v-if="item.expectedImpact" class="ea-muted">
              {{ t('expectedImpact') }} · {{ item.expectedImpact }}
            </small>
            <small v-if="item.guardrails.length" class="ea-muted">
              {{ t('guardrails') }} · {{ item.guardrails.join(' · ') }}
            </small>
          </div>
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
