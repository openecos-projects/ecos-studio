<template>
  <div v-if="stimulus" class="simulation-checks">
    <span
      >{{ ui('Samples') }} <b>{{ count(stimulus.samples) ?? '—' }}</b></span
    >
    <span :class="checkTone(stimulus.input_check)"
      >{{ ui('Inputs') }} <b>{{ checkLabel(stimulus.input_check) }}</b></span
    >
    <span :class="checkTone(stimulus.reference_check)">
      {{ ui('Output comparison') }}
      <b>{{ checkLabel(stimulus.reference_check) }}</b>
      <template v-if="reference"> · {{ reference }}</template>
    </span>
    <span v-if="scoreboard">
      {{ count(scoreboard.compared) ?? '—' }} compared ·
      {{ count(scoreboard.mismatches) ?? '—' }} mismatches
    </span>
    <span v-if="difference" class="failed">
      First difference at sample {{ difference.sample ?? '—' }} ·
      {{ difference.signal ?? '—' }} expected {{ difference.expected ?? '—' }}, got
      {{ difference.actual ?? '—' }}
    </span>
  </div>
  <div v-if="genericRtl && guidance" class="simulation-checks attention">
    {{ selectedCase?.name }} · {{ ui(guidance) }}
  </div>
  <div v-else-if="!genericRtl && cases.length" class="simulation-checks">
    <span v-if="diff.disabled"
      >Difftest <b>{{ ui('disabled') }}</b></span
    >
    <span v-else :class="{ attention: diff.passed !== cases.length }">
      Difftest <b>{{ diff.passed }}/{{ cases.length }} cases passed</b>
    </span>
    <span v-if="diff.measured">
      {{ diff.compared }} instructions compared / {{ diff.commits }} committed
    </span>
    <span v-if="!diff.disabled && diff.measured < cases.length" class="attention">
      Comparison counts available for {{ diff.measured }}/{{ cases.length }} cases
    </span>
    <details v-if="selected?.enabled" :key="selectedCase?.name" :open="!!mismatch">
      <summary>{{ selectedCase?.name }} · Comparison details</summary>
      <div class="comparison">
        <span v-if="selected.source"
          >{{ ui('Source') }} <b>{{ selected.source }}</b></span
        >
        <span v-if="counts"
          >{{ counts.compared }} compared / {{ counts.commits }} committed</span
        >
        <span v-if="skipped">Skipped {{ skipped }}</span>
        <span v-if="Array.isArray(selected.checked) && selected.checked.length"
          >Checked {{ selected.checked.join(', ') }}</span
        >
        <span v-if="Array.isArray(selected.unchecked) && selected.unchecked.length"
          >Unchecked {{ selected.unchecked.join(', ') }}</span
        >
        <span v-if="mismatch" class="failed">
          {{ ui('First mismatch')
          }}<template v-if="mismatch.seq != null"> #{{ mismatch.seq }}</template>
          <template v-if="mismatch.pc"> at PC {{ mismatch.pc }}</template>
          <template v-if="mismatch.field">
            · {{ mismatch.field }} expected {{ mismatch.expected ?? '—' }}, got
            {{ mismatch.actual ?? '—' }}</template
          >
          <template v-else-if="mismatch.message"> · {{ mismatch.message }}</template>
        </span>
      </div>
    </details>
    <span v-if="guidance" class="attention"
      >{{ selectedCase?.name }} · {{ ui(guidance) }}</span
    >
  </div>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'
import { computed } from 'vue'
import { difftestCounts, type FrontendDifftest } from '@/utils/frontendDesignPresentation'

const props = defineProps<{
  genericRtl: boolean
  report?: unknown
  selectedCase?: {
    name: string
    ok: boolean
    failure?: { kind?: string }
    metrics?: { difftest?: FrontendDifftest }
  } | null
  cases: { metrics?: { difftest?: FrontendDifftest } }[]
}>()

function record(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null
}

function checkTone(status: unknown) {
  return status === 'passed' || status === 'failed' ? status : 'attention'
}

function checkLabel(status: unknown) {
  if (status === 'passed') return 'Passed'
  if (status === 'failed') return 'Failed'
  if (status === 'not_performed') return 'Not performed'
  return 'Unknown'
}

const stimulus = computed(() =>
  props.genericRtl ? record(record(props.report)?.stimulus) : null,
)
const reference = computed(() => {
  const value = stimulus.value?.reference
  return typeof value === 'string' && value !== 'off' ? value : ''
})
const scoreboard = computed(() => record(stimulus.value?.scoreboard))
const difference = computed(() => record(scoreboard.value?.first_difference))

const selected = computed(() => props.selectedCase?.metrics?.difftest)
const counts = computed(() => difftestCounts(selected.value))
const mismatch = computed(() => selected.value?.first_mismatch)
const skipped = computed(() =>
  Object.entries(record(selected.value?.skipped) ?? {})
    .filter(([, n]) => count(n) !== null)
    .map(([reason, n]) => n + ' ' + reason)
    .join(', '),
)
const guidance = computed(() => {
  if (!props.selectedCase || props.selectedCase.ok) return ''
  switch (props.selectedCase.failure?.kind) {
    case 'compile':
      return 'Open the compile log and fix the first compiler error before running the case again.'
    case 'pass_pattern_missing':
      return 'Check the case log against the suite pass pattern. A clean exit alone does not confirm a pass.'
    case 'timeout':
      if (props.genericRtl)
        return 'Check the simulation log and confirm the testbench reaches its finish condition before the timeout.'
      return 'Check the last PC and waveform for a stall before raising the cycle limit.'
    case 'difftest_incomplete':
      return 'Check the log for the last reported commit and confirm that the core emits a commit trace.'
    case 'difftest_mismatch':
      return 'Inspect the instruction at the first mismatch PC and compare its inputs in Wave.'
    case 'validation_failed':
      return 'Check the case log for missing success markers and the expected program output.'
    case 'process_error':
      return 'Open the case log and inspect the first simulator error.'
    default:
      return ''
  }
})

const diff = computed(() => {
  const totals = { disabled: true, measured: 0, passed: 0, compared: 0, commits: 0 }
  for (const item of props.cases) {
    const result = item.metrics?.difftest
    if (result?.enabled !== false) totals.disabled = false
    const counts = difftestCounts(result)
    if (!counts) continue
    const { compared, commits } = counts
    totals.measured++
    totals.compared += compared
    totals.commits += commits
    if (compared > 0 && result?.status === 'passed') totals.passed++
  }
  return totals
})
</script>

<style scoped>
.simulation-checks {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 18px;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--border-color);
  color: var(--text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
details {
  flex: 1 0 100%;
  min-width: 0;
}
summary {
  cursor: pointer;
  color: var(--accent-ink);
  width: fit-content;
}
.comparison {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
  margin-top: 5px;
  max-height: 6em;
  overflow: auto;
  user-select: text;
}
.simulation-checks > span {
  min-width: 0;
}
b {
  color: var(--text-primary);
}
.attention,
.attention b {
  color: var(--warn-color);
}
.passed b {
  color: var(--success-color);
}
.failed,
.failed b {
  color: var(--danger-color);
}
</style>
