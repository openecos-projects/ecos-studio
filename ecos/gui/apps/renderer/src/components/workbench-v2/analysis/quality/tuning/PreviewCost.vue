<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { computed } from 'vue'
import { duration } from '../../analysisFormat'
import { formatValue } from '../qualityLabels'
import { useTuningLabels } from './tuningLabels'
import type { TuningProps, TuningReport } from './tuningModel'

const props = defineProps<{
  locale: TuningProps['locale']
  preview: TuningReport['parameters']['preview']
}>()
const emit = defineEmits<{ resource: [step: string] }>()
const { t } = useTuningLabels(props)
const cost = computed(() => props.preview.cost)
const estimates = computed(() => cost.value.estimates ?? [])
const matched = computed(() => estimates.value.filter((row) => row.matched).length)
</script>

<template>
  <section class="qt-panel ea-stack">
    <header class="ea-toolbar">
      <h4>{{ t('Estimated recomputation cost', '重算代价参考') }}</h4>
      <span class="qt-note">
        {{ t('Steps with both readings', '耗时和内存均有记录') }}
        {{ cost.coveredSteps.length }} / {{ preview.affected.length }}
      </span>
    </header>
    <div class="ea-row">
      <span
        >{{ t('Sequential time', '串行时间') }}
        <strong>{{ duration(cost.elapsedSeconds) }}</strong></span
      >
      <span
        >{{ t('Peak RSS', '峰值 RSS') }}
        <strong>{{ formatValue(cost.peakRssMiB, 'MiB') }}</strong></span
      >
      <span v-if="estimates.length" class="ea-pill">
        {{ t('Target settings matched', '命中修改后配置') }} {{ matched }} /
        {{ preview.affected.length }}
      </span>
    </div>
    <div v-if="cost.missingSteps.length" class="ea-value" data-tone="warn">
      {{
        t(
          'Incomplete estimate. Missing time or memory',
          '预估不完整，以下步骤缺少耗时或内存记录',
        )
      }}
      ·
      <code>{{ cost.missingSteps.map(stepTitleFor).join(', ') }}</code>
    </div>
    <span class="qt-note">
      {{
        t(
          'Time sums step medians. Memory uses the largest step P90. Only available readings contribute. A single sample, unverified builds or different hosts can limit accuracy.',
          '耗时取各步中位数之和，内存取各步峰值 P90 的最大值。仅计已记录的读数。单次样本、未核验的构建或不同主机环境都会影响准确性。',
        )
      }}
    </span>
    <details v-if="estimates.length">
      <summary>{{ t('Step estimates and sources', '分步预估与样本来源') }}</summary>
      <div class="ea-muted">
        {{
          t(
            'ECC first looks for matching effective inputs through each step, including the edited settings. Other project measurements serve as references. Select a step for its wider history.',
            'ECC 优先匹配从起点到该步骤的生效输入和修改后的参数。未命中时参考本项目的历史数据。选择步骤可查看该步总体分布。',
          )
        }}
      </div>
      <div class="ea-scroll">
        <table :aria-label="t('Step estimates and sources', '分步预估与样本来源')">
          <thead>
            <tr>
              <th>{{ t('Step', '步骤') }}</th>
              <th>{{ t('Reference', '参考依据') }}</th>
              <th>{{ t('Median time', '耗时中位数') }}</th>
              <th>{{ t('Peak RSS', '峰值 RSS') }} P90</th>
              <th class="ea-left">{{ t('Source workspaces', '来源工作区') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in estimates" :key="row.step">
              <th scope="row" class="qt-wrap">
                <button type="button" class="ea-link" @click="emit('resource', row.step)">
                  {{ stepTitleFor(row.step) }}
                </button>
              </th>
              <td>
                <span v-if="row.matched">{{ t('Target settings', '修改后配置') }}</span>
                <span v-else-if="row.sourceIds.length">{{
                  t('Project history', '历史参考')
                }}</span>
                <span v-else class="ea-muted">{{ t('No sample', '暂无样本') }}</span>
                <span v-if="row.sourceIds.length === 1" class="qt-note">{{
                  t('Single sample', '单次参考')
                }}</span>
              </td>
              <td>{{ duration(row.elapsedSeconds) }}</td>
              <td>{{ formatValue(row.peakRssMiB, 'MiB') }}</td>
              <td class="qt-wrap ea-left">
                <code>{{ row.sourceIds.join(', ') || '—' }}</code>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
    <span v-else-if="cost.estimates" class="qt-note">{{
      t('No step samples available.', '暂无分步样本。')
    }}</span>
  </section>
</template>
