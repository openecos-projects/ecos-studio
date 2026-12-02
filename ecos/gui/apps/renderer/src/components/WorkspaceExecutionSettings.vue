<template>
  <div class="mt-4 max-w-lg">
    <label
      for="workspace-step-execution"
      class="block text-sm font-semibold text-(--text-primary)"
      >{{ t('analysisScheduling') }}</label
    >
    <select
      id="workspace-step-execution"
      v-model="stepSubprocess"
      :disabled="!supported"
      aria-describedby="workspace-step-execution-help"
      class="mt-2 w-full cursor-pointer rounded-lg border border-(--border-color) bg-(--bg-primary) px-3 py-2 text-sm text-(--text-primary) disabled:cursor-not-allowed disabled:opacity-50"
    >
      <option v-if="inherit" :value="undefined">{{ t('inheritSourceWorkspace') }}</option>
      <option :value="true">{{ t('parallelChecks') }}</option>
      <option :value="false">{{ t('sequentialChecks') }}</option>
    </select>
    <p id="workspace-step-execution-help" class="mt-2 text-xs text-(--text-secondary)">
      {{ supported ? t('parallelChecksDescription') : t('sequentialChecksDescription') }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from '@/i18n'
const { t } = useI18n()
defineProps<{ supported: boolean; inherit?: boolean }>()
const stepSubprocess = defineModel<boolean | undefined>({ required: true })
</script>
