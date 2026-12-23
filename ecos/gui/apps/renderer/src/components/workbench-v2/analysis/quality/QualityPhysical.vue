<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { QualityAnalysisReport } from '@ecos-studio/shared'
import type { QualityLocation } from './useQualityReport'
import {
  formatValue as value,
  qualityLabel,
  qualityTone,
  type QualityLocale,
} from './qualityLabels'
import QualityRegions from './QualityRegions.vue'

type Physical = QualityAnalysisReport['evidence']['physical']
const props = defineProps<{
  physical: Physical
  initialCheck?: 'drc' | 'lvs'
  locale: QualityLocale
  disabled: boolean
}>()
const emit = defineEmits<{ locate: [target: QualityLocation] }>()
const label = (en: string, zh: string) => (props.locale === 'zh' ? zh : en)
const checks = ['drc', 'lvs'] as const
const check = ref<(typeof checks)[number]>('drc')
const detail = computed(() => props.physical[check.value])
const groupIndex = ref<number>()
const group = computed(() =>
  groupIndex.value == null ? undefined : detail.value.groups[groupIndex.value],
)
function matches(marker: { rule: string; layer: string | null }) {
  return (
    !group.value ||
    (group.value.rule === marker.rule && group.value.layer === marker.layer)
  )
}
const regions = computed(() => detail.value.regions.filter(matches))
const samples = computed(() => detail.value.samples.filter(matches))
const units = computed(() => {
  const factor = detail.value.dbuPerMicron
  return factor != null && factor > 0 ? factor : null
})
const routing = computed(() => props.physical.routing)
const antenna = computed(() => props.physical.antenna)
watch(
  () => props.physical,
  (data) => {
    check.value =
      props.initialCheck ?? (!data.drc.total && data.lvs.total ? 'lvs' : 'drc')
  },
  { immediate: true },
)
watch(detail, () => {
  groupIndex.value = undefined
})

function locate(rule: string, layer: string | null) {
  emit('locate', { kind: 'drc', rule, layer })
}
</script>

<template>
  <div class="qa-section">
    <div class="qa-grid">
      <button
        v-for="id in checks"
        :key="id"
        class="ea-btn qa-violation"
        type="button"
        :data-check="id"
        :aria-pressed="check === id"
        @click="check = id"
      >
        <span class="ea-toolbar">
          <strong>{{ id.toUpperCase() }} · {{ value(physical[id].total) }}</strong>
          <span
            class="ea-pill"
            :data-tone="
              physical[id].detail === 'complete'
                ? 'neutral'
                : qualityTone(physical[id].detail)
            "
            >{{
              physical[id].detail === 'complete'
                ? label('All markers inspected', '明细已核查')
                : qualityLabel(locale, physical[id].detail)
            }}</span
          >
        </span>
        <span class="ea-muted">
          {{ label('Inspected markers', '已核查标记') }}
          {{ value(physical[id].inspected) }} · {{ label('Example rows', '返回样例') }}
          {{ physical[id].samples.length }}
        </span>
      </button>
    </div>
    <section class="ea-card">
      <header class="ea-toolbar">
        <h3>{{ check.toUpperCase() }} · {{ label('Rules and layers', '规则与层') }}</h3>
        <div class="ea-row">
          <button
            type="button"
            v-if="group"
            class="ea-btn"
            @click="groupIndex = undefined"
          >
            {{ label('Clear filter', '清除筛选') }}
          </button>
          <button
            v-if="check === 'lvs' && detail.samples.length"
            type="button"
            class="ea-btn"
            :disabled="disabled || detail.detail === 'conflict'"
            @click="emit('locate', { kind: 'lvs' })"
          >
            {{ label('Open LVS overlay', '打开 LVS 版图标记') }} ↗
          </button>
        </div>
      </header>
      <div v-if="detail.truncated || detail.detail !== 'complete'" class="qa-note">
        {{
          label(
            'Only the available details are shown. The sample size cannot establish a total.',
            '明细可能只覆盖部分标记，样例数不能代替报告总数。',
          )
        }}
        <span v-if="detail.detail === 'conflict'">{{
          label('Count sources disagree.', '计数来源存在冲突。')
        }}</span>
      </div>
      <div v-if="detail.groups.length" class="ea-scroll">
        <table>
          <thead>
            <tr>
              <th>{{ label('Filter by rule', '按规则筛选') }}</th>
              <th>{{ label('Layer', '层') }}</th>
              <th>{{ label('Count', '数量') }}</th>
              <th>{{ label('Same-net overlaps', '跨检查同网重叠') }}</th>
              <th v-if="check === 'drc'">{{ label('Layout', '版图') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(row, i) of detail.groups"
              :key="i"
              :aria-selected="groupIndex === i"
            >
              <th scope="row" class="qa-text">
                <button
                  type="button"
                  class="ea-link"
                  :aria-pressed="groupIndex === i"
                  @click="groupIndex = groupIndex === i ? undefined : i"
                >
                  {{ row.rule }}
                </button>
              </th>
              <td>{{ row.layer ?? '—' }}</td>
              <td>{{ value(row.count) }}</td>
              <td>{{ value(row.relatedCount) }}</td>
              <td v-if="check === 'drc'">
                <button
                  type="button"
                  class="ea-link"
                  data-action="locate-drc"
                  :disabled="disabled || detail.detail === 'conflict' || !row.rule"
                  @click="locate(row.rule, row.layer)"
                >
                  {{ label('Locate', '定位') }} ↗
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="qa-note">
        {{ label('No rule details in this report.', '报告未提供规则明细。') }}
      </p>
      <p v-if="detail.groups.some((row) => row.relatedCount != null)" class="ea-muted">
        {{
          label(
            'A match requires the same set of nets and overlapping DRC and LVS boxes. A common cause still needs verification.',
            'DRC 与 LVS 的网络集合相同且区域相交时记录重叠。是否同一根因仍需核查。',
          )
        }}
      </p>
      <div v-if="group" class="ea-row">
        <strong>{{ group.rule }}</strong>
        <span>{{ group.layer }}</span>
      </div>
      <aside v-if="detail.placement" class="qa-note">
        <strong
          >{{
            label(
              'All groups · marker centers in EGR overflow cells',
              '本检查全部标记中点落入早期 EGR 溢出格',
            )
          }}
          · {{ detail.placement.overflow }} / {{ detail.placement.mapped }}</strong
        >
        <p>
          {{ label('Overflow cells', '溢出网格') }} ·
          {{ detail.placement.overflowCells }} / {{ detail.placement.cells }} ·
          {{
            label(
              'Spatial association only. Check post-route measurements. Early overflow alone does not establish a routing failure or a need for more area.',
              '仅作空间关联。请核对布线后实测，不能仅凭早期溢出判定布线失败或需要扩面积。',
            )
          }}
        </p>
      </aside>
      <QualityRegions
        v-if="regions.length"
        :regions="regions"
        :scale="units"
        :locale="locale"
      />
      <div class="ea-scroll" v-if="samples.length">
        <table>
          <thead>
            <tr>
              <th>{{ label('Example', '样例') }}</th>
              <th>{{ label('Layer', '层') }}</th>
              <th class="ea-left">{{ label('Nets', '网络') }}</th>
              <th>{{ label('Bounds', '边界框') }} ({{ units ? 'µm' : 'DBU' }})</th>
              <th>
                {{ check === 'drc' ? 'LVS' : 'DRC' }} · {{ label('Matches', '关联数') }}
              </th>
              <th v-if="detail.placement">{{ label('EGR overflow', 'EGR 溢出量') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, i) in samples" :key="i">
              <th class="qa-text">{{ row.rule }}</th>
              <td>{{ row.layer ?? '—' }}</td>
              <td class="qa-text">{{ row.nets.join(' · ') || '—' }}</td>
              <td :title="row.bbox?.join(', ')">
                {{ row.bbox?.map((n) => n / (units ?? 1)).join(', ') ?? '—' }}
              </td>
              <td>{{ value(row.relatedCount) }}</td>
              <td v-if="detail.placement">{{ value(row.placementOverflow) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else-if="group" class="qa-note">
        {{ label('No sample rows match this group.', '返回样例中没有该组的标记。') }}
      </p>
    </section>
    <section v-if="physical.connectivity.length" class="ea-card">
      <h3>LVS · {{ label('Connectivity', '连通性') }}</h3>
      <div class="ea-scroll">
        <table>
          <thead>
            <tr>
              <th>{{ label('Scope', '范围') }}</th>
              <th>{{ label('Open', '开路') }}</th>
              <th>{{ label('Short', '短路') }}</th>
              <th>{{ label('Total', '总数') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in physical.connectivity" :key="row.scope">
              <th>{{ row.scope }}</th>
              <td>{{ value(row.open) }}</td>
              <td>{{ value(row.short) }}</td>
              <td>{{ value(row.total) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    <section class="ea-card">
      <h3>{{ label('Antenna coverage and equivalence', '天线覆盖与等价性') }}</h3>
      <dl class="qa-summary">
        <div>
          <dt>{{ label('Antenna violations', '天线违例') }}</dt>
          <dd>{{ value(antenna.total) }}</dd>
        </div>
        <div>
          <dt>{{ label('Signal nets', '信号网络') }}</dt>
          <dd>{{ value(antenna.signalNets) }}</dd>
        </div>
        <div>
          <dt>{{ label('Gate pins', '栅极引脚') }}</dt>
          <dd>{{ value(antenna.gatePins) }}</dd>
        </div>
        <div>
          <dt>{{ label('Missing pins', '缺信息的引脚') }}</dt>
          <dd>{{ value(antenna.missingPins) }}</dd>
        </div>
        <div>
          <dt>{{ label('Skipped segments', '跳过线段') }}</dt>
          <dd>{{ value(antenna.skippedSegments) }}</dd>
        </div>
        <div>
          <dt>LEC</dt>
          <dd>{{ physical.lec.status ?? '—' }}</dd>
        </div>
      </dl>
    </section>
    <section v-if="physical.clocks.length" class="ea-card">
      <h3>CTS · {{ label('Clock skew', '时钟偏斜') }}</h3>
      <div class="ea-scroll">
        <table>
          <thead>
            <tr>
              <th>{{ label('Clock', '时钟') }}</th>
              <th>{{ label('Sinks', '负载数') }}</th>
              <th>{{ label('Initial', '优化前') }} (ns)</th>
              <th>{{ label('Optimized', '优化后') }} (ns)</th>
              <th>{{ label('Target', '目标') }} (ns)</th>
              <th>{{ label('Target met', '是否达标') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, i) of physical.clocks" :key="i">
              <th>{{ row.name }}</th>
              <td>{{ value(row.sinks) }}</td>
              <td>{{ value(row.initialSkewNs) }}</td>
              <td>{{ value(row.optimizedSkewNs) }}</td>
              <td>{{ value(row.targetSkewNs) }}</td>
              <td>
                {{
                  row.targetMet == null
                    ? '—'
                    : row.targetMet
                      ? label('Yes', '是')
                      : label('No', '否')
                }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    <details class="ea-card" v-if="routing.iterations.length">
      <summary>
        {{ label('Routing iterations', '布线迭代') }} ·
        {{ label('Committed', '采用轮次') }} {{ routing.committedIteration ?? '—' }}
      </summary>
      <p class="ea-muted">
        {{
          label(
            'Intermediate routing violations are tracked separately from final DRC.',
            '布线内的中间违例与最终 DRC 分开统计。',
          )
        }}
        <span v-if="routing.truncated">{{
          label('Some iterations are omitted.', '仅展示部分轮次。')
        }}</span>
      </p>
      <div class="ea-scroll">
        <table>
          <thead>
            <tr>
              <th>{{ label('Iteration', '轮次') }}</th>
              <th>{{ label('Violations', '违例') }}</th>
              <th>{{ label('Wirelength', '线长') }} (µm)</th>
              <th>{{ label('Vias', '通孔') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="row of routing.iterations"
              :key="row.iteration"
              :class="{ 'ea-highlight': row.iteration === routing.committedIteration }"
            >
              <th>{{ row.iteration }}</th>
              <td>{{ value(row.violations) }}</td>
              <td>{{ value(row.wireUm) }}</td>
              <td>{{ value(row.vias) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
  </div>
</template>

<style scoped>
.qa-violation {
  display: grid;
  gap: 6px;
  padding: 12px 14px;
  text-align: start;
}
.qa-violation strong {
  font-size: 16px;
}
</style>
