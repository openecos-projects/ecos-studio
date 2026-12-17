<script setup lang="ts">
import { computed } from 'vue'
import type { WorkspacePhaseTable } from '@ecos-studio/shared'
import { useI18n } from '@/i18n'

const props = defineProps<{
  rows: WorkspacePhaseTable['rows']
  title: string
  total: number
}>()
const { locale } = useI18n()
const fields: Record<string, [string, string]> = {
  clock: ['Clock', '时钟'],
  sink_count: ['Sinks', '负载端数'],
  target_skew_ns: ['Target skew (ns)', '目标偏斜 (ns)'],
  initial_skew_ns: ['Initial skew (ns)', '初始偏斜 (ns)'],
  optimized_skew_ns: ['Final skew (ns)', '优化后偏斜 (ns)'],
  max_insertion_latency_ns: ['Max latency (ns)', '最大插入延迟 (ns)'],
  target_met: ['Target met', '达标'],
  sta_corner: ['STA corner', 'STA 工艺角'],
  rc_corner: ['RC corner', 'RC 工艺角'],
  availability: ['Availability', '可用性'],
  reason: ['Reason', '原因'],
  total_capacitance_ff: ['Total C (fF)', '总电容 (fF)'],
  coupling_capacitance_ff: ['Coupling C (fF)', '耦合电容 (fF)'],
  total_resistance_ohm: ['Total R (Ω)', '总电阻 (Ω)'],
  net: ['Net', '网络'],
  ideal_voltage_v: ['Nominal (V)', '标称电压 (V)'],
  voltage_v: ['Voltage (V)', '电压 (V)'],
  drop_mv: ['Drop (mV)', '压降 (mV)'],
  drop_percent: ['Drop (%)', '压降 (%)'],
  x_um: ['X (µm)', 'X (µm)'],
  y_um: ['Y (µm)', 'Y (µm)'],
  layer: ['Layer', '图层'],
  violations: ['Violations', '违例数'],
  entity: ['Entity', '实体'],
  netlist: ['Netlist', '网表'],
  def: ['DEF', 'DEF'],
  difference: ['Difference', '差值'],
}
const columns = computed(() => [
  ...new Set(props.rows.flatMap((row) => Object.keys(row))),
])
function cell(key: string, value: string | number | boolean | undefined) {
  const zh = locale.value === 'zh-CN'
  if (value == null || value === '') return '—'
  if (typeof value === 'boolean') return value ? (zh ? '是' : 'Yes') : zh ? '否' : 'No'
  if (zh && key === 'availability') {
    if (value === 'available') return '可用'
    if (value === 'missing') return '缺失'
    if (value === 'unparseable') return '无法解析'
  }
  return typeof value === 'number' && !Number.isInteger(value)
    ? Number(value.toPrecision(6))
    : value
}
</script>
<template>
  <div class="phase-table">
    <h5>
      {{ title }} <span>{{ rows.length }} / {{ total }}</span>
    </h5>
    <div class="table-scroll" tabindex="0" role="region" :aria-label="title">
      <table :aria-label="title">
        <thead>
          <tr>
            <th v-for="key in columns" :key="key" scope="col">
              {{ fields[key]?.[locale === 'zh-CN' ? 1 : 0] ?? key.replace(/_/g, ' ') }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, i) in rows" :key="i">
            <td v-for="key in columns" :key="key">{{ cell(key, row[key]) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
<style scoped>
.phase-table {
  margin: 6px 10px 10px;
  min-width: 0;
}
h5 {
  font: inherit;
  font-weight: 600;
  margin: 0 0 6px;
}
h5 span {
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 400;
  margin-inline-start: 4px;
}
.table-scroll {
  max-height: 185px;
  overflow: auto;
  border: 1px solid var(--border-color);
  border-radius: 5px;
}
table {
  width: 100%;
  border-spacing: 0;
  font-size: 11px;
  white-space: nowrap;
}
td,
th {
  height: 26px;
  padding: 0 9px;
  text-align: end;
}
td:first-child,
th:first-child {
  text-align: start;
}
th {
  position: sticky;
  top: 0;
  font-weight: 600;
  color: var(--text-secondary);
  background: var(--bg-tertiary);
}
td {
  user-select: text;
  border-top: 1px solid var(--border-subtle, var(--border-color));
}
</style>
