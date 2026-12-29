<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { computed } from 'vue'
import Dialog from 'primevue/dialog'
import { useI18n } from '@/i18n'
import { formatParameterTitle } from './stepConfigMetadata'
import type { DownstreamInvalidation } from './stepInvalidationPreview'

const props = defineProps<{
  inline?: boolean
  preview: DownstreamInvalidation | null
  saving?: boolean
  disabled?: boolean
}>()
const emit = defineEmits<{ cancel: []; save: [rerun: boolean] }>()
const { t } = useI18n()
const container = computed(() =>
  props.inline
    ? { class: 'tech-card wb-card' }
    : {
        visible: props.preview !== null,
        modal: true,
        header: t('stepConfigPreviewTitle'),
        draggable: false,
        closable: !props.saving,
        closeOnEscape: !props.saving,
        style: { width: 'min(580px, calc(100vw - 32px))' },
        'onUpdate:visible': (visible: boolean) => {
          if (!visible && !props.saving) emit('cancel')
        },
      },
)
</script>

<template>
  <component
    v-if="!inline || preview"
    :is="inline ? 'section' : Dialog"
    v-bind="container"
  >
    <h3 v-if="inline" class="mb-2 font-semibold">{{ t('stepConfigPreviewTitle') }}</h3>
    <div
      v-if="preview"
      class="max-h-[55vh] space-y-4 overflow-auto text-xs text-(--text-primary)"
    >
      <p
        v-if="preview.impactUnknown"
        role="alert"
        class="rounded border border-(--warning-color) px-3 py-2 text-(--warning-color)"
      >
        {{ t('stepConfigPreviewImpactUnknown') }}
      </p>
      <section>
        <h3 class="mb-2 font-semibold">{{ t('stepConfigPreviewParameters') }}</h3>
        <ul
          class="divide-y divide-(--border-color) rounded border border-(--border-color)"
        >
          <li
            v-for="change in preview.changes"
            :key="`${change.step}:${change.param}`"
            class="px-3 py-2"
          >
            <div>
              {{ stepTitleFor(change.stepLabel) }} ·
              {{ formatParameterTitle(change.param, t) }}
            </div>
            <div class="font-mono text-[10px] break-all text-(--text-secondary)">
              {{ change.param }}
            </div>
            <div class="mt-1 font-mono break-all">
              {{ JSON.stringify(change.committedValue) ?? '—' }} →
              {{
                change.after === null
                  ? t('stepConfigPreviewUnsetTarget')
                  : (JSON.stringify(change.after) ?? '—')
              }}
            </div>
          </li>
        </ul>
      </section>
      <section v-if="preview.affectedSteps.length">
        <h3 class="mb-2 font-semibold">{{ t('stepConfigPreviewSteps') }}</h3>
        <ul class="flex flex-wrap gap-1.5">
          <li
            v-for="step in preview.affectedSteps"
            :key="step.stepId"
            class="rounded-full border border-(--border-color) px-2 py-1"
          >
            {{ stepTitleFor(step.label) }}
          </li>
        </ul>
      </section>
    </div>
    <div
      class="mt-4 flex flex-wrap justify-end gap-2 border-t border-(--border-color) pt-3"
    >
      <button
        type="button"
        class="button button-secondary"
        :disabled="saving"
        @click="emit('cancel')"
      >
        {{ t('cancel') }}
      </button>
      <button
        type="button"
        class="button button-secondary"
        :disabled="disabled || saving"
        @click="emit('save', false)"
      >
        {{ t(preview?.impactUnknown ? 'save' : 'stepConfigSaveOnly') }}
      </button>
      <button
        type="button"
        class="button button-primary"
        v-if="preview?.earliestStepId"
        :disabled="disabled || saving"
        @click="emit('save', true)"
      >
        {{
          preview.startsWithFirstStep
            ? t('stepConfigSaveAndRerunFull')
            : t('stepConfigSaveAndRerunStep', {
                step: stepTitleFor(preview.earliestStepLabel ?? preview.earliestStepId),
              })
        }}
      </button>
    </div>
  </component>
</template>
