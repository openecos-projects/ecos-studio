<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import type { ProjectManifest } from '@ecos-studio/shared'
import {
  physicalConstraintFields,
  readPhysicalConstraints,
  validatePhysicalConstraints,
  type PhysicalConstraintDraft,
  type PhysicalConstraintPatch,
} from './physicalConstraints'
import { useProjectHubI18n } from './projectHubI18n'

const props = defineProps<{
  manifest: ProjectManifest
  workspaceId: string
  disabled: boolean
}>()
const emit = defineEmits<{
  fork: [patch: PhysicalConstraintPatch]
  openSources: []
}>()
const t = useProjectHubI18n()
const id = useId()
const original = computed(() =>
  readPhysicalConstraints(props.manifest, props.workspaceId),
)
const draft = ref<PhysicalConstraintDraft>({})
const validation = computed(() =>
  validatePhysicalConstraints(original.value, draft.value),
)
const canFork = computed(
  () =>
    !props.disabled &&
    validation.value.valid &&
    Object.keys(validation.value.patch).length > 0,
)

function edit(key: keyof PhysicalConstraintDraft, event: Event) {
  const input = event.target as HTMLInputElement
  draft.value[key] = input.value
}

function fieldError(key: keyof PhysicalConstraintDraft) {
  const error = validation.value.errors[key]
  if (!error) return ''
  return t(error.key, 'min' in error ? { min: error.min, max: error.max } : undefined)
}

function fork() {
  if (canFork.value) emit('fork', validation.value.patch)
}
</script>

<template>
  <section class="hub-card hub-physical-constraints" :aria-labelledby="`${id}-title`">
    <h2 :id="`${id}-title`">{{ t('physicalConstraints') }}</h2>
    <form class="hub-stack" novalidate @submit.prevent="fork">
      <div class="hub-form hub-constraint-fields">
        <div
          v-for="{ key, label } in physicalConstraintFields"
          :key="key"
          class="hub-field"
        >
          <template v-if="key === 'design.frequency_mhz' && original.hasSdc">
            <span>{{ t(label) }}</span>
            <button type="button" class="hub-constraint-sdc" @click="emit('openSources')">
              {{ t('frequencyFromSdc') }}
            </button>
          </template>
          <template v-else>
            <label :for="`${id}-${key}`">{{ t(label) }}</label>
            <input
              :id="`${id}-${key}`"
              :name="key"
              type="text"
              inputmode="decimal"
              autocomplete="off"
              class="font-mono-tech"
              :value="draft[key] ?? original.values[key] ?? ''"
              :placeholder="t('unset')"
              :disabled="disabled"
              :aria-invalid="Boolean(validation.errors[key])"
              :aria-describedby="
                validation.errors[key] ? `${id}-${key}-error` : undefined
              "
              @input="edit(key, $event)"
            />
            <span
              v-if="validation.errors[key]"
              :id="`${id}-${key}-error`"
              class="hub-error"
            >
              {{ fieldError(key) }}
            </span>
          </template>
        </div>
      </div>
      <div class="hub-row hub-constraint-actions">
        <button
          type="button"
          :disabled="disabled || !Object.keys(draft).length"
          @click="draft = {}"
        >
          {{ t('resetConstraints') }}
        </button>
        <button type="submit" :disabled="!canFork">{{ t('forkWithConstraints') }}</button>
      </div>
    </form>
  </section>
</template>
