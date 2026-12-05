<script setup lang="ts">
import { useI18n } from '@/i18n'
import type { ResourceReadiness } from './dashboardModel'

defineProps<{ readiness: ResourceReadiness }>()
const emit = defineEmits<{ 'open-resources': []; 'open-doctor': [] }>()
const { t } = useI18n()
</script>

<template>
  <section class="readiness-strip" aria-labelledby="environment-readiness-heading">
    <h2 id="environment-readiness-heading">{{ t('dashboardReadiness') }}</h2>
    <span v-if="readiness.status === 'unavailable'">{{
      t('dashboardResourcesUnavailable')
    }}</span>
    <span v-else-if="readiness.status === 'loading'" role="status">
      {{ t('dashboardResourcesLoading') }}
    </span>
    <span v-else>
      {{ t('dashboardInstalled', { count: readiness.installed }) }}
      <template v-if="readiness.missing">
        · {{ t('dashboardMissing', { count: readiness.missing }) }}
      </template>
      <template v-if="readiness.updates">
        · {{ t('dashboardUpdates', { count: readiness.updates }) }}
      </template>
      <template v-if="readiness.attention">
        · {{ t('dashboardAttention', { count: readiness.attention }) }}
      </template>
    </span>
    <button class="dashboard-text-button" type="button" @click="emit('open-resources')">
      {{ t('shellResourceManager') }}
    </button>
    <button class="dashboard-text-button" type="button" @click="emit('open-doctor')">
      {{ t('shellDoctor') }}
    </button>
  </section>
</template>
