<template>
  <section class="review-checks" aria-label="Review checks">
    <p v-if="running" role="status">Review in progress. Waiting for new results…</p>
    <p v-else-if="!finished" role="status">Run RTL Review to see check results.</p>
    <p v-else-if="loading" role="status">Reading ECC-FE check results…</p>
    <template v-else>
      <header v-if="!target">
        <strong>Review checks</strong>
        <span v-if="status" :class="{ warn: status !== 'clean' }">{{ status }}</span>
        <span v-if="!warning && props.state.toLowerCase() === 'success'" class="count"
          >{{ passed }} of {{ rows.length }} passed</span
        >
        <button
          v-if="attention.length"
          type="button"
          :aria-pressed="focused"
          @click="focused = !focused"
        >
          <i aria-hidden="true" class="ri-filter-3-line"></i>
          {{ focused ? 'Show all checks' : 'Needs attention · ' + attention.length }}
        </button>
      </header>
      <p v-if="warning" role="alert"><i class="ri-alert-line"></i> {{ warning }}</p>
      <template v-if="target === 'clockcross'">
        <header>
          <strong>{{
            section === 'cdc' ? 'Clock domain crossings' : 'Reset domain crossings'
          }}</strong>
        </header>
        <div class="domain-findings"><slot name="clockcross" /></div>
        <p class="muted">Combined ClockCross result for both domains</p>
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
            ><i aria-hidden="true" class="ri-arrow-right-s-line"></i>{{ row.label }}</span
          >
          <span class="outcome" :class="row.tone">
            <i aria-hidden="true" :class="row.icon"></i>{{ row.labelStatus }}
          </span>
          <span v-if="row.measure" class="readings" :title="row.note">
            <span v-for="item in row.measure.readings" :key="item.label"
              >{{ item.label }}
              <b :class="{ bad: item.negative }">{{ item.value }}</b></span
            >
            <span v-if="row.measure.activity">{{ row.measure.activity }}</span>
          </span>
          <span v-else class="reason" :title="row.reason || row.note">{{
            row.note
          }}</span>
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
                >{{ part.label }} <b>{{ part.value }}</b></span
              >
            </div>
          </div>
          <div
            v-for="(corner, index) in row.measure?.corners"
            :key="index"
            class="corner"
          >
            <div class="library" :title="corner.library">
              <b>Corner {{ index + 1 }}</b>
              <span>{{ corner.library.split(/[\\/]/).pop() }}</span>
              <span v-if="corner.period">Period {{ corner.period }}</span>
            </div>
            <div v-for="path in corner.paths" :key="path.kind" class="path">
              <span>{{ path.kind }} slack</span>
              <b :class="{ bad: path.negative }">{{ path.slack }}</b>
              <code v-if="path.start && path.end">{{ path.start }} → {{ path.end }}</code>
            </div>
          </div>
          <div class="facts">
            <span
              >Tool status <b>{{ row.native || 'Unknown' }}</b></span
            >
            <span v-for="item in row.facts" :key="item.label"
              >{{ item.label }} <b>{{ item.value }}</b></span
            >
          </div>
          <p v-if="row.reason" class="full-reason">{{ row.reason }}</p>
          <slot v-if="target !== 'clockcross'" :name="row.id" />
          <details
            v-if="row.report"
            class="report"
            @toggle="toggleReport($event, row.id)"
          >
            <summary>View check report</summary>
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
import { computed, ref, watch } from 'vue'
import { record, text, reviewMeasurements } from './reviewMeasurements'
import { useReviewScope, type ReviewRun } from './useReviewScope'

import { reviewTarget } from './selectedReview'
import { checkOutcome, outcomes } from './frontendSections'

const props = defineProps<ReviewRun & { section?: string }>()
const target = computed(() => props.section && reviewTarget(props.section))
const definitions = [
  ['yosys_precheck', 'Yosys structure'],
  ['clockcross', 'ClockCross CDC / RDC'],
  ['rtl_buddy_cdc', 'rtl-buddy-cdc (advisory)'],
  ['mapping', 'Mapping & area'],
  ['equivalence', 'EQY equivalence'],
  ['timing', 'OpenSTA timing'],
  ['power', 'OpenSTA power'],
] as const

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

const rows = computed(() => {
  const checks = record(scope.value?.checks)
  const snapshot = record(props.report)
  return definitions.map(([id, label]) => {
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
      reason ||
      (outcome === 'partial' && check?.blackbox_instances
        ? 'Black boxes ' + String(check.blackbox_instances)
        : '') ||
      (outcome === 'not_requested'
        ? '—'
        : facts
            .slice(0, 2)
            .map((item) => item.label + ' ' + item.value)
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
      note,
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
const attention = computed(() =>
  rows.value.filter((row) => row.outcome !== 'passed' && row.outcome !== 'not_requested'),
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
.count + button {
  margin-left: 4px;
}
header button:hover,
header button[aria-pressed='true'] {
  color: var(--accent-color);
  border-color: currentColor;
}
header span:first-letter {
  text-transform: uppercase;
}
.count {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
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
  background: color-mix(in srgb, var(--accent-color) 7%, transparent);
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
.legend,
.library {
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
.breakdown,
.corner {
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
.library {
  flex-wrap: nowrap;
  gap: 10px;
  margin-bottom: 5px;
  white-space: nowrap;
}
.library span:first-of-type {
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
}
.path {
  display: grid;
  grid-template-columns: 92px 105px minmax(0, 1fr);
  align-items: baseline;
  padding: 3px 0;
}
.path span:first-letter {
  text-transform: uppercase;
}
.path code {
  color: var(--text-secondary);
  font-size: 11.5px;
}
@container (max-width:650px) {
  .review-checks > details > summary {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 3px 8px;
  }
  .readings,
  .reason {
    grid-column: 1/-1;
    padding-left: 22px;
    white-space: normal;
  }
  header {
    flex-wrap: wrap;
  }
  .path {
    grid-template-columns: 90px 1fr;
  }
  .path code {
    grid-column: 1/-1;
  }
}
.reason {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.full-reason {
  padding: 5px 0 0;
  user-select: text;
}
.report {
  margin-top: 8px;
  color: var(--accent-color);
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
