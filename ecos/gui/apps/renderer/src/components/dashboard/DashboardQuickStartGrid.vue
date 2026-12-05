<script setup lang="ts">
import { useI18n } from '@/i18n'

const emit = defineEmits<{ 'open-frontend': []; 'new-backend': [] }>()
const { t, locale } = useI18n()
</script>

<template>
  <section class="quick-start-grid" :aria-label="t('dashboardQuickStart')">
    <button type="button" class="quick-start-link" @click="emit('new-backend')">
      <i class="ri-layout-grid-line" aria-hidden="true" />
      <strong>{{
        locale === 'zh-CN'
          ? '新建后端 RTL 到 GDS 工作区'
          : 'New Backend RTL-to-GDS Workspace'
      }}</strong>
      <i class="ri-arrow-right-line quick-start-arrow" aria-hidden="true" />
    </button>
    <button type="button" class="quick-start-link" @click="emit('open-frontend')">
      <i class="ri-code-s-slash-line" aria-hidden="true" />
      <strong>{{ t('dashboardFrontendRtl') }}</strong>
      <i class="ri-arrow-right-line quick-start-arrow" aria-hidden="true" />
    </button>
  </section>
</template>
