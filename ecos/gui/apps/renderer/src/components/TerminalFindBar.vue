<template>
  <div
    class="terminal-find"
    role="search"
    :aria-label="t('terminalFind')"
    @keydown.esc.stop.prevent="$emit('close')"
  >
    <input
      ref="input"
      v-model="query"
      type="search"
      :placeholder="t('terminalFind')"
      :aria-label="t('terminalFind')"
      :aria-invalid="Boolean(regexError)"
      @keydown.enter.prevent="find($event.shiftKey)"
    />
    <button
      type="button"
      :aria-pressed="caseSensitive"
      :title="t('terminalFindCase')"
      :aria-label="t('terminalFindCase')"
      @click="caseSensitive = !caseSensitive"
    >
      Aa
    </button>
    <button
      type="button"
      :aria-pressed="regex"
      :title="t('terminalFindRegex')"
      :aria-label="t('terminalFindRegex')"
      @click="regex = !regex"
    >
      .*
    </button>
    <button
      type="button"
      :title="t('terminalFindPrevious')"
      :aria-label="t('terminalFindPrevious')"
      @click="find(true)"
    >
      <i class="ri-arrow-up-line" aria-hidden="true" />
    </button>
    <button
      type="button"
      :title="t('terminalFindNext')"
      :aria-label="t('terminalFindNext')"
      @click="find()"
    >
      <i class="ri-arrow-down-line" aria-hidden="true" />
    </button>
    <button
      type="button"
      :title="t('terminalFindClose')"
      :aria-label="t('terminalFindClose')"
      @click="$emit('close')"
    >
      <i class="ri-close-line" aria-hidden="true" />
    </button>
    <span v-if="regexError" role="status">{{ t(regexErrorLabels[regexError]) }}</span>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { SearchAddon } from '@xterm/addon-search'
import { useI18n, type MessageKey } from '@/i18n'
import { validateTerminalFindRegex, type SafeRegexError } from './workbench/safeRegex'

const props = defineProps<{ searchAddon?: SearchAddon }>()
defineEmits<{ close: [] }>()
const { t } = useI18n()
const input = ref<HTMLInputElement | null>(null)
const query = ref('')
const caseSensitive = ref(false)
const regex = ref(false)

const regexErrorLabels: Record<SafeRegexError | 'terminalBounds', MessageKey> = {
  syntax: 'flowLogInvalidRegex',
  unsupported: 'flowLogUnsupportedRegex',
  length: 'flowLogRegexTooLong',
  complexity: 'flowLogRegexTooComplex',
  terminalBounds: 'terminalFindRegexBounds',
}
const regexError = computed(() => {
  if (!regex.value || !query.value) return null
  const result = validateTerminalFindRegex(query.value)
  return result.ok ? null : result.reason
})

function find(previous = false): void {
  const addon = props.searchAddon
  if (!addon) return
  if (!query.value || regexError.value) {
    addon.clearDecorations()
    return
  }
  const options = { caseSensitive: caseSensitive.value, regex: regex.value }
  if (previous) addon.findPrevious(query.value, options)
  else addon.findNext(query.value, options)
}

watch([query, caseSensitive, regex, () => props.searchAddon], () => find())
defineExpose({ focus: () => input.value?.focus() })
</script>

<style scoped>
.terminal-find {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-bottom: 1px solid var(--border-color);
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 12px;
}
.terminal-find input {
  flex: 1;
  min-width: 6rem;
  max-width: 20rem;
  padding: 2px 6px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
}
.terminal-find button {
  min-width: 24px;
  padding: 2px 4px;
  border-radius: 4px;
  cursor: pointer;
}
.terminal-find button:hover,
.terminal-find button[aria-pressed='true'] {
  background: color-mix(in srgb, var(--accent-color) 18%, var(--bg-secondary));
}
.terminal-find span {
  color: var(--danger-color);
}
</style>
