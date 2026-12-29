<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { computed, ref, watch } from 'vue'
import {
  buildPpaRecipes,
  intensities,
  type PpaRecipe,
  type RecipeId,
  type RecipeIntensity,
  type RecipeMetrics,
  type RecipeParameter,
} from './ppaRecipes'
import { useWorkbenchI18n } from './workbenchV2I18n'
const props = defineProps<{
  parameters: RecipeParameter[]
  metrics: RecipeMetrics
  selected?: RecipeId
  openRequest?: number
  busy?: boolean
  sweepAvailable?: boolean
}>()
const emit = defineEmits<{
  select: [id: RecipeId]
  fill: [recipe: PpaRecipe]
  fork: [recipe: PpaRecipe]
  sweep: [recipe: PpaRecipe]
}>()
const { w, label } = useWorkbenchI18n()
const details = ref<HTMLDetailsElement | null>(null)
watch(
  [details, () => props.selected, () => props.openRequest],
  ([element, selected, request]) => {
    if (element && (selected || request)) element.open = true
  },
  { flush: 'post' },
)
const intensity = ref<RecipeIntensity>('balanced')
const recipes = computed(() =>
  buildPpaRecipes(props.parameters, props.metrics, intensity.value, label),
)
const selected = computed(
  () =>
    recipes.value.find(({ id }) => id === props.selected) ??
    recipes.value.find(({ recommended }) => recommended) ??
    recipes.value[0],
)
</script>

<template>
  <details ref="details" class="tech-card wb-card">
    <summary>{{ w('recipe') }}</summary>
    <div class="wb-stack recipe">
      <div class="wb-row">
        <button
          v-for="option in recipes"
          :key="option.id"
          class="wb-button"
          :aria-pressed="selected.id === option.id"
          @click="emit('select', option.id)"
        >
          {{ w(option.id) }}
          <span v-if="option.recommended" class="wb-pill wb-good">{{
            w('recommended')
          }}</span>
        </button>
      </div>
      <div class="wb-row">
        <button
          v-for="id in intensities"
          :key="id"
          class="wb-button"
          :aria-pressed="intensity === id"
          @click="intensity = id"
        >
          {{ w(id) }}
        </button>
      </div>
      <div v-if="selected.changes.length" class="wb-table-wrap">
        <table class="wb-table font-mono-tech tabular-nums">
          <thead>
            <tr>
              <th>{{ w('paramCol') }}</th>
              <th>{{ w('current') }} → {{ label('Proposed', '建议值') }}</th>
              <th>{{ w('from') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="change in selected.changes" :key="change.key">
              <th scope="row">{{ change.key }}</th>
              <td>{{ change.current }} → {{ change.proposed }}</td>
              <td>{{ stepTitleFor(change.earliestAffectedStep) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="wb-muted">
        {{
          label(
            'No eligible parameter changes for this recipe.',
            '此方案没有可修改的参数。',
          )
        }}
      </p>
      <p class="wb-warn">{{ selected.tradeoff }}</p>
      <div class="wb-row">
        <button
          class="wb-button wb-primary"
          :disabled="busy || !selected.changes.length"
          @click="emit('fill', selected)"
        >
          {{ w('fill') }}
        </button>
        <button
          class="wb-button"
          :disabled="busy || !selected.changes.length"
          @click="emit('fork', selected)"
        >
          {{ w('experiment') }}
        </button>
        <button
          v-if="sweepAvailable && selected.changes.length"
          class="wb-button"
          :disabled="busy"
          @click="emit('sweep', selected)"
        >
          {{ label('A/B Sweep', 'A/B 参数扫描') }}
        </button>
      </div>
    </div>
  </details>
</template>
<style scoped>
summary {
  cursor: pointer;
  font-weight: 650;
}
.recipe {
  margin-block-start: 8px;
}
</style>
