<template>
  <div class="case-filters" role="group" :aria-label="ui('Case results')">
    <label>
      <i class="ri-search-line" aria-hidden="true"></i>
      <input
        v-model="query"
        type="search"
        :aria-label="ui('Search results')"
        :placeholder="ui('Find a case')"
      />
    </label>
    <select v-model="status" :aria-label="ui('Filter results')">
      <option value="all">{{ ui('All results') }}</option>
      <option value="failed">{{ ui('Failed') }}</option>
      <option value="passed">{{ ui('Passed') }}</option>
    </select>
    <button
      type="button"
      :aria-label="ui('Failures first')"
      :aria-pressed="failuresFirst"
      @click="failuresFirst = !failuresFirst"
    >
      <i class="ri-sort-desc" aria-hidden="true"></i> {{ ui('Failures first') }}
    </button>
    <span aria-live="polite">{{ shown }} / {{ total }}</span>
  </div>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'
defineProps<{ shown: number; total: number }>()
const query = defineModel<string>('query', { required: true })
const status = defineModel<'all' | 'failed' | 'passed'>('status', { required: true })
const failuresFirst = defineModel<boolean>('failuresFirst', { required: true })
</script>

<style scoped>
.case-filters {
  margin-inline-start: auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 3px 6px;
  color: var(--text-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
label,
select,
button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  border-radius: 5px;
  border: 1px solid var(--border-color);
  padding: 0 7px;
  color: var(--text-primary);
  background: var(--bg-secondary);
}
input {
  width: clamp(85px, 10vw, 155px);
  background: transparent;
}
button,
select {
  cursor: pointer;
}
button:hover {
  background: var(--hover-bg);
}
button[aria-pressed='true'] {
  color: var(--accent-ink);
  background: var(--accent-soft);
  border-color: var(--accent-color);
}
button:focus-visible,
select:focus-visible,
label:focus-within {
  outline: 2px solid var(--accent-ink);
  outline-offset: 1px;
}
</style>
