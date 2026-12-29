<script setup lang="ts">
import { runtimeText, ui } from '@/i18n/messages'

import { computed } from 'vue'
import type { TimingEstimateResult } from '@ecos-studio/shared'
const props = defineProps<{
  record: TimingEstimateResult
  busy: boolean
  stale: boolean
}>()
const emit = defineEmits<{ project: []; synthesize: [] }>()
const frequency = defineModel<number | ''>('frequency')
const congestion = defineModel<'low' | 'typical' | 'high'>('congestion')
const measurement = computed(() => props.record.measurement)
const analysis = computed(() => props.record.timingAnalysis)
const measuredArea = computed(() => measurement.value.areaMeasurement)
const macroCount = computed(() =>
  measuredArea.value?.macroInventory
    .filter((item) => item.category === 'macro')
    .reduce((count, item) => count + item.count, 0),
)
const features = computed(() => measurement.value.areaMeasurement?.structureFeatures)
const sta = computed(() => analysis.value.measuredPostSynth)
const groups = computed(() =>
  ['reg2reg', 'in2reg', 'reg2out', 'in2out'].map((group) => {
    const data = sta.value?.pathGroups.find((g) => g.group === group)
    return { group, count: data?.pathCount ?? 0, slack: data?.worstSlackNs }
  }),
)
const bandNames = {
  get optimistic() {
    return ui('Optimistic')
  },
  get expected() {
    return ui('Expected')
  },
  get conservative() {
    return ui('Conservative')
  },
}
const meets = {
  get likely() {
    return ui('预计达标')
  },
  get marginal() {
    return ui('接近边界')
  },
  get unlikely() {
    return ui('难以达标')
  },
}
const ns = (value?: number | null) => (value == null ? '—' : value.toFixed(3) + ' ns')
</script>

<template>
  <section class="panel stack timing">
    <div class="toolbar between">
      <h2>{{ ui('综合后时序 · Post-Synth STA') }}</h2>
      <span class="badge">{{ measurement.sdcSource }}</span>
      <span>{{ measurement.profileId }} · {{ analysis.evidenceLevel }}</span>
    </div>
    <aside>{{ ui('Zero-wireload ·') }} {{ runtimeText(analysis.disclaimer) }}</aside>
    <p v-if="stale" role="status">{{ ui('上次投影 · 参数待确认') }}</p>
    <p v-if="!sta" role="alert">
      {{ ui('未获得完整 STA 结果 ·') }} {{ measurement.status }}
    </p>
    <p v-if="!sta && measuredArea?.status === 'complete'">
      {{ ui('综合实测标准单元面积') }} {{ measuredArea.mappedStdCellAreaUm2 }}
      {{ ui('µm² · 宏单元') }}
      {{ macroCount }}
    </p>
    <p v-for="warning in measurement.warnings" :key="warning">{{ warning }}</p>
    <template v-if="sta">
      <div class="kpis grid">
        <div>
          {{ ui('Setup WNS')
          }}<strong :class="{ negative: sta.setupWnsNs < 0 }">{{
            ns(sta.setupWnsNs)
          }}</strong>
        </div>
        <div>
          {{ ui('Setup TNS') }}<strong>{{ ns(sta.setupTnsNs) }}</strong>
        </div>
        <div>
          {{ ui('Setup NVP') }}<strong>{{ sta.setupNvp ?? '—' }}</strong>
        </div>
        <div>
          {{ ui('综合后零线负载 Fmax')
          }}<strong>{{
            sta.postSynthFmaxMhz == null ? '—' : sta.postSynthFmaxMhz + ' MHz'
          }}</strong>
        </div>
        <div>
          {{ ui('最大逻辑级数') }}<strong>{{ sta.maxLogicLevels ?? '—' }}</strong>
        </div>
        <div>
          {{ ui('DRV 违例')
          }}<strong>{{
            Object.values(sta.drvViolations).reduce((a, b) => a + b, 0)
          }}</strong>
        </div>
      </div>
      <div class="controls">
        <label
          >{{ ui('0 秒 What-If · 目标频率') }} {{ frequency }} MHz
          <input
            v-model.number="frequency"
            type="range"
            :aria-label="ui('时序目标频率')"
            min="1"
            :max="Math.max(1000, measurement.postSynthSta?.targetFrequencyMhz ?? 0)"
            :disabled="busy"
            @input="emit('project')"
          />
        </label>
        <label
          >{{ ui('布线拥塞') }}
          <select v-model="congestion" :disabled="busy" @change="emit('project')">
            <option value="low">{{ ui('低') }}</option>
            <option value="typical">{{ ui('典型') }}</option>
            <option value="high">{{ ui('高') }}</option>
          </select>
        </label>
      </div>
      <aside v-if="analysis.scenarioMode === 'fixed_netlist_projection'">
        {{
          ui(
            'fixed_netlist_projection · 仅基于当前综合网表推算，切换频率后建议重新综合验证。路径明细保留原始测量值。未知违例总量显示为 —。',
          )
        }}
        <template v-if="analysis.requiresResynthesisForVerification">
          <span v-if="measurement.sdcSource === 'user_sdc'">{{
            ui('请同步修改 SDC 时钟周期后再验证。')
          }}</span>
          <button type="button" :disabled="busy" @click="emit('synthesize')">
            {{ ui('重新综合校验') }}
          </button>
        </template>
      </aside>
      <h3>{{ ui('布线后参考窗口 · Post-Route Reference Window') }}</h3>
      <div v-if="analysis.postRouteReference" class="bands grid">
        <div v-for="(band, key) in analysis.postRouteReference" :key="key">
          <b>{{ bandNames[key] }}</b> · {{ meets[band.meetsTarget] }}
          <strong>{{ band.estimatedPostRouteFmaxMhz }} MHz</strong>
          {{ ui('ICS55 9T 互连与时钟开销 +') }}{{ band.netAndClockOverheadPct }}%
          <p>
            {{ ui('延迟') }} {{ ns(band.estimatedPathDelayNs) }} · WNS
            {{ ns(band.estimatedPostRouteWnsNs) }}
          </p>
        </div>
      </div>
      <p v-else>{{ ui('证据不足，无法计算布线后参考窗口。') }}</p>
      <h3>{{ ui('路径分组 · 最差 Slack') }}</h3>
      <div
        v-for="g in groups"
        :key="g.group"
        class="path-group"
        :class="{ negative: (g.slack ?? 0) < 0 }"
      >
        <b>{{ g.group }}</b>
        <div>
          <i
            :style="{
              width:
                sta.clockPeriodNs > 0
                  ? Math.min(100, (100 * Math.abs(g.slack ?? 0)) / sta.clockPeriodNs) +
                    '%'
                  : '0%',
            }"
          />
        </div>
        <span>{{ ns(g.slack) }} · {{ g.count }} {{ ui('条') }}</span>
      </div>
      <h3>{{ ui('实测关键路径 · Top') }} {{ measurement.criticalPaths.length }}</h3>
      <p v-if="features">
        {{ ui('全设计扇出 Fanout · P95') }} {{ features.fanoutP95 }} {{ ui('· 最大') }}
        {{ features.fanoutMax }} {{ ui('· 高扇出网络') }}
        {{ features.highFanoutNetCount }}
      </p>
      <div class="scroll">
        <table>
          <thead>
            <tr>
              <th>{{ ui('起点 → 终点 / 单元明细') }}</th>
              <th>{{ ui('Slack') }}</th>
              <th>{{ ui('逻辑级数') }}</th>
              <th>{{ ui('单元延迟') }}</th>
              <th :title="ui('ECC 仅在路径瓶颈为高扇出时提供提示，未提供逐路径扇出数值')">
                {{ ui('高扇出提示') }}
              </th>
              <th>{{ ui('瓶颈') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in measurement.criticalPaths" :key="p.rank">
              <td>
                <details>
                  <summary>#{{ p.rank }} {{ p.startpoint }} → {{ p.endpoint }}</summary>
                  <p>
                    {{ p.pathGroup }} {{ ui('· 到达') }} {{ ns(p.arrivalNs) }}
                    {{ ui('· 要求') }} {{ ns(p.requiredNs) }} {{ ui('· 互连') }}
                    {{ ns(p.netDelayNs) }}
                  </p>
                  <b v-if="p.topCells.length">{{ ui('关键单元链') }}</b>
                  <p v-for="(cell, i) in p.topCells" :key="i">
                    {{ cell.instance }} · {{ cell.master }} · {{ ns(cell.delayNs) }}
                  </p>
                </details>
              </td>
              <td :class="{ negative: p.slackNs < 0 }">{{ ns(p.slackNs) }}</td>
              <td>{{ p.logicLevels }}</td>
              <td>{{ ns(p.cellDelayNs) }}</td>
              <td>{{ p.bottleneckHint === 'high_fanout' ? ui('高扇出') : '—' }}</td>
              <td>
                <span class="badge">{{ p.bottleneckHint }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
    <h3>{{ ui('RTL 优化建议') }}</h3>
    <p v-for="hint in analysis.rtlRecommendations" :key="hint.code">{{ hint.message }}</p>
    <p v-if="!analysis.rtlRecommendations.length">
      {{ ui('当前样本未发现明显瓶颈，请继续验证布局布线后的时序。') }}
    </p>
  </section>
</template>

<style scoped src="./area.css"></style>
<style scoped>
.timing {
  padding: 22px;
  min-width: 0;
  gap: 16px;
}
.grid,
.controls,
.path-group {
  display: grid;
  gap: 12px;
  align-items: center;
}
.grid {
  grid-template-columns: repeat(6, minmax(0, 1fr));
  font-size: 13px;
  color: var(--text-secondary);
  align-items: stretch;
}
.grid div {
  padding: 14px;
  background: var(--bg-tertiary);
  border-radius: 9px;
}
.grid strong {
  display: block;
  font-size: 20px;
  color: var(--text-primary);
  margin: 6px 0 0;
}
@media (max-width: 1140px) {
  .kpis {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 650px) {
  .kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.bands {
  grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
}
.bands strong {
  margin-bottom: 8px;
}
.bands div:nth-child(2) {
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1px var(--accent-ink);
}
.controls {
  grid-template-columns: 1fr auto;
}
input {
  display: block;
  width: 100%;
  accent-color: var(--accent-ink);
}
.path-group {
  grid-template-columns: 65px 1fr auto;
  font-size: 13px;
}
.path-group div {
  background: var(--bg-tertiary);
  border-radius: 6px;
  overflow: hidden;
}
.path-group i {
  display: block;
  background: var(--accent-ink);
  height: 9px;
}
.negative,
.grid .negative {
  color: var(--warn-color);
}
.negative i {
  background: var(--warn-color);
}
.scroll {
  overflow: auto;
}
table {
  width: 100%;
  font-size: 13px;
  border-collapse: collapse;
  text-align: left;
}
td,
th {
  padding: 10px;
  border-bottom: 1px solid var(--border-color);
  white-space: nowrap;
  vertical-align: top;
}
summary {
  cursor: pointer;
  color: var(--accent-ink);
}
details {
  white-space: normal;
  overflow-wrap: anywhere;
  min-width: 190px;
}
</style>
