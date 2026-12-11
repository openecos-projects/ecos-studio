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
  readonly?: boolean
  compact?: boolean
  hideSummaryMetrics?: boolean
  showActions?: boolean
}>()
const emit = defineEmits<{
  save: [targets: DesignSpecTargets]
  'navigate-action': [action: SpecActionKind, id: string]
}>()
const t = useProjectHubI18n()
const editing = ref(false)
const expanded = ref(false)
const draft = ref<DesignSpecTargets>({})
const score = computed(() => evaluateDesignSpec(props.targets, props.metrics))
const isEditing = computed(() => !props.readonly && editing.value)
const summarized = computed(() => props.compact && !isEditing.value && !expanded.value)
const shortLabels = {
  frequency: 'fmax',
  setup: 'setupShort',
  hold: 'holdShort',
  area: 'areaShort',
  drc: 'drcShort',
  power: 'power',
  'ir-drop': 'ir-drop',
} as const
watch(
  () => props.targets,
  (targets) => {
    if (!editing.value) draft.value = { ...targets }
  },
  { immediate: true },
)
watch(
  () => props.readonly,
  (readonly) => {
    if (readonly) editing.value = false
  },
)

function enableRecommended() {
  if (props.readonly) return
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
  if (props.readonly) return
  emit('save', { ...draft.value })
  editing.value = false
}
</script>

<template>
  <section class="hub-card tech-card" :class="{ 'spec-compact': summarized }">
    <header class="hub-row hub-between" :class="{ 'spec-summary': summarized }">
      <h2>{{ t('spec') }}</h2>
      <span class="hub-pill tabular-nums" :data-tone="score.overall">
        {{ t(score.overall) }}
        <template v-if="score.overall === 'pass' || score.overall === 'gap' || !compact">
          {{ score.passed }}/{{ score.total }}
        </template>
      </span>
      <div
        v-if="summarized && !hideSummaryMetrics && score.items.length"
        class="spec-metrics"
      >
        <span
          v-for="item in score.items"
          :key="item.id"
          class="hub-pill spec-metric tabular-nums"
          :data-tone="item.status"
        >
          <span class="spec-dot" role="img" :aria-label="t(item.status)" />
          <span class="spec-target"
            >{{ t(shortLabels[item.id]) }} {{ item.targetText }}</span
          >
          <span v-if="item.deltaText">({{ item.deltaText }})</span>
          <button
            v-if="item.advice && showActions"
            class="spec-action"
            type="button"
            :title="t(`${item.id}Advice`)"
            @click="emit('navigate-action', item.actionKind, item.id)"
          >
            {{ t(item.actionKind) }}
          </button>
        </span>
      </div>
      <div class="hub-row spec-controls">
        <button
          v-if="compact && !isEditing"
          type="button"
          :aria-expanded="expanded"
          @click="expanded = !expanded"
        >
          {{ t(expanded ? 'collapse' : 'expand') }}
        </button>
        <button
          v-if="!readonly && !isEditing"
          type="button"
          :disabled="disabled"
          @click="editing = true"
        >
          {{ t('edit') }}
        </button>
        <button
          v-if="!readonly && !isEditing && !summarized"
          type="button"
          :disabled="disabled"
          @click="enableRecommended"
        >
          {{ t('recommended') }}
        </button>
      </div>
    </header>
    <form v-if="isEditing" class="hub-form" @submit.prevent="save">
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
    <div v-else-if="!summarized && score.items.length" class="hub-table-scroll">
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
    <p v-if="!isEditing && !summarized && targets?.notes" class="hub-note">
      {{ targets.notes }}
    </p>
  </section>
</template>

<style scoped>
.spec-compact {
  min-height: 42px;
  padding: 5px 8px;
}

.spec-summary,
.spec-summary .spec-controls {
  gap: 6px;
}

.spec-controls {
  margin-inline-start: auto;
}

.spec-summary button {
  min-height: 24px;
  padding-block: 0;
  font-size: 11px;
}

.spec-metrics {
  display: flex;
  flex: 1 1 0;
  min-width: min(100%, 20rem);
  flex-wrap: wrap;
  gap: 4px;
}

.spec-metric {
  padding-inline: 6px;
}

.spec-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.spec-target {
  color: var(--text-primary);
}

.spec-metric .spec-action {
  min-height: 0;
  padding: 0;
  border: 0;
  color: inherit;
  background: transparent;
  text-decoration: underline;
}
</style>
