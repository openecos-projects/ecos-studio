<script setup lang="ts">
import { computed } from 'vue'
import type { EngineeringVerificationSummary } from '@ecos-studio/shared'
import { basename, num } from './analysisFormat'
import { useAnalysisI18n } from './analysisI18n'
const props = defineProps<{ lec: EngineeringVerificationSummary['lec'] }>()
const { t } = useAnalysisI18n()
const rows = computed(() => {
  const l = props.lec
  return [
    { name: t('golden'), pi: l.piCountGolden, po: l.poCountGolden },
    { name: t('gateNet'), pi: l.piCountGate, po: l.poCountGate },
    { name: t('common'), pi: l.commonInputs, po: l.commonOutputs },
    { name: t('diff0'), pi: l.diff0Inputs, po: l.diff0Outputs, diff: true },
    { name: t('diff1'), pi: l.diff1Inputs, po: l.diff1Outputs, diff: true },
  ]
})
function digest(kind: 'golden' | 'gate') {
  const line = props.lec.reportExcerpt.find((line) =>
    new RegExp('\\b' + kind + '\\b.*sha-?256', 'i').test(line),
  )
  const hash = line?.match(/\b[a-f\d]{64}\b/i)?.[0]
  return hash ? ' · SHA256 ' + hash.slice(0, 12) + '…' : ''
}
</script>
<template>
  <div
    class="ea-note ea-value"
    :data-tone="lec.proven ? 'good' : lec.status === 'failed' ? 'bad' : 'warn'"
  >
    {{ t(lec.status) }} <span v-if="lec.satResult">({{ lec.satResult }})</span>
  </div>
  <section class="ea-card">
    <div class="ea-row">
      <span
        >{{ t('golden') }} · {{ basename(lec.goldenVerilog) }}{{ digest('golden') }}</span
      ><span
        >{{ t('gateNet') }} · {{ basename(lec.gateVerilog) }}{{ digest('gate') }}</span
      >
    </div>
    <h3>{{ t('alignment') }}</h3>
    <div class="ea-scroll">
      <table>
        <thead>
          <tr>
            <th>{{ t('netlist') }}</th>
            <th>PI</th>
            <th>PO</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.name">
            <td>{{ r.name }}</td>
            <td
              v-for="key in ['pi', 'po'] as const"
              :key="key"
              class="ea-value"
              :data-tone="r.diff && r[key] ? 'bad' : undefined"
            >
              {{ num(r[key]) }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <details v-if="lec.reportExcerpt.length">
      <summary>{{ t('report') }}</summary>
      <pre>{{ lec.reportExcerpt.join('\n') }}</pre>
    </details>
  </section>
</template>
