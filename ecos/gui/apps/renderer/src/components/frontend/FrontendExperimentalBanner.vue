<script setup lang="ts">
withDefaults(defineProps<{ compact?: boolean }>(), { compact: false })

const notice = 'Chip frontend design is under rapid iteration and may be unstable.'
</script>

<template>
  <span
    v-if="compact"
    :title="notice"
    class="inline-flex shrink-0 items-center rounded-full border border-(--border-subtle) bg-(--warn-bg) px-2 py-0.5 text-xs leading-tight font-medium whitespace-nowrap text-(--warn-color)"
  >
    Experimental
  </span>
  <div
    v-else
    class="flex min-w-0 items-center gap-2 rounded-md border border-(--border-subtle) bg-(--warn-bg) px-3 py-1.5 text-xs"
  >
    <i class="ri-error-warning-line shrink-0 text-(--warn-color)" aria-hidden="true"></i>
    <span class="shrink-0 font-semibold text-(--warn-color)">Experimental</span>
    <p :title="notice" class="experimental-notice-text truncate">{{ notice }}</p>
  </div>
</template>

<style scoped>
.experimental-notice-text {
  color: color-mix(in srgb, var(--text-secondary) 82%, var(--text-primary));
}
</style>
