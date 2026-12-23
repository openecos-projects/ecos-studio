<template>
  <div v-if="stimulus" class="simulation-checks">
    <span
      >Samples <b>{{ count(stimulus.samples) ?? '—' }}</b></span
    >
    <span :class="checkTone(stimulus.input_check)"
      >Inputs <b>{{ checkLabel(stimulus.input_check) }}</b></span
    >
    <span :class="checkTone(stimulus.reference_check)">
      Output comparison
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
  <div v-else-if="!genericRtl && cases.length" class="simulation-checks">
    <span :class="{ attention: diff.passed !== cases.length }">
      Difftest <b>{{ diff.passed }}/{{ cases.length }} cases passed</b>
    </span>
    <span v-if="diff.measured">
      {{ diff.compared }} instructions compared / {{ diff.commits }} committed
    </span>
    <span v-if="diff.measured < cases.length" class="attention">
      Comparison counts available for {{ diff.measured }}/{{ cases.length }} cases
    </span>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { difftestCounts, type FrontendDifftest } from '@/utils/frontendDesignPresentation'

const props = defineProps<{
  genericRtl: boolean
  report?: unknown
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

const diff = computed(() => {
  const totals = { measured: 0, passed: 0, compared: 0, commits: 0 }
  for (const item of props.cases) {
    const result = item.metrics?.difftest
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
