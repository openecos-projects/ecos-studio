<script setup lang="ts">
import { useI18n } from '@/i18n'
import type { ResourceReadiness } from './dashboardModel'

defineProps<{ readiness: ResourceReadiness }>()
const emit = defineEmits<{ 'open-resources': []; 'open-doctor': [] }>()
const { t } = useI18n()
</script>

<template>
  <section
    class="tech-card dashboard-heading-row readiness-strip"
    aria-labelledby="environment-readiness-heading"
  >
    <div class="readiness-info">
      <h2 id="environment-readiness-heading">
        <i class="ri-pulse-line" aria-hidden="true" />{{ t('dashboardReadiness') }}
      </h2>
      <div class="dashboard-telemetry">
        <span v-if="readiness.status === 'unavailable'" class="dashboard-chip">{{
          t('dashboardResourcesUnavailable')
        }}</span>
        <span
          v-else-if="readiness.status === 'loading'"
          class="dashboard-chip"
          role="status"
          >{{ t('dashboardResourcesLoading') }}</span
        >
        <template v-else>
          <span class="dashboard-chip font-mono-tech">{{
            t('dashboardInstalled', { count: readiness.installed })
          }}</span>
          <span class="dashboard-chip font-mono-tech">{{
            t('dashboardMissing', { count: readiness.missing })
          }}</span>
          <span class="dashboard-chip font-mono-tech">{{
            t('dashboardUpdates', { count: readiness.updates })
          }}</span>
          <span v-if="readiness.attention" class="dashboard-chip font-mono-tech">{{
            t('dashboardAttention', { count: readiness.attention })
          }}</span>
        </template>
      </div>
    </div>
    <div class="dashboard-actions">
      <button
        type="button"
        class="dashboard-button dashboard-button--primary"
        @click="emit('open-resources')"
      >
        <i class="ri-tools-line" aria-hidden="true" />{{ t('shellResourceManager') }}
      </button>
      <button type="button" class="dashboard-button" @click="emit('open-doctor')">
        <i class="ri-stethoscope-line" aria-hidden="true" />{{ t('shellDoctor') }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.readiness-strip {
  padding: 10px 13px;
  border-radius: 8px;
}
.readiness-info {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
.readiness-info h2 {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 650;
}
.readiness-info i {
  color: var(--accent-color);
}
</style>
