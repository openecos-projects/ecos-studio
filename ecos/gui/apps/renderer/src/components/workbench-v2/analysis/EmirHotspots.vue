<script setup lang="ts">
import type { EngineeringPowerIntegrity } from '@ecos-studio/shared'
import { useAnalysisI18n } from './analysisI18n'
import { current, mv, pct, unit } from './analysisFormat'
import AnalysisCopyText from './AnalysisCopyText.vue'
defineProps<{ emir: EngineeringPowerIntegrity['emir'] }>()
const { t } = useAnalysisI18n()
</script>
<template>
  <div class="ea-split">
    <section class="ea-card">
      <h3>{{ t('irTable') }}</h3>
      <div class="ea-scroll" v-if="emir.topIrHotspots.length">
        <table>
          <thead>
            <tr>
              <th
                v-for="k in ['drop', 'voltage', 'net', 'layer', 'coords'] as const"
                :key="k"
              >
                {{ t(k) }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, i) in emir.topIrHotspots" :key="i">
              <td>{{ mv(r.dropMv) }}<br />{{ pct(r.dropPercent) }}</td>
              <td>{{ unit(r.voltageV, 'V', 5) }} / {{ unit(r.idealVoltageV, 'V') }}</td>
              <td><AnalysisCopyText :text="r.net" /></td>
              <td>{{ r.layer }}</td>
              <td><AnalysisCopyText :text="r.xUm + ', ' + r.yUm" /></td>
            </tr>
          </tbody>
        </table>
      </div>
      <span v-else class="ea-muted">{{ t('empty') }}</span>
    </section>
    <section class="ea-card">
      <h3>{{ t('emTable') }}</h3>
      <div class="ea-scroll" v-if="emir.topEmHotspots.length">
        <table>
          <thead>
            <tr>
              <th>EM %</th>
              <th
                v-for="k in ['current', 'net', 'layer', 'width', 'coords'] as const"
                :key="k"
              >
                {{ t(k) }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, i) in emir.topEmHotspots" :key="i">
              <td
                class="ea-value"
                :data-tone="
                  r.emRatioPercent > (emir.emSummary?.thresholdPercent ?? 100)
                    ? 'bad'
                    : undefined
                "
              >
                {{ pct(r.emRatioPercent) }}
              </td>
              <td>{{ current(r.currentA) }}</td>
              <td><AnalysisCopyText :text="r.net" /></td>
              <td>{{ r.layer }}</td>
              <td>{{ unit(r.widthUm, 'µm') }}</td>
              <td>
                <AnalysisCopyText :text="r.x1Um + ', ' + r.y1Um" /><template
                  v-if="r.x2Um != null && r.y2Um != null"
                  ><br /><AnalysisCopyText :text="r.x2Um + ', ' + r.y2Um"
                /></template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <span v-else class="ea-muted">{{ t('empty') }}</span>
    </section>
  </div>
</template>
