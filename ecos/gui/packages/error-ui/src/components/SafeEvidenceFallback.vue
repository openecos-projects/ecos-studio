<script setup lang="ts">
import { computed } from 'vue'
import type { DiagnosticEvidence } from '@ecos/error-core'

const props = defineProps<{
  evidence: DiagnosticEvidence
}>()

const safeEntries = computed(() => {
  const entries: Array<{ key: string; value: string }> = []
  for (const [key, value] of Object.entries(props.evidence)) {
    if (key === 'type') continue
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null
    ) {
      entries.push({ key, value: String(value) })
    } else if (
      Array.isArray(value) &&
      value.every((v) => typeof v === 'number' || typeof v === 'string')
    ) {
      entries.push({ key, value: value.join(', ') })
    }
  }
  return entries.slice(0, 12)
})
</script>

<template>
  <div class="ecos-evidence-fallback" data-testid="safe-evidence-fallback">
    <div class="ecos-evidence-fallback__header">
      <span class="ecos-evidence-fallback__badge">{{ evidence.type }}</span>
      <span class="ecos-evidence-fallback__note">Read-only structured evidence</span>
    </div>
    <dl v-if="safeEntries.length > 0" class="ecos-evidence-fallback__fields">
      <template v-for="entry in safeEntries" :key="entry.key">
        <dt>{{ entry.key }}</dt>
        <dd>{{ entry.value }}</dd>
      </template>
    </dl>
  </div>
</template>
