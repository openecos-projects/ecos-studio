<script setup lang="ts">
import { useI18n } from '@/i18n'
import type { StepConfigFilterMode } from './stepConfigMetadata'

defineProps<{ counts: Record<StepConfigFilterMode, number> }>()
const query = defineModel<string>('query', { required: true })
const mode = defineModel<StepConfigFilterMode>('mode', { required: true })
const { t } = useI18n()
const filters = [
  ['essential', 'stepConfigEssential'],
  ['all', 'stepConfigAll'],
  ['modified', 'stepConfigModifiedCount'],
] as const
</script>

<template>
  <div
    class="flex shrink-0 flex-wrap items-center gap-2 border-b border-(--border-color) bg-(--bg-secondary) px-3 py-2"
  >
    <label class="relative min-w-36 flex-1">
      <i
        class="ri-search-line pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-(--text-secondary)"
        aria-hidden="true"
      />
      <input
        v-model="query"
        type="search"
        class="w-full rounded-md border border-(--border-color) bg-(--bg-primary) py-1.5 pr-2 pl-7 text-[11px] text-(--text-primary)"
        :aria-label="t('stepConfigSearchStep')"
        :placeholder="t('stepConfigSearchStep')"
      />
    </label>
    <div class="flex rounded-md border border-(--border-color) p-0.5">
      <button
        v-for="[value, label] in filters"
        :key="value"
        type="button"
        class="cursor-pointer rounded px-2 py-1 text-[11px]"
        :class="
          mode === value
            ? 'bg-(--bg-primary) font-semibold text-(--accent-color)'
            : 'text-(--text-secondary)'
        "
        :aria-pressed="mode === value"
        @click="mode = value"
      >
        {{ t(label, { count: counts[value] }) }}
      </button>
    </div>
  </div>
</template>
