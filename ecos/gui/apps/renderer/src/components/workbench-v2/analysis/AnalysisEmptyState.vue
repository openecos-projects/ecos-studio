<script setup lang="ts">
import './analysisTheme.css'
import { useAnalysisI18n } from './analysisI18n'
defineProps<{ step?: string; loading?: boolean }>()
const emit = defineEmits<{ 'go-flow': [] }>()
const { t } = useAnalysisI18n()
</script>
<template>
  <section class="ea-empty ea-card" role="status">
    <i :class="loading ? 'ri-loader-4-line' : 'ri-bar-chart-2-line'" aria-hidden="true" />
    <strong>{{ t(loading ? 'loading' : 'empty') }}</strong>
    <template v-if="step && !loading"
      ><span class="ea-muted">{{ t('run', step) }}</span>
      <button class="ea-btn" type="button" @click="emit('go-flow')">
        {{ t('flow') }} ↗
      </button></template
    >
  </section>
</template>
