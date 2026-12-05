<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  analyzeParameterSensitivity,
  sensitivityMetrics,
  type SensitivityMetric,
  type SensitivityWorkspace,
} from './parameterSensitivity'
import { useProjectHubI18n } from './projectHubI18n'

const props = defineProps<{ workspaces: readonly SensitivityWorkspace[] }>()
const t = useProjectHubI18n()
const target = ref<SensitivityMetric>('setupWnsNs')
const rows = computed(() => analyzeParameterSensitivity(props.workspaces, target.value))
</script>

<template>
  <section>
    <div class="hub-row hub-between">
      <h2>{{ t('sensitivity') }}</h2>
      <label class="hub-field">
        <span>{{ t('metric') }}</span>
        <select v-model="target">
          <option v-for="(metric, key) in sensitivityMetrics" :key="key" :value="key">
            {{ t(metric.label) }}
          </option>
        </select>
      </label>
    </div>
    <p v-if="!rows.length" class="hub-note">{{ t('sensitivityEmpty') }}</p>
    <div v-else class="hub-table-scroll">
      <table class="hub-table">
        <thead>
          <tr>
            <th scope="col">{{ t('parameter') }}</th>
            <th scope="col">{{ t('testedRange') }}</th>
            <th scope="col" :title="t('impactScoreHint')">{{ t('impactScore') }}</th>
            <th scope="col">{{ t('direction') }}</th>
            <th scope="col">{{ t('samples') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.key">
            <th class="font-mono-tech" scope="row">{{ row.key }}</th>
            <td class="tabular-nums">{{ row.min }} → {{ row.max }}</td>
            <td>
              <meter
                class="hub-impact-meter"
                min="0"
                max="1"
                :value="row.impactScore"
                :aria-label="t('impactScore')"
              />
              <span class="tabular-nums">{{ Math.round(row.impactScore * 100) }}%</span>
            </td>
            <td>
              {{
                row.direction
                  ? t(row.direction, { metric: t(sensitivityMetrics[target].label) })
                  : t('noTrend')
              }}
            </td>
            <td class="tabular-nums">{{ row.sampleCount }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
