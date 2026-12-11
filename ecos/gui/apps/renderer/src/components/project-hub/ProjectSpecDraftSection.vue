<script setup lang="ts">
import { computed, ref } from 'vue'
import type { DesignSpecTargets } from '@ecos-studio/shared'
import { specCriteria } from './specContract'
import { useProjectHubI18n } from './projectHubI18n'
import {
  countConfiguredSpecTargets,
  normalizeDesignSpecDraft,
  recommendedSpecDraft,
} from './projectSpecDraft'

const props = defineProps<{
  modelValue: DesignSpecTargets | null
  defaultFrequencyMhz?: number | null
  disabled?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: DesignSpecTargets | null]
}>()

const t = useProjectHubI18n()
const open = ref(false)

const configuredCount = computed(() => countConfiguredSpecTargets(props.modelValue))
const hasAnyValue = computed(() => normalizeDesignSpecDraft(props.modelValue) !== null)

function updateNumber(key: (typeof specCriteria)[number]['target'], event: Event) {
  const input = event.target as HTMLInputElement
  const next: DesignSpecTargets = {
    ...props.modelValue,
    [key]: input.value === '' ? null : input.valueAsNumber,
  }
  emit('update:modelValue', normalizeDesignSpecDraft(next))
}

function updateNotes(event: Event) {
  const textarea = event.target as HTMLTextAreaElement
  const next: DesignSpecTargets = {
    ...props.modelValue,
    notes: textarea.value,
  }
  emit('update:modelValue', normalizeDesignSpecDraft(next))
}

function applyRecommended() {
  if (props.disabled) return
  open.value = true
  emit(
    'update:modelValue',
    recommendedSpecDraft(props.modelValue, props.defaultFrequencyMhz),
  )
}

function clearDraft() {
  if (props.disabled) return
  emit('update:modelValue', null)
}

function handleToggle(event: Event) {
  open.value = (event.currentTarget as HTMLDetailsElement).open
}
</script>

<template>
  <details
    class="spec-draft-section"
    :open="open"
    data-project-spec-draft
    @toggle="handleToggle"
  >
    <summary class="spec-draft-summary">
      <div class="spec-draft-title">
        <i
          :class="open ? 'ri-arrow-down-s-line' : 'ri-arrow-right-s-line'"
          aria-hidden="true"
        ></i>
        <span>{{ t('specOptional') }}</span>
        <span class="spec-draft-pill tabular-nums" :class="{ configured: hasAnyValue }">
          {{
            configuredCount > 0
              ? t('specTargetsConfigured', { count: configuredCount })
              : t('unset')
          }}
        </span>
      </div>
      <div class="spec-draft-quick-actions">
        <button
          type="button"
          class="spec-draft-btn"
          :disabled="disabled"
          @click.stop.prevent="applyRecommended"
        >
          {{ t('recommended') }}
        </button>
        <button
          v-if="hasAnyValue"
          type="button"
          class="spec-draft-btn"
          :disabled="disabled"
          @click.stop.prevent="clearDraft"
        >
          {{ t('clearSpec') }}
        </button>
      </div>
    </summary>

    <div class="spec-draft-body">
      <p class="spec-draft-hint">{{ t('specOptionalHint') }}</p>
      <div class="spec-draft-grid">
        <label
          v-for="criterion in specCriteria"
          :key="criterion.id"
          class="spec-draft-field"
        >
          <span>{{ t(criterion.id) }} {{ criterion.unit }}</span>
          <input
            type="number"
            :name="`project-spec-${criterion.id}`"
            :step="criterion.id === 'drc' ? '1' : 'any'"
            :min="
              criterion.direction === -1
                ? 0
                : criterion.id === 'frequency'
                  ? 0.000001
                  : undefined
            "
            :disabled="disabled"
            :value="modelValue?.[criterion.target] ?? ''"
            @input="updateNumber(criterion.target, $event)"
          />
        </label>
        <label class="spec-draft-field spec-draft-notes">
          <span>{{ t('notes') }}</span>
          <textarea
            name="project-spec-notes"
            rows="2"
            :disabled="disabled"
            :value="modelValue?.notes ?? ''"
            @input="updateNotes"
          />
        </label>
      </div>
    </div>
  </details>
</template>

<style scoped>
.spec-draft-section {
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: color-mix(in srgb, var(--bg-secondary) 55%, var(--bg-primary));
}

.spec-draft-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 12px;
  list-style: none;
  cursor: pointer;
  user-select: none;
}

.spec-draft-summary::-webkit-details-marker {
  display: none;
}

.spec-draft-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 600;
}

.spec-draft-pill {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
}

.spec-draft-pill.configured {
  background: color-mix(in srgb, var(--accent-color) 14%, var(--bg-primary));
  color: var(--accent-color);
}

.spec-draft-quick-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.spec-draft-btn {
  min-height: 24px;
  padding: 2px 8px;
  border: 1px solid var(--border-color);
  border-radius: 5px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 11.5px;
  cursor: pointer;
}

.spec-draft-btn:hover:not(:disabled) {
  border-color: var(--accent-color);
  background: var(--accent-soft);
}

.spec-draft-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.spec-draft-body {
  display: grid;
  gap: 10px;
  padding: 0 12px 12px;
  border-top: 1px solid var(--border-subtle, var(--border-color));
}

.spec-draft-hint {
  margin: 10px 0 0;
  color: var(--text-secondary);
  font-size: 12px;
}

.spec-draft-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px 10px;
}

.spec-draft-field {
  display: grid;
  gap: 4px;
  color: var(--text-secondary);
  font-size: 12px;
}

.spec-draft-field input,
.spec-draft-field textarea {
  width: 100%;
  min-width: 0;
  padding: 5px 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 12.5px;
}

.spec-draft-notes {
  grid-column: 1 / -1;
}
</style>
