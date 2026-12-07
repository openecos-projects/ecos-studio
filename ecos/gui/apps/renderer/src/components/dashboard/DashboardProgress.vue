<script setup lang="ts">
import { useI18n } from '@/i18n'

defineProps<{
  completed?: number | null
  total?: number | null
  percent: number | null
}>()
const { t } = useI18n()
</script>

<template>
  <div v-if="percent !== null" class="dashboard-progress">
    <progress :value="percent" max="100" :aria-label="t('dashboardProgress')" />
    <span>{{ completed ?? 0 }} / {{ total }}</span>
  </div>
</template>
