<template>
  <details class="rounded-lg border border-(--border-subtle) bg-(--bg-secondary)">
    <summary
      class="cursor-pointer rounded-lg px-3 py-2 text-sm font-semibold text-(--text-primary) focus-visible:outline-2 focus-visible:outline-(--accent-color)"
    >
      {{ labels.title }}
    </summary>
    <div class="space-y-2 border-t border-(--border-subtle) p-3">
      <div class="flex flex-wrap gap-2" role="group" :aria-label="labels.title">
        <button
          v-for="template in BUILTIN_DESIGN_TEMPLATES"
          :key="template.id"
          type="button"
          :aria-pressed="selectedId === template.id"
          :title="template.name"
          :disabled="busy"
          class="rounded-md border bg-(--bg-primary) px-2.5 py-1.5 text-xs font-medium text-(--text-primary) focus-visible:outline-2 focus-visible:outline-(--accent-color)"
          :class="
            selectedId === template.id
              ? 'border-(--accent-color)'
              : 'border-(--border-color) hover:bg-(--bg-secondary)'
          "
          @click="selectedId = template.id"
        >
          {{ labels.templates[template.id] }} · {{ template.frequencyMhz }} MHz
        </button>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="rounded-md bg-(--accent-solid) px-3 py-1.5 text-xs font-semibold text-(--accent-text) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent-color) disabled:opacity-60"
          :disabled="busy"
          @click="emit('use-template', selectedId)"
        >
          {{ busy ? labels.applying : labels.apply }}
        </button>
        <span v-if="status" role="status" class="text-xs text-(--text-secondary)">
          {{ status }}
        </span>
      </div>
      <p v-if="error" role="alert" class="text-xs text-(--danger-color)">{{ error }}</p>
    </div>
  </details>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { BUILTIN_DESIGN_TEMPLATES, type DesignTemplateId } from '@ecos-studio/shared'
import { computed, ref } from 'vue'
import { useI18n } from '@/i18n'

defineProps<{ busy?: boolean; status?: string; error?: string }>()
const emit = defineEmits<{ 'use-template': [id: DesignTemplateId] }>()
const { locale } = useI18n()
const selectedId = ref<DesignTemplateId>('gcd')
const labels = computed(() =>
  locale.value === 'zh-CN'
    ? {
        title: ui('本地设计模板'),
        apply: ui('使用模板'),
        applying: ui('正在写入模板…'),
        templates: {
          gcd: ui('最大公约数'),
          uart_tx: ui('UART 发送器'),
          alu_regfile: ui('ALU 与寄存器堆'),
        },
      }
    : {
        title: ui('Local design templates'),
        apply: 'Use Template',
        applying: 'Writing template…',
        templates: { gcd: 'GCD', uart_tx: 'UART TX', alu_regfile: 'ALU RegFile' },
      },
)
</script>
