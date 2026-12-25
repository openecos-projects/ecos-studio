<template>
  <section class="dash-qphys" :aria-label="ui('QoR Snapshot')">
    <header class="dash-section-head">
      <span
        >{{ ui('QoR record breakdown')
        }}<span v-if="workspaceName"> · {{ workspaceName }}</span></span
      >
      <small :class="dashboardToneClass(insights.scoreTone)">{{ headerNote }}</small>
    </header>
    <div
      v-if="verdictBadge || insights.feasibility?.closureGap"
      class="dash-qor-verdict-row"
    >
      <span
        v-if="verdictBadge"
        class="dash-verdict-badge"
        :class="verdictBadge.className"
      >
        {{ verdictBadge.label }}
      </span>
      <small v-if="insights.feasibility?.closureGap" class="dash-closure-gap">
        {{ insights.feasibility.closureGap }}
      </small>
    </div>
    <small
      v-if="insights.score == null && insights.interimScore != null"
      class="tone-neutral"
    >
      Interim {{ formatScore(insights.interimScore) }} {{ ui('(unverified)') }}
    </small>
    <small v-if="showQualityPotential" class="dash-qor-potential tone-neutral">
      {{ ui('Quality potential') }}
      {{ formatScore(insights.qualityPotentialScore ?? null)
      }}<template v-if="insights.qualityPotentialStatus">
        · {{ localizedStatus(insights.qualityPotentialStatus) }}</template
      >
      {{ ui('(blocked)') }}
    </small>
    <div
      v-if="insights.preRouteEarlyWarning?.triggered"
      class="dash-early-warning is-watch"
      role="status"
    >
      <div class="dash-early-warning-head">
        <strong
          >{{ t('earlyWarning') }} · {{ insights.preRouteEarlyWarning.severity }}</strong
        >
      </div>
      <p v-if="insights.preRouteEarlyWarning.reasons.length">
        {{ insights.preRouteEarlyWarning.reasons.join(' · ') }}
      </p>
      <p class="dash-early-warning-action">{{ t('preRouteAdvice') }}</p>
    </div>
    <div v-if="insights.dimensions.length > 0" class="dash-qphys-list">
      <div
        v-for="dimension in insights.dimensions"
        :key="dimension.key"
        class="dash-qphys-row"
        :title="dimension.hint"
      >
        <span class="dash-qphys-label">{{ dimension.label }}</span>
        <span
          class="dash-qphys-bar"
          role="img"
          :aria-label="
            dimension.percent === null
              ? dimension.label + ' ' + dimension.display
              : dimension.label + ' ' + dimension.display + ' of 100'
          "
        >
          <i
            :class="dashboardToneClass(dimension.tone)"
            :style="{ width: (dimension.percent ?? 0) + '%' }"
          ></i>
        </span>
        <strong class="dash-qphys-value">{{ dimension.display }}</strong>
        <small class="dash-qphys-state">{{ dimension.state }}</small>
      </div>
    </div>
    <p v-else class="dash-qphys-empty">
      {{
        insights.status === 'unavailable'
          ? ui('QoR Snapshot unavailable')
          : ui('No QoR dimensions available')
      }}
    </p>
    <div v-if="insights.criticalPathAnatomy" class="dash-critical-path">
      <div class="dash-critical-path-head">
        <strong>{{ ui('Critical path anatomy') }}</strong>
        <span class="dash-anatomy-badge">
          {{ formatBottleneckClass(insights.criticalPathAnatomy.bottleneckClass) }}
        </span>
        <small v-if="insights.criticalPathAnatomy.worstCorner">
          {{ insights.criticalPathAnatomy.worstCorner }}
        </small>
        <small v-if="insights.criticalPathAnatomy.slackNs !== null">
          {{ ui('Slack') }} {{ insights.criticalPathAnatomy.slackNs.toFixed(3) }} ns
        </small>
      </div>
      <p class="dash-critical-path-stats">
        {{ insights.criticalPathAnatomy.logicLevels }} {{ ui('levels ·') }}
        {{ insights.criticalPathAnatomy.bufferCount }} {{ ui('buffers · Cell') }}
        {{ formatPercent(insights.criticalPathAnatomy.cellDelayPct) }} {{ ui('/ Net') }}
        {{ formatPercent(insights.criticalPathAnatomy.netDelayPct) }}
      </p>
      <p
        v-if="
          insights.criticalPathAnatomy.startPoint || insights.criticalPathAnatomy.endPoint
        "
        class="dash-critical-path-endpoints"
      >
        {{ insights.criticalPathAnatomy.startPoint }} →
        {{ insights.criticalPathAnatomy.endPoint }}
      </p>
    </div>
    <div v-if="insights.prescriptions?.length" class="dash-prescriptions">
      <strong class="dash-subsection-label">
        {{ t('prescriptions') }} · {{ t('qorReference') }}
      </strong>
      <p>{{ t('qorTuningNote') }}</p>
      <details
        v-for="item in insights.prescriptions"
        :key="`${item.priorityRank}-${item.rootCauseCode}-${item.title}`"
      >
        <summary>
          {{ item.title }}
          <small class="tone-neutral">
            {{ formatRootCauseTitle(item.rootCauseCode) }} · {{ item.confidence }}
          </small>
        </summary>
        <p>{{ item.summary }}</p>
        <p v-if="item.rerunFromStep" class="dash-prescription-meta">
          {{ t('rerunFrom') }} · <code>{{ stepTitleFor(item.rerunFromStep) }}</code>
        </p>
        <div
          v-if="formatParamPatchEntries(item.paramPatch, allowed).length"
          class="dash-patch-list"
        >
          <code
            v-for="entry in formatParamPatchEntries(item.paramPatch, allowed)"
            :key="entry"
            class="dash-patch-chip"
            >{{ entry }}</code
          >
        </div>
        <p v-if="item.expectedImpact" class="dash-prescription-impact">
          {{ t('expectedImpact') }} · {{ item.expectedImpact }}
        </p>
        <p v-if="item.guardrails.length" class="dash-prescription-guardrails">
          {{ t('guardrails') }} · {{ item.guardrails.join(' · ') }}
        </p>
      </details>
    </div>
    <div v-if="insights.diagnoses.length > 0" class="dash-diagnoses">
      <details v-for="diagnosis in insights.diagnoses" :key="diagnosis.id">
        <summary>
          {{
            diagnosis.rootCauseCode
              ? formatRootCauseTitle(diagnosis.rootCauseCode)
              : formatDiagnosisTitle(diagnosis.id)
          }}
          <small :class="dashboardToneClass(diagnosis.tone)">
            <template v-if="diagnosis.priorityTier != null"
              >P{{ diagnosis.priorityTier }} · </template
            >{{ diagnosis.state }} · {{ diagnosis.confidence }}
          </small>
        </summary>

        <p v-if="diagnosis.severity !== null">
          {{ ui('Severity') }} {{ diagnosis.severity.toFixed(2) }}
        </p>
        <p v-if="diagnosis.evidence.length" class="dash-diagnosis-evidence">
          Evidence: {{ diagnosis.evidence.join(', ') }}
        </p>
        <template v-if="diagnosis.interventionDetails?.length">
          <div
            v-for="detail in diagnosis.interventionDetails"
            :key="detail.hypothesis"
            class="dash-diagnosis-hypothesis"
          >
            <p>{{ detail.hypothesis }}</p>
            <small v-if="detail.rerunFromStep">
              {{ t('rerunFrom') }} · {{ stepTitleFor(detail.rerunFromStep) }}
            </small>
            <div
              v-if="formatParamPatchEntries(detail.paramPatch, allowed).length"
              class="dash-patch-list"
            >
              <code
                v-for="entry in formatParamPatchEntries(detail.paramPatch, allowed)"
                :key="entry"
                class="dash-patch-chip"
                >{{ entry }}</code
              >
            </div>
          </div>
        </template>
        <template v-else>
          <p
            v-for="intervention in diagnosis.interventions"
            :key="intervention"
            class="dash-diagnosis-hypothesis"
          >
            {{ intervention }}
          </p>
        </template>
        <p v-if="diagnosis.validationRequired" class="dash-diagnosis-validation">
          Validate: {{ diagnosis.validationRequired }}
        </p>
      </details>
    </div>
    <details
      v-if="insights.evidence || insights.feasibility || insights.power"
      class="dash-qor-facts-disclosure"
    >
      <summary>{{ ui('Record details') }}</summary>
      <dl class="dash-qor-facts">
        <div v-if="insights.evidence">
          <dt>{{ ui('Evidence') }}</dt>
          <dd>
            {{ insights.evidence.state }} · {{ formatIndex(insights.evidence.index) }}
            <small>
              {{ ui('Integrity') }} {{ formatRatio(insights.evidence.integrity) }}
              {{ ui('· Coverage') }} {{ formatRatio(insights.evidence.coverage) }}
              {{ ui('· Consistency') }}
              {{ formatRatio(insights.evidence.consistency) }}
            </small>
          </dd>
        </div>
        <div v-if="insights.feasibility">
          <dt>Feasibility</dt>
          <dd>
            {{
              localizedStatus(insights.feasibility.verdict ?? insights.feasibility.status)
            }}
            <small
              v-if="
                insights.feasibility.failureDomain &&
                insights.feasibility.failureDomain !== 'none'
              "
            >
              {{ formatFailureDomain(insights.feasibility.failureDomain) }}
            </small>
          </dd>
          <ul v-if="insights.feasibility.gates.length" class="dash-qor-gates">
            <li v-for="gate in insights.feasibility.gates" :key="gate.id">
              <span>{{ formatGateTitle(gate.id) }}</span>
              <small>{{ localizedStatus(gate.state) }}</small>
            </li>
          </ul>
        </div>
        <div v-if="insights.power">
          <dt>{{ ui('Power') }}</dt>
          <dd>
            {{ formatPower(insights.power.totalUw, insights.power.budgetUw) }}
            <small v-if="powerAdvisoryNote">{{ powerAdvisoryNote }}</small>
          </dd>
        </div>
      </dl>
    </details>
  </section>
</template>

<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { ui } from '@/i18n/messages'

import { localizedStatus } from '@/i18n/statusLabel'
import { useTuningEligibility } from '@/composables/useTuningEligibility'
import { useAnalysisI18n } from '@/components/workbench-v2/analysis/analysisI18n'
import { computed } from 'vue'
import type { DashboardQorInsights } from './projectDashboard'
import {
  formatBottleneckClass,
  formatDiagnosisTitle,
  formatFailureDomain,
  formatGateTitle,
  formatParamPatchEntries,
  formatRootCauseTitle,
} from './diagnosisFormat'
import { dashboardToneClass, formatScore } from './projectDashboard'

const { t } = useAnalysisI18n()
const props = defineProps<{
  workspaceName?: string
  insights: DashboardQorInsights
}>()
const allowed = useTuningEligibility(() =>
  Boolean(
    props.insights.prescriptions?.some((item) => item.paramPatch) ||
    props.insights.diagnoses.some((item) =>
      item.interventionDetails?.some((detail) => detail.paramPatch),
    ),
  ),
)

const headerNote = computed(() => {
  const { insights } = props
  if (insights.status !== 'available') return 'QoR'
  if (insights.scalarStatus === 'NOT_RATED' || insights.score === null) {
    return 'NR · QoR'
  }
  return `${formatScore(insights.score)} · ${localizedStatus(insights.scalarStatus)} · QoR`
})

const verdictBadge = computed(() => {
  const verdict = props.insights.feasibility?.verdict
  if (!verdict || verdict === 'PASS') return null
  if (verdict === 'TIMING_FAIL') {
    return { label: localizedStatus('TIMING_FAIL'), className: 'is-timing-fail' }
  }
  if (verdict === 'PHYSICAL_FAIL') {
    return { label: localizedStatus('PHYSICAL_FAIL'), className: 'is-physical-fail' }
  }
  return { label: localizedStatus(verdict), className: 'is-neutral' }
})

const showQualityPotential = computed(
  () =>
    props.insights.qualityPotentialScore != null &&
    (props.insights.feasibility?.status === 'PHYSICAL_FAIL' ||
      props.insights.scalarStatus === 'FAIL'),
)

const powerAdvisoryNote = computed(() => {
  const power = props.insights.power
  if (!power) return ''
  const parts: string[] = []
  if (power.normalizedUwPerMhzKgate != null) {
    parts.push(`${power.normalizedUwPerMhzKgate.toFixed(2)} µW/MHz/kgate`)
  }
  if (power.advisoryBand && power.advisoryBand !== 'UNKNOWN') {
    parts.push(power.advisoryBand)
  }
  return parts.join(' · ')
})

function formatIndex(value: number | null): string {
  return value === null ? 'NR' : value.toFixed(1) + '/100'
}

function formatRatio(value: number | null): string {
  return value === null ? 'NR' : Math.round(value * 100) + '%'
}

function formatPercent(value: number | null): string {
  return value === null ? 'NR' : Math.round(value) + '%'
}

function formatPower(totalUw: number | null, budgetUw: number | null): string {
  const total = totalUw === null ? 'NR' : totalUw.toFixed(1) + ' µW'
  const budget =
    budgetUw === null ? 'no budget declared' : budgetUw.toFixed(1) + ' µW budget'
  return total + ' · ' + budget
}
</script>

<style scoped>
.dash-qphys {
  display: flex;
  min-width: 0;
  flex-direction: column;
  border: 1px solid color-mix(in srgb, var(--border-color) 82%, transparent);
  border-radius: 8px;
  padding: 16px 18px 14px;
  background: var(--bg-primary);
}

.dash-section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}

.dash-section-head span {
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 750;
}

.dash-section-head small {
  min-width: 0;
  overflow: hidden;
  color: var(--text-secondary);
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dash-qor-verdict-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}

.dash-verdict-badge {
  display: inline-flex;
  align-items: center;
  border-radius: 4px;
  padding: 2px 7px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.01em;
}

.dash-verdict-badge.is-timing-fail {
  background: color-mix(in srgb, var(--warn-color) 18%, transparent);
  color: var(--warn-color);
}

.dash-verdict-badge.is-physical-fail {
  background: color-mix(in srgb, var(--danger-color) 18%, transparent);
  color: var(--danger-color);
}

.dash-verdict-badge.is-neutral {
  background: color-mix(in srgb, var(--border-color) 50%, transparent);
  color: var(--text-secondary);
}

.dash-closure-gap {
  color: var(--text-secondary);
  font-size: 11px;
}

.dash-qor-potential {
  margin-top: 4px;
  font-size: 11px;
}

.dash-early-warning {
  margin-top: 10px;
  border-radius: 6px;
  border: 1px solid color-mix(in srgb, var(--warn-color) 45%, transparent);
  background: color-mix(in srgb, var(--warn-color) 10%, transparent);
  padding: 8px 10px;
  font-size: 11px;
}

.dash-early-warning-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 6px;
}

.dash-early-warning-head strong {
  color: var(--warn-color);
}

.dash-early-warning p {
  margin: 4px 0 0;
  color: var(--text-secondary);
}

.dash-early-warning-action {
  color: var(--text-primary);
}

.dash-critical-path {
  margin-top: 12px;
  border-top: 1px solid color-mix(in srgb, var(--border-color) 72%, transparent);
  padding-top: 8px;
  font-size: 11px;
}

.dash-critical-path-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.dash-critical-path-head strong {
  color: var(--text-primary);
  font-size: 12px;
}

.dash-anatomy-badge {
  border-radius: 4px;
  background: color-mix(
    in srgb,
    var(--accent-color, var(--border-color)) 14%,
    transparent
  );
  padding: 1px 6px;
  color: var(--text-primary);
  font-size: 10px;
  font-weight: 700;
}

.dash-critical-path-stats,
.dash-critical-path-endpoints {
  margin: 4px 0 0;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}

.dash-critical-path-endpoints {
  font-family: var(--font-mono, monospace);
  font-size: 10px;
}

.dash-subsection-label {
  display: block;
  color: var(--text-secondary);
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
}

.dash-prescriptions {
  display: grid;
  gap: 6px;
  margin-top: 12px;
  border-top: 1px solid color-mix(in srgb, var(--border-color) 72%, transparent);
  padding-top: 8px;
}

.dash-prescriptions details {
  border-top: 1px solid color-mix(in srgb, var(--border-color) 55%, transparent);
  padding-top: 6px;
}

.dash-prescriptions summary {
  cursor: pointer;
  font-size: 12px;
  font-weight: 700;
}

.dash-prescriptions summary small {
  margin-left: 6px;
  font-size: 11px;
  font-weight: 500;
}

.dash-prescriptions p {
  margin: 5px 0 0;
  color: var(--text-secondary);
  font-size: 11px;
}

.dash-patch-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 5px;
}

.dash-patch-chip {
  border-radius: 4px;
  background: color-mix(in srgb, var(--border-color) 45%, transparent);
  padding: 1px 5px;
  color: var(--text-primary);
  font-size: 10px;
}

.tone-good {
  color: var(--success-color);
}

.tone-warn {
  color: var(--warn-color);
}

.tone-bad {
  color: var(--danger-color);
}

.tone-neutral {
  color: var(--text-secondary);
}

.dash-qphys-list {
  display: grid;
  gap: 13px;
}

.dash-qphys-row {
  display: grid;
  grid-template-columns: minmax(150px, 0.35fr) minmax(120px, 1.8fr) 68px minmax(
      100px,
      0.35fr
    );
  align-items: center;
  gap: 12px;
  min-height: 30px;
}

.dash-qphys-label,
.dash-qphys-value {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dash-qphys-label {
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 700;
}

.dash-qphys-value {
  color: var(--text-primary);
  font-size: 14px;
  text-align: right;
}

.dash-qphys-state {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1.15;
  text-align: right;
  text-transform: uppercase;
}

.dash-qphys-bar {
  display: block;
  height: 7px;
  overflow: hidden;
  border-radius: 3px;
  background: color-mix(in srgb, var(--border-color) 70%, transparent);
}

.dash-qphys-bar i {
  display: block;
  height: 100%;
  min-width: 2px;
  border-radius: inherit;
  background: var(--text-secondary);
}

.dash-qphys-bar i.tone-good {
  background: var(--success-color);
}

.dash-qphys-bar i.tone-warn {
  background: var(--warn-color);
}

.dash-qphys-bar i.tone-bad {
  background: var(--danger-color);
}

.dash-qphys-empty {
  margin: 0;
  color: var(--text-secondary);
  font-size: 12px;
}

.dash-qor-facts {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin: 8px 0 0;
  padding-top: 0;
}

.dash-qor-facts-disclosure {
  order: 1;
  margin-top: 12px;
  border-top: 1px solid color-mix(in srgb, var(--border-color) 72%, transparent);
  padding-top: 8px;
}

.dash-qor-facts-disclosure summary {
  cursor: pointer;
  color: var(--text-secondary);
  font-size: 10px;
  font-weight: 700;
  list-style-position: inside;
}

.dash-qor-facts-disclosure[open] summary {
  color: var(--text-primary);
}

.dash-qor-facts div {
  min-width: 0;
}

.dash-qor-facts dt,
.dash-qor-facts dd {
  margin: 0;
}

.dash-qor-gates {
  display: grid;
  gap: 3px;
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
  color: var(--text-secondary);
  font-size: 10px;
}

.dash-qor-gates li {
  display: flex;
  justify-content: space-between;
  gap: 6px;
}

.dash-qor-facts dt {
  color: var(--text-secondary);
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
}

.dash-qor-facts dd {
  margin-top: 4px;
  color: var(--text-primary);
  font-size: 11px;
  overflow-wrap: anywhere;
}

.dash-qor-facts dd small {
  display: block;
  margin-top: 3px;
  color: var(--text-secondary);
  font-size: 10px;
}

.dash-qor-gates span {
  min-width: 0;
  overflow-wrap: anywhere;
}

.dash-diagnoses {
  order: 2;
  display: grid;
  gap: 6px;
  margin-top: auto;
  padding-top: 14px;
}

.dash-diagnoses details {
  border-top: 1px solid color-mix(in srgb, var(--border-color) 72%, transparent);
  padding-top: 7px;
}

.dash-diagnoses summary {
  cursor: pointer;
  font-size: 12px;
  font-weight: 700;
}

.dash-diagnoses summary small {
  margin-left: 6px;
  font-size: 11px;
  font-weight: 500;
}

.dash-diagnoses p {
  margin: 6px 0 0;
  color: var(--text-secondary);
  font-size: 11px;
}

.dash-diagnosis-hypothesis {
  padding-left: 10px;
}

@media (max-width: 700px) {
  .dash-qor-facts {
    grid-template-columns: 1fr;
  }

  .dash-qphys-row {
    grid-template-columns: minmax(76px, 0.8fr) minmax(70px, 1.2fr) 38px;
  }

  .dash-qphys-state {
    display: none;
  }
}
</style>
