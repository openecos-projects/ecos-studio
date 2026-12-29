<script setup lang="ts">
import type { EngineeringVerificationSummary } from '@ecos-studio/shared'
import AnalysisCopyText from './AnalysisCopyText.vue'
import { num, pct } from './analysisFormat'
import { useAnalysisI18n } from './analysisI18n'
defineProps<{ lvs: EngineeringVerificationSummary['lvs'] }>()
const { t, label } = useAnalysisI18n()
</script>
<template>
  <div class="ea-split">
    <section class="ea-card">
      <h3>{{ t('entities') }}</h3>
      <div class="ea-scroll">
        <table>
          <thead>
            <tr>
              <th>{{ t('entity') }}</th>
              <th>{{ t('netlist') }}</th>
              <th>DEF</th>
              <th>{{ t('difference') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="e in lvs.entities" :key="e.entity">
              <td>{{ label(e.entity) }}</td>
              <td>{{ num(e.netlist) }}</td>
              <td>{{ num(e.def) }}</td>
              <td class="ea-value" :data-tone="e.difference ? 'bad' : 'good'">
                {{ num(e.difference) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    <section class="ea-card">
      <h3>{{ t('connectivity') }}</h3>
      <div class="ea-scroll">
        <table>
          <thead>
            <tr>
              <th>{{ t('net') }}</th>
              <th>{{ t('open') }}</th>
              <th>{{ t('short') }}</th>
              <th>{{ t('connected') }}</th>
              <th>{{ t('total') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in lvs.connectivity" :key="r.name">
              <td>{{ label(r.name) }}</td>
              <td>{{ num(r.open) }}</td>
              <td>{{ num(r.short) }}</td>
              <td>{{ pct(r.connectedPct) }}</td>
              <td>{{ num(r.total) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <span v-if="lvs.nonRoutingSupplyTotal != null" class="ea-muted"
        >{{ t('ties') }} · {{ num(lvs.nonRoutingSupplyTotal) }}</span
      >
    </section>
  </div>
  <section v-if="lvs.violationCount !== 0" class="ea-card">
    <h3>
      {{ t('faults')
      }}<template v-if="lvs.violationCount == null"> · {{ t('unknown') }}</template>
    </h3>
    <div class="ea-row">
      <span v-for="(count, key) in lvs.violationSummary" :key="key" class="ea-pill"
        >{{ key }} · {{ num(count) }}</span
      >
    </div>
    <span class="ea-muted" v-if="lvs.violationsTruncated">{{ t('truncated') }}</span>
    <div class="ea-scroll">
      <table>
        <thead>
          <tr>
            <th>{{ t('kind') }}</th>
            <th>{{ t('net') }}</th>
            <th>{{ t('detail') }}</th>
            <th>{{ t('coords') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(v, i) in lvs.violations" :key="i">
            <td>{{ v.type }}</td>
            <td><AnalysisCopyText :text="v.net" /></td>
            <td>{{ v.detail }}</td>
            <td><AnalysisCopyText :text="v.bboxUm?.join(', ') ?? ''" /></td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
