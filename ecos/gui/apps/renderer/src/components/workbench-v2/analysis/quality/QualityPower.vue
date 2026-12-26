<script setup lang="ts">
import { computed } from 'vue'
import type { QualityAnalysisReport } from '@ecos-studio/shared'
import { formatValue as value, type QualityLocale } from './qualityLabels'

type Power = QualityAnalysisReport['evidence']['power']
const props = defineProps<{ power: Power; locale: QualityLocale }>()
const label = (en: string, zh: string) => (props.locale === 'zh' ? zh : en)
const activity = computed(() => ({
  vcd: label('VCD activity', 'VCD 实测活动'),
  default: label('Default activity', '默认翻转活动'),
  unknown: label('Activity source unknown', '翻转活动来源未知'),
}))
const emir = computed(() => props.power.emir)
const model = computed(() => {
  if (emir.value.synthetic) return label('Synthetic model', '合成模型')
  if (emir.value.exploratory) return label('Exploratory analysis', '探索性分析')
  if (emir.value.synthetic == null || emir.value.exploratory == null)
    return label('Model unverified', '模型未核实')
  return label('Reported model', '报告所用模型')
})
const powerMetrics = computed(
  () =>
    [
      [label('Total power', '总功耗'), props.power.totalUw],
      [label('Dynamic', '动态功耗'), props.power.dynamicUw],
      [label('Leakage', '漏电功耗'), props.power.leakageUw],
    ] as const,
)
</script>

<template>
  <div class="qa-section">
    <section class="ea-card">
      <header class="ea-toolbar">
        <h3>{{ label('Power estimate', '功耗估计') }} · {{ power.corner ?? '—' }}</h3>
        <span
          class="ea-pill"
          :data-tone="power.activity === 'vcd' ? 'neutral' : 'warn'"
          >{{ activity[power.activity] }}</span
        >
      </header>
      <dl class="qa-summary">
        <div class="qa-metric" v-for="[name, amount] of powerMetrics" :key="name">
          <dt>{{ name }}</dt>
          <dd>
            <strong>{{ value(amount, 'µW') }}</strong>
          </dd>
        </div>
      </dl>
      <p v-if="power.activity !== 'vcd'" class="qa-note">
        {{
          label(
            'Compare power only under matching activity assumptions and corners.',
            '对比功耗前请核对翻转活动假设与分析角是否一致。',
          )
        }}
      </p>
    </section>

    <section class="ea-card">
      <header class="ea-toolbar">
        <h3>EMIR · {{ label('Coverage and model', '覆盖与模型') }}</h3>
        <span
          class="ea-pill"
          :data-tone="emir.synthetic || emir.exploratory ? 'warn' : 'neutral'"
          >{{ model }}</span
        >
      </header>
      <p v-if="emir.synthetic || emir.exploratory" class="ea-note" data-tone="warn">
        {{
          label(
            'Use these values for exploration only. Foundry signoff requires a qualified model.',
            '这些数据仅供探索。工艺签核需采用经确认的模型。',
          )
        }}
      </p>
      <dl class="qa-summary">
        <div>
          <dt>{{ label('EM violations', 'EM 违例') }}</dt>
          <dd>{{ value(emir.emViolations) }}</dd>
        </div>
        <div v-if="emir.vddWorstDropRatio != null">
          <dt>{{ label('VDD IR drop', 'VDD 压降') }}</dt>
          <dd>{{ value(emir.vddWorstDropRatio * 100, '%') }}</dd>
        </div>
        <div v-if="emir.vssWorstBounceRatio != null">
          <dt>{{ label('VSS ground bounce', 'VSS 地弹') }}</dt>
          <dd>{{ value(emir.vssWorstBounceRatio * 100, '%') }}</dd>
        </div>
        <div v-if="emir.vddWorstDropRatio == null && emir.vssWorstBounceRatio == null">
          <dt>{{ label('IR drop ratio', 'IR 压降比') }}</dt>
          <dd>{{ value(emir.irDropRatio) }}</dd>
        </div>
        <div>
          <dt>{{ label('EM rule coverage', 'EM 规则覆盖率') }}</dt>
          <dd>{{ value(emir.emCoveragePercent, '%') }}</dd>
        </div>
        <div>
          <dt>{{ label('Supply coverage', '供电覆盖率') }}</dt>
          <dd>{{ value(emir.supplyCoveragePercent, '%') }}</dd>
        </div>
      </dl>
    </section>

    <div class="qa-grid">
      <section class="ea-card" v-if="power.groups.length">
        <h3>{{ label('Power groups', '功耗构成') }}</h3>
        <div v-for="(group, i) in power.groups" :key="i">
          <div class="ea-toolbar">
            <strong>{{ group.name }}</strong>
            <span
              >{{ value(group.totalUw, 'µW') }} · {{ value(group.percent, '%') }}</span
            >
          </div>
          <div
            v-if="group.percent != null && group.percent >= 0 && group.percent <= 100"
            class="ea-bar"
            aria-hidden="true"
          >
            <span :style="{ width: group.percent + '%' }" />
          </div>
        </div>
      </section>
      <section class="ea-card" v-if="power.corners.length">
        <h3>{{ label('Power by corner', '逐角功耗') }} · µW</h3>
        <div class="ea-scroll">
          <table>
            <thead>
              <tr>
                <th>{{ label('Corner', '角') }}</th>
                <th>{{ label('Total', '总功耗') }}</th>
                <th>{{ label('Dynamic', '动态') }}</th>
                <th>{{ label('Leakage', '漏电') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(row, i) in power.corners"
                :key="i"
                :class="{ 'ea-highlight': row.name === power.corner }"
              >
                <th>{{ row.name }}</th>
                <td>{{ value(row.totalUw) }}</td>
                <td>{{ value(row.dynamicUw) }}</td>
                <td>{{ value(row.leakageUw) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  </div>
</template>
