<template>
  <section class="diagnostics" :aria-label="t('frontendReviewDiagnostics')">
    <p v-if="running || loading || !finished || !report" role="status">
      {{
        running
          ? ui('Review in progress…')
          : loading
            ? ui('Reading review findings…')
            : ui('No report available. Run RTL Review to load diagnostics.')
      }}
    </p>
    <template v-else>
      <p v-if="warning && !staleReason" role="alert">
        <i class="ri-time-line"></i> {{ warning }}
      </p>
      <div class="toolbar">
        <label>
          <i aria-hidden="true" class="ri-search-line"></i>
          <input
            type="search"
            :aria-label="ui('Search review findings')"
            :placeholder="ui('Search rule, file or signal')"
            v-model="query"
          />
        </label>
        <select v-model="severity" :aria-label="ui('Filter review findings')">
          <option value="all">{{ ui('All findings') }}</option>
          <option value="error">{{ ui('Errors') }}</option>
          <option value="warning">{{ ui('Warnings') }}</option>
          <option value="info">{{ ui('Info') }}</option>
          <option value="waived">{{ ui('Waived') }}</option>
        </select>
        <span>{{ filtered.length }} {{ ui('of') }} {{ issues.length }}</span>
      </div>
      <div v-if="selected" class="split">
        <div ref="list" class="list" :aria-label="ui('Findings')">
          <button
            v-for="item in filtered"
            :key="item.key"
            type="button"
            :aria-pressed="item === selected"
            :class="item.waived ? 'waived' : item.severity"
            @click="key = item.key"
          >
            <i
              aria-hidden="true"
              :class="item.waived ? 'ri-shield-check-line' : icons[item.severity]"
            ></i>
            <span>
              <strong data-user-content>{{ item.title }}</strong>
              <small data-user-content :title="item.target || item.source">{{
                item.location || item.category
              }}</small>
            </span>
          </button>
        </div>
        <div class="inspector" :key="selected.key">
          <FrontendReviewFinding :issue="selected">
            <button
              v-if="selected.target"
              class="open"
              type="button"
              data-user-content
              :title="selected.target"
              @click="emit('open', selected)"
            >
              <i aria-hidden="true" class="ri-file-code-line"></i>
              <span>{{ selected.location }}</span>
              <i aria-hidden="true" class="ri-arrow-right-up-line"></i>
            </button>
            <small v-else>{{
              selected.ambiguous
                ? ui('Multiple matching files. Select the intended file in Src.')
                : ui('No source location in this report.')
            }}</small>
          </FrontendReviewFinding>
        </div>
      </div>
      <p v-else-if="!issues.length">{{ ui('No findings in this report.') }}</p>
      <p v-else>
        {{ ui('No matching findings.') }}
        <button class="open" type="button" @click="clearFilters">
          {{ ui('Clear filters') }}
        </button>
      </p>
    </template>
  </section>
</template>
<script setup lang="ts">
import { useI18n } from '@/i18n'
const { t } = useI18n()
import { ui } from '@/i18n/messages'
import { computed, ref, watch } from 'vue'
import FrontendReviewFinding from './FrontendReviewFinding.vue'
import type { ReviewFinding } from './reviewDiagnostics'
import { useReviewScope, type ReviewRun } from './useReviewScope'
const props = defineProps<ReviewRun & { issues: ReviewFinding[] }>()
const { warning, loading, finished } = useReviewScope(props)
const emit = defineEmits<{ open: [issue: ReviewFinding] }>()
const query = defineModel<string>('query', { required: true })
const severity = defineModel<string>('severity', { required: true })
const key = defineModel<string>('selectedKey', { required: true })
function clearFilters() {
  query.value = ''
  severity.value = 'all'
}
const icons = {
  error: 'ri-close-circle-line',
  warning: 'ri-alert-line',
  info: 'ri-information-line',
}
const filtered = computed(() => {
  const term = query.value.toLowerCase().trim()
  return props.issues.filter((item) => {
    if (
      severity.value !== 'all' &&
      severity.value !== (item.waived ? 'waived' : item.severity)
    )
      return false
    return (
      !term ||
      [
        item.title,
        item.category,
        item.source,
        item.detail,
        item.recommendation,
        item.anchor,
        item.evidenceLabel,
        item.origin,
      ].some((field) => field?.toLowerCase().includes(term))
    )
  })
})
const selected = computed(
  () => filtered.value.find((item) => item.key === key.value) ?? filtered.value[0],
)
const list = ref<HTMLElement>()
watch(
  [selected, loading, list],
  () => {
    const active = list.value?.querySelector<HTMLElement>('[aria-pressed=true]')
    if (active && list.value) {
      const item = active.getBoundingClientRect()
      const bounds = list.value.getBoundingClientRect()
      if (item.top < bounds.top || item.bottom > bounds.bottom)
        list.value.scrollTop += item.top - bounds.top
    }
  },
  { flush: 'post' },
)
</script>
<style scoped>
.diagnostics {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--text-primary);
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  font-size: 12px;
  overflow: hidden;
  container-type: inline-size;
}
p {
  margin: 0;
  padding: 10px 14px;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}
p[role='alert'] {
  color: var(--warn-color);
  padding-block: 6px;
}
.toolbar,
label,
button {
  display: flex;
  align-items: center;
  gap: 8px;
}
.toolbar {
  background: var(--bg-secondary);
  padding: 7px 10px;
  border-bottom: 1px solid var(--border-color);
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}
.toolbar > span {
  margin-left: auto;
  white-space: nowrap;
}
label,
select {
  height: 28px;
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 0 8px;
}
label {
  flex: 1;
  max-width: 345px;
  min-width: 0;
}
input {
  outline: none;
  background: transparent;
  border: 0;
  width: 100%;
  min-width: 0;
}
input,
select {
  font: inherit;
  color: var(--text-primary);
}
label:focus-within {
  border-color: var(--accent-color);
}
.split {
  display: grid;
  grid-template-columns: 37% minmax(0, 1fr);
  min-height: 0;
  flex: 1;
}
.list,
.inspector {
  min-height: 0;
  overflow: auto;
}
.list {
  border-right: 1px solid var(--border-color);
}
button {
  border: 0;
  background: none;
  cursor: pointer;
  font: inherit;
  text-align: left;
  color: inherit;
}
.list button {
  width: 100%;
  align-items: baseline;
  padding: 9px 11px;
  border-left: 3px solid transparent;
  border-bottom: 1px solid var(--border-color);
}
.list button:hover {
  background: var(--bg-secondary);
}
.list button[aria-pressed='true'] {
  border-left-color: var(--accent-color);
  background: var(--accent-soft);
}
.list span {
  display: grid;
  gap: 3px;
  min-width: 0;
}
strong {
  font-weight: 600;
  overflow-wrap: anywhere;
  line-height: 1.4;
}
small {
  color: var(--text-secondary);
  font-size: 11px;
}
.list small,
.open span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.list i {
  color: var(--info-color);
  font-size: 14px;
}
.error i {
  color: var(--danger-color);
}
.warning i {
  color: var(--warn-color);
}
.waived i {
  color: var(--text-secondary);
}
.inspector {
  padding: 13px 16px;
}
.open {
  display: inline-flex;
  width: fit-content;
  max-width: 100%;
  font-weight: 600;
  color: var(--accent-ink);
  gap: 5px;
  padding: 0;
}
.open:hover {
  text-decoration: underline;
}
@container (max-width:540px) {
  .split {
    grid-template-columns: 1fr;
    grid-template-rows: 35% 1fr;
  }
  .list {
    border-right: 0;
    border-bottom: 1px solid var(--border-color);
  }
}
</style>
