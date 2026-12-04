<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { DesignSpecTargets } from '@ecos-studio/shared'
import {
  evaluateDesignSpec,
  specCriteria,
  type SpecActionKind,
  type SpecActualMetrics,
} from './specContract'
import { useProjectHubI18n } from './projectHubI18n'

const props = defineProps<{
  targets: DesignSpecTargets | null
  metrics: SpecActualMetrics
  frequencyMhz?: number | null
  disabled?: boolean
  compact?: boolean
  showActions?: boolean
}>()
const emit = defineEmits<{
  save: [targets: DesignSpecTargets]
  'navigate-action': [action: SpecActionKind, id: string]
}>()
const t = useProjectHubI18n()
const editing = ref(false)
const draft = ref<DesignSpecTargets>({})
const score = computed(() => evaluateDesignSpec(props.targets, props.metrics))
watch(
  () => props.targets,
  (targets) => {
    if (!editing.value) draft.value = { ...targets }
  },
  { immediate: true },
)

function enableRecommended() {
  emit('save', {
    targetFrequencyMhz: props.targets?.targetFrequencyMhz ?? props.frequencyMhz ?? 100,
    minSetupWnsNs: 0,
    minHoldWnsNs: 0,
    maxDrcCount: 0,
  })
}

function editTarget(key: (typeof specCriteria)[number]['target'], event: Event) {
  const input = event.target as HTMLInputElement
  draft.value[key] = input.value === '' ? null : input.valueAsNumber
}

function cancel() {
  draft.value = { ...props.targets }
  editing.value = false
}

function save() {
  emit('save', { ...draft.value })
  editing.value = false
}
</script>

<template>
  <section class="hub-card tech-card">
    <header class="hub-row hub-between">
      <h2>{{ t('spec') }}</h2>
      <div class="hub-row">
        <span class="hub-pill tabular-nums" :data-tone="score.overall"
          >{{ t(score.overall) }} · {{ score.passed }}/{{ score.total }}</span
        >
        <button
          v-if="!editing && !compact"
          type="button"
          :disabled="disabled"
          @click="editing = true"
        >
          {{ t('edit') }}
        </button>
        <button
          v-if="!editing"
          type="button"
          :disabled="disabled"
          @click="enableRecommended"
        >
          {{ t('recommended') }}
        </button>
      </div>
    </header>
    <form v-if="editing" class="hub-form" @submit.prevent="save">
      <label v-for="criterion in specCriteria" :key="criterion.id">
        <span>{{ t(criterion.id) }} {{ criterion.unit }}</span>
        <input
          type="number"
          :step="criterion.id === 'drc' ? '1' : 'any'"
          :min="
            criterion.direction === -1
              ? 0
              : criterion.id === 'frequency'
                ? 0.000001
                : undefined
          "
          :value="draft[criterion.target] ?? ''"
          @input="editTarget(criterion.target, $event)"
        />
      </label>
      <label class="hub-span"
        ><span>{{ t('notes') }}</span
        ><textarea v-model="draft.notes" rows="2" />
      </label>
      <div class="hub-row hub-span">
        <button type="submit" :disabled="disabled">{{ t('save') }}</button>
        <button type="button" @click="cancel">
          {{ t('cancel') }}
        </button>
      </div>
    </form>
    <div v-else-if="score.items.length" class="hub-table-scroll">
      <table class="hub-table">
        <thead>
          <tr>
            <th>{{ t('metric') }}</th>
            <th>{{ t('target') }}</th>
            <th>{{ t('actual') }}</th>
            <th>{{ t('delta') }}</th>
            <th>{{ t('verdict') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in score.items" :key="item.id">
            <th scope="row">{{ t(item.id) }}</th>
            <td class="tabular-nums">{{ item.targetText }}</td>
            <td class="tabular-nums">{{ item.actualText }}</td>
            <td>
              <span class="hub-pill tabular-nums" :data-tone="item.status">{{
                item.deltaText || '—'
              }}</span>
            </td>
            <td>
              <button
                v-if="item.advice && (!compact || showActions)"
                type="button"
                :title="t(`${item.id}Advice`)"
                @click="emit('navigate-action', item.actionKind, item.id)"
              >
                {{ t(item.actionKind) }}
              </button>
              <span v-else>{{ t(item.status) }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="!editing && targets?.notes" class="hub-note">{{ targets.notes }}</p>
  </section>
</template>
