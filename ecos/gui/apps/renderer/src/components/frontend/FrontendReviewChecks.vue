<template>
  <section
    class="review-checks"
    :class="{ individual: target }"
    :aria-label="t('frontendReviewChecks')"
  >
    <p v-if="running" role="status">
      {{ ui('Review in progress. Waiting for new results…') }}
    </p>
    <p v-else-if="!finished" role="status">
      {{ ui('Run RTL Review to see check results.') }}
    </p>
    <p v-else-if="loading" role="status">{{ ui('Reading ECC-FE check results…') }}</p>
    <template v-else>
      <header v-if="!target">
        <strong>{{ t('frontendReviewChecks') }}</strong>
        <span v-if="status" :class="{ warn: status !== 'clean' }">{{ status }}</span>
        <span v-if="!warning && props.state.toLowerCase() === 'success'" class="count">{{
          ui('{0} of {1} passed', passed, rows.length)
        }}</span>
        <span v-if="!warning && omitted" class="omitted">· {{ omitted }}</span>
        <button
          v-if="attention.length"
          type="button"
          :aria-pressed="focused"
          @click="focused = !focused"
        >
          <i aria-hidden="true" class="ri-filter-3-line"></i>
          {{
            focused
              ? ui('Show all checks')
              : ui('Needs attention · {0}', attention.length)
          }}
        </button>
      </header>
      <p v-if="warning" role="alert"><i class="ri-alert-line"></i> {{ warning }}</p>
      <aside v-for="issue in blockers" :key="issue.cause" class="blocker" role="note">
        <strong>
          <i class="ri-alert-line" aria-hidden="true"></i>
          {{ t('frontendReviewResolveFirst', { check: prerequisiteLabel(issue.cause) }) }}
        </strong>
        <div v-if="issue.reason" data-user-content>{{ issue.reason }}</div>
        <small>{{
          t('frontendReviewBlockedChecks', { checks: issue.affected.join(' · ') })
        }}</small>
      </aside>
      <template v-if="target === 'clockcross'">
        <header>
          <strong>{{
            section === 'cdc'
              ? ui('Clock domain crossings')
              : ui('Reset domain crossings')
          }}</strong>
        </header>
        <div class="domain-findings"><slot name="clockcross" /></div>
        <p class="muted">{{ ui('Combined ClockCross result for both domains') }}</p>
      </template>
      <details
        v-for="row in visibleRows"
        v-show="target || !focused || attention.includes(row)"
        :open="!!target"
        :key="row.id"
        :data-check="row.id"
        @toggle.self="revealCheck"
      >
        <summary>
          <span class="name"
            ><i aria-hidden="true" class="ri-arrow-right-s-line"></i
            >{{ ui(row.label) }}</span
          >
          <span class="outcome" :class="row.tone">
            <i aria-hidden="true" :class="row.icon"></i>{{ ui(row.labelStatus) }}
          </span>
          <span v-if="row.measure" class="readings" :title="row.note">
            <span v-for="item in row.measure.readings" :key="item.label"
              >{{ ui(item.label) }}
              <b :class="{ bad: item.negative }">{{ item.value }}</b></span
            >
            <span v-if="row.measure.activity">{{ row.measure.activity }}</span>
          </span>
          <span v-else class="explanation">
            <span class="reason" :title="row.reason || row.note">{{ ui(row.note) }}</span>
            <button
              v-if="row.focus"
              type="button"
              class="configure-check"
              :aria-label="ui('Configure {0}', ui(row.label))"
              @click.stop.prevent="emit('configure', row.focus)"
            >
              {{ row.focus === 'tools' ? ui('Tools') : ui('Set up') }}
              <i class="ri-arrow-right-line" aria-hidden="true"></i>
            </button>
          </span>
        </summary>
        <div class="evidence">
          <div v-if="row.measure?.parts" class="breakdown">
            <div class="track" aria-hidden="true">
              <span
                v-for="part in row.measure.parts"
                :key="part.label"
                :style="{ width: part.fraction * 100 + '%' }"
              ></span>
            </div>
            <div class="legend">
              <span v-for="part in row.measure.parts" :key="part.label"
                >{{ ui(part.label) }} <b>{{ part.value }}</b></span
              >
            </div>
          </div>
          <FrontendTimingCorners
            v-if="row.measure?.corners"
            :corners="row.measure.corners"
          />
          <div class="facts">
            <span
              >{{ ui('Tool status') }} <b>{{ row.native || 'Unknown' }}</b></span
            >
            <span v-for="item in row.facts" :key="item.label"
              >{{ ui(item.label) }} <b>{{ item.value }}</b></span
            >
          </div>
          <p v-if="row.guidance" class="guidance">{{ ui(row.guidance) }}</p>
          <p v-if="row.reason" class="full-reason" data-user-content>{{ row.reason }}</p>
          <slot v-if="target !== 'clockcross'" :name="row.id" />
          <details
            v-if="row.report"
            class="report"
            @toggle="toggleReport($event, row.id)"
          >
            <summary>{{ ui('View check report') }}</summary>
            <pre v-if="expanded.has(row.id)">{{
              JSON.stringify(row.report, null, 2)
            }}</pre>
          </details>
        </div>
      </details>
    </template>
  </section>
</template>

<script setup lang="ts">
import { useI18n } from '@/i18n'
const { t } = useI18n()
import { ui } from '@/i18n/messages'
import { computed, ref, watch } from 'vue'
import FrontendTimingCorners from './FrontendTimingCorners.vue'
import { record, text, reviewMeasurements } from './reviewMeasurements'
import { useReviewScope, type ReviewRun } from './useReviewScope'

import { reviewTarget } from './selectedReview'
import { checkOutcome, outcomes, reviewChecks } from './frontendSections'
import { reviewDependencies, type Prerequisite } from './reviewDependencies'

const props = defineProps<ReviewRun & { section?: string }>()
const target = computed(() => props.section && reviewTarget(props.section))
const emit = defineEmits<{ configure: [focus: string] }>()
const setupHints: Record<string, { note: string; focus: string }> = {
  rtl_buddy_cdc: {
    note: 'Advisory disabled · Enable with SDC',
    focus: 'review_rtl_buddy_cdc',
  },
  mapping: { note: 'Select a Liberty cell library', focus: 'review_liberty' },
  equivalence: { note: 'EQY disabled · Requires Liberty', focus: 'review_equivalence' },
  timing: { note: 'Timing disabled · Requires Liberty and SDC', focus: 'review_timing' },
  power: { note: 'Power disabled · Requires Liberty and SDC', focus: 'review_power' },
}

function setupHint(id: string, outcome: keyof typeof outcomes, reason: string) {
  if (outcome === 'not_requested') return setupHints[id]
  if (outcome === 'unavailable')
    return { note: 'Check tool availability', focus: 'tools' }
  if (outcome === 'skipped') {
    if (/missing SDC|requires review\.sdc/i.test(reason))
      return { note: 'Missing clock constraints (SDC)', focus: 'review_sdc' }
    return {
      note: reason || 'Check the prerequisites',
      focus: /liberty|mapping/i.test(reason) ? 'review_liberty' : 'default',
    }
  }
}

const fields = {
  gate: 'Gate',
  cells: 'Cells',
  wires: 'Wires',
  modules: 'Modules',
  unwaived_errors: 'Unwaived errors',
  constraint_status: 'Clock constraints',
  blackbox_instances: 'Black boxes',
  advisories: 'Advisories',
  area: 'Area',
  partition: 'Partition',
  total_w: 'Power (W)',
  missing_tool: 'Missing tool',
}
const focused = ref(false)

function revealCheck(event: Event) {
  const row = event.currentTarget as HTMLDetailsElement
  if (!row.open || target.value) return
  const panel = row.parentElement
  if (!panel) return
  const bounds = row.getBoundingClientRect()
  const viewport = panel.getBoundingClientRect()
  const notice = panel.querySelector<HTMLElement>('[role=alert]')
  if (bounds.bottom > viewport.bottom)
    panel.scrollTop += Math.min(
      bounds.top - viewport.top - (notice?.offsetHeight || 0),
      bounds.bottom - viewport.bottom,
    )
}
const expanded = ref(new Set<string>())
function toggleReport(event: Event, id: string) {
  if ((event.currentTarget as HTMLDetailsElement).open) expanded.value.add(id)
  else expanded.value.delete(id)
}
const { scope, warning, loading, finished } = useReviewScope(props)
const status = computed(() => text(scope.value?.status).replace(/_/g, ' '))
watch([() => props.report, () => props.state, () => props.running], () => {
  expanded.value.clear()
  focused.value = false
})

function reviewGuidance(
  id: string,
  outcome: keyof typeof outcomes,
  reason: string,
  missingTool: string,
) {
  if (outcome === 'unavailable')
    return ui(
      'Open Configure → Manage tools and verify the path to {0} before running Review again.',
      missingTool || ui('the required tool'),
    )
  if (outcome === 'timeout')
    return 'The check ran out of time. Inspect the last log entry for progress or a stalled tool before retrying.'
  if (outcome === 'skipped' && /missing SDC/i.test(reason))
    return 'Provide clock constraints in an SDC file and check the selected constraints in Configure.'
  if (
    (id === 'timing' || id === 'power') &&
    (outcome === 'failed' || outcome === 'partial')
  ) {
    if (/\.v\b.*syntax error/i.test(reason))
      return 'OpenSTA could not read the generated netlist. Check the reported line, mapping output and OpenSTA version.'
    if (/OpenSTA did not complete/i.test(reason))
      return 'OpenSTA stopped before producing a complete result. Inspect the log and verify the tool version, libraries and constraints.'
  }
  return ''
}

function prerequisiteLabel(id: Prerequisite) {
  return id === 'mapping' ? ui('Mapping & area') : t('frontendReviewYosysPrecheck')
}

function blockerNote(prerequisite: Prerequisite, cause: Prerequisite) {
  const check = prerequisiteLabel(prerequisite)
  return prerequisite === cause
    ? t('frontendReviewBlockedBy', { check })
    : t('frontendReviewBlockedChain', { check, cause: prerequisiteLabel(cause) })
}

const rows = computed(() => {
  const checks = record(scope.value?.checks)
  const snapshot = record(props.report)
  const dependency = reviewDependencies(scope.value)
  return reviewChecks.map(([id, label]) => {
    const check = record(checks?.[id])
    const native = text(check?.status)
    const outcome = checkOutcome(scope.value, id)
    const [labelStatus, tone, icon] = outcomes[outcome]
    const facts = Object.entries(fields).flatMap(([field, label]) => {
      const value = check?.[field]
      return typeof value === 'number' || text(value)
        ? [{ label, value: String(value) }]
        : []
    })
    const detail = record(snapshot?.[id])
    const report = detail && Object.keys(detail).length ? detail : check
    const reason = text(check?.reason)
    const blocker = dependency(id)
    const hint = blocker ? undefined : setupHint(id, outcome, reason)
    // OpenSTA prefixes the failing corner's explanation with its full Liberty path.
    const corner =
      id === 'timing' && Array.isArray(detail?.corners)
        ? detail.corners
            .map(record)
            .find(
              (item) =>
                text(item?.liberty) && reason === `${item?.liberty}: ${item?.reason}`,
            )
        : undefined
    const note =
      text(corner?.reason) ||
      (hint?.focus === 'review_sdc' ? hint.note : reason) ||
      hint?.note ||
      (outcome === 'partial' && check?.blackbox_instances
        ? ui('Black boxes {0}', check.blackbox_instances)
        : '') ||
      (outcome === 'not_requested'
        ? '—'
        : facts
            .slice(0, 2)
            .map((item) => ui(item.label) + ' ' + item.value)
            .join(' · ') ||
          native ||
          'No recorded result')
    return {
      id,
      label,
      measure:
        check &&
        ['passed', 'violations', 'partial'].includes(outcome) &&
        (id === 'timing' || !reason)
          ? reviewMeasurements(id, check, detail)
          : undefined,
      labelStatus,
      tone,
      icon,
      blocker,
      note: blocker ? blockerNote(blocker.prerequisite, blocker.cause) : note,
      focus: hint?.focus,
      guidance: reviewGuidance(id, outcome, reason, text(check?.missing_tool)),
      reason,
      facts,
      native,
      report,
      outcome,
    }
  })
})
const visibleRows = computed(() =>
  target.value ? rows.value.filter((row) => row.id === target.value) : rows.value,
)
const blockers = computed(() => {
  // Single-check snapshots already show their recorded blocker as an alert.
  if (props.snapshot?.warning && props.snapshot.selection.blocked_by) return []
  const issues = new Map<
    Prerequisite,
    { cause: Prerequisite; reason: string; affected: string[] }
  >()
  for (const { blocker, label, id } of rows.value) {
    if (
      !blocker ||
      (target.value && target.value !== id && target.value !== blocker.cause)
    )
      continue
    const issue = issues.get(blocker.cause)
    if (issue) issue.affected.push(ui(label))
    else issues.set(blocker.cause, { ...blocker, affected: [ui(label)] })
  }
  return [...issues.values()]
})
const attention = computed(() =>
  rows.value.filter((row) => row.outcome !== 'passed' && row.outcome !== 'not_requested'),
)
const omitted = computed(() =>
  ['skipped', 'not_requested']
    .flatMap((key) => {
      const n = rows.value.filter((row) => row.outcome === key).length
      return n ? [ui(key === 'skipped' ? '{0} skipped' : '{0} not requested', n)] : []
    })
    .join(' · '),
)
const passed = computed(() => rows.value.filter((row) => row.outcome === 'passed').length)
</script>

<style scoped>
.review-checks {
  container-type: inline-size;
  font-variant-numeric: tabular-nums;
  height: 100%;
  overflow: auto;
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  color: var(--text-primary);
  font-size: 12px;
  overflow-wrap: anywhere;
  line-height: 1.4;
}
header,
.facts,
.name,
.outcome {
  display: flex;
  align-items: center;
  gap: 7px;
}
header,
p {
  padding: 6px 12px;
  margin: 0;
}
header,
.evidence {
  background: var(--bg-secondary);
}
header span,
.reason,
.muted,
.facts {
  color: var(--text-secondary);
}
header {
  min-height: 36px;
  flex-wrap: wrap;
}
header button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font: inherit;
  font-weight: 550;
  border-radius: 5px;
  padding: 2px 8px;
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  color: var(--text-primary);
  cursor: pointer;
  margin-left: auto;
}
.count + button,
.omitted + button {
  margin-left: 4px;
}
header button:hover,
header button[aria-pressed='true'] {
  color: var(--accent-ink);
  border-color: currentColor;
}
header span:first-letter {
  text-transform: uppercase;
}
.count {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
}
.blocker {
  display: grid;
  gap: 3px;
  padding: 9px 12px;
  background: var(--warn-bg);
  user-select: text;
}
.blocker strong {
  color: var(--warn-color);
}
.blocker small {
  font-size: 11px;
  color: var(--text-secondary);
}
.domain-findings {
  padding: 5px 12px;
}
.review-checks > details {
  border-top: 1px solid var(--border-color);
}
.review-checks > details > summary {
  display: grid;
  align-items: center;
  grid-template-columns: minmax(185px, 28%) 130px minmax(0, 1fr);
  padding: 6px 12px;
  gap: 8px;
  list-style: none;
}
@media (max-height: 790px) {
  .review-checks > details > summary {
    padding-block: 4px;
  }
}
p[role='alert'] {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--bg-primary);
  box-shadow: 0 1px var(--border-color);
}
summary {
  cursor: pointer;
}
summary:hover,
details[open] > summary {
  background: var(--accent-soft);
}
.name,
.outcome,
b {
  font-weight: 600;
}
.name i {
  font-size: 15px;
  line-height: 1;
  color: var(--text-secondary);
}
details[open] > summary .name i {
  transform: rotate(90deg);
}
.outcome {
  justify-self: start;
  padding: 2px 7px;
  font-size: 11.5px;
  line-height: 16px;
  gap: 5px;
  border-radius: 5px;
}
.outcome.good {
  background: var(--success-bg);
}
.outcome.bad {
  background: var(--danger-bg);
}
.outcome.warn {
  background: var(--warn-bg);
}
.good {
  color: var(--success-color);
}
.warn,
[role='alert'] {
  color: var(--warn-color);
}
.bad {
  color: var(--danger-color);
}
.evidence {
  padding: 10px 12px 10px 34px;
  user-select: text;
}
.facts {
  flex-wrap: wrap;
  gap: 6px 18px;
}
b {
  color: var(--text-primary);
}
b.bad {
  color: var(--danger-color);
}
.readings,
.legend {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 16px;
  color: var(--text-secondary);
}
.readings b,
.legend b {
  margin-left: 3px;
}
.breakdown {
  margin-bottom: 10px;
}
.track {
  display: flex;
  height: 7px;
  border-radius: 3px;
  overflow: hidden;
  margin-bottom: 7px;
}
.track span,
.legend span:before {
  background: var(--accent-color);
}
.track span:nth-child(2),
.legend span:nth-child(2):before {
  background: var(--info-color);
}
.track span:nth-child(3),
.legend span:nth-child(3):before {
  background: var(--warn-color);
}
.legend span:before {
  content: '';
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 2px;
  margin-right: 5px;
}
.individual {
  background: var(--bg-secondary);
}
.individual > details:first-child {
  border-top: none;
}
.individual > details > summary {
  grid-template-columns: auto minmax(0, 1fr);
  gap: 10px 14px;
  padding: 12px 16px;
}
.individual .name {
  font-size: 14px;
}
.individual .readings,
.individual .explanation {
  grid-column: 1 / -1;
  padding-left: 22px;
  white-space: normal;
}
.individual .readings {
  gap: 8px 32px;
}
.individual .readings b {
  display: block;
  font-size: 18px;
  margin: 0;
}
.individual .evidence {
  padding: 16px;
}
.individual .report {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
}
@container (max-width:650px) {
  .review-checks > details > summary {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 3px 8px;
  }
  .readings,
  .explanation {
    grid-column: 1/-1;
    padding-left: 22px;
    white-space: normal;
  }
  header {
    flex-wrap: wrap;
  }
}
.explanation {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.configure-check {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  font: inherit;
  font-weight: 550;
  border: none;
  padding: 2px 5px;
  border-radius: 4px;
  background: transparent;
  color: var(--accent-ink);
  cursor: pointer;
}
.configure-check:hover {
  background: var(--accent-soft);
  text-decoration: underline;
}
.configure-check:focus-visible {
  outline: 2px solid currentColor;
}
.individual .reason {
  white-space: normal;
}
.reason {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.guidance {
  margin-top: 6px;
  color: var(--text-primary);
}
.full-reason {
  padding: 5px 0 0;
  user-select: text;
}
.report {
  margin-top: 8px;
  color: var(--accent-ink);
}
pre {
  max-height: 300px;
  padding: 10px;
  margin-top: 6px;
  overflow: auto;
  white-space: pre-wrap;
  background: var(--bg-primary);
  color: var(--text-primary);
  user-select: text;
}
</style>
