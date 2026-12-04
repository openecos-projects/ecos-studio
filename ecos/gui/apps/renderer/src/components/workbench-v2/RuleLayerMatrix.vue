<script setup lang="ts">
import { computed } from 'vue'
import type { DrcLayerTypeMatrix } from '@/components/flow-insights/flowInsightsData'
import { buildDrcRuleLayerMatrix } from './engineeringAnalysisModels'
import { useWorkbenchI18n } from './workbenchV2I18n'
const props = defineProps<{ model: DrcLayerTypeMatrix | null; canLocate: boolean }>()
const emit = defineEmits<{ locate: [rule: string, layer: string] }>()
const matrix = computed(() => buildDrcRuleLayerMatrix(props.model))
const { w } = useWorkbenchI18n()
</script>
<template>
  <section v-if="matrix.rows.length" class="tech-card wb-card wb-table-wrap">
    <table class="wb-table tabular-nums">
      <caption>
        {{
          w('rule')
        }}
        ×
        {{
          w('layer')
        }}
      </caption>
      <thead>
        <tr>
          <th scope="col">{{ w('rule') }}</th>
          <th v-for="layer in matrix.columns" :key="layer" scope="col">{{ layer }}</th>
          <th scope="col">{{ w('total') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in matrix.rows" :key="row.rule">
          <th scope="row">{{ row.rule }}</th>
          <td v-for="(count, index) in row.cells" :key="matrix.columns[index]">
            <button
              class="wb-button heat"
              :disabled="!count || !canLocate"
              :aria-label="`${row.rule} · ${matrix.columns[index]} · ${count}`"
              :style="{
                '--density': `${matrix.maxCellCount ? (45 * count) / matrix.maxCellCount : 0}%`,
              }"
              @click="emit('locate', row.rule, matrix.columns[index])"
            >
              {{ count }}
            </button>
          </td>
          <td>{{ row.total }}</td>
        </tr>
      </tbody>
    </table>
  </section>
</template>
<style scoped>
.heat {
  background: color-mix(in srgb, var(--error-color) var(--density), var(--bg-secondary));
  width: 100%;
}
</style>
