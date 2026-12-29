<script setup lang="ts">
import type { QualityAnalysisReport } from '@ecos-studio/shared'
import type { QualityLocale } from './qualityLabels'

defineProps<{
  name: string
  record?: QualityAnalysisReport['parameters']['records'][number]
  locale: QualityLocale
}>()
const emit = defineEmits<{ inspect: [key: string] }>()
</script>

<template>
  <span v-if="!record" class="qa-source">
    {{ name }} · {{ locale === 'zh' ? '未提供参数记录' : 'No parameter record' }}
  </span>
  <span v-else-if="record.support?.native === 'unsupported'" class="qa-source">
    {{ name }} ·
    {{
      locale === 'zh'
        ? '原生工具不支持，仅供追溯'
        : 'Unsupported by the native tool. Historical record only.'
    }}
  </span>
  <button v-else type="button" class="ea-link" @click="emit('inspect', name)">
    {{ name }} ↗
  </button>
</template>
