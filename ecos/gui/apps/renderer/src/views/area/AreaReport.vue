<script setup lang="ts">
import { ui, formatLocale } from '@/i18n/messages'

import { computed } from 'vue'
import type { AreaEstimateResult } from '@ecos-studio/shared'
const props = defineProps<{
  estimate: AreaEstimateResult
  stale: boolean
  saving?: boolean
}>()
const a = computed(() => props.estimate.measurement)
const b = computed(() => props.estimate.physicalEstimate)
const fit = computed(() => props.estimate.fit)
const number = (n: number) =>
  n.toLocaleString(formatLocale(), { maximumFractionDigits: 2 })
const pct = (n: number) => number(n * 100) + '%'
const labels = {
  get compact() {
    return ui('Compact · 紧凑')
  },
  get recommended() {
    return ui('Recommended · 推荐')
  },
  get headroom() {
    return ui('Headroom · 裕量')
  },
}
const selectedScenario = defineModel<'compact' | 'recommended' | 'headroom'>(
  'selectedScenario',
  { default: 'recommended' },
)
const scenario = computed(() => b.value?.scenarios?.[selectedScenario.value])
const bars = {
  get comb() {
    return ui('组合')
  },
  ff: 'FF',
  get latch() {
    return ui('锁存')
  },
  get clockGate() {
    return ui('时钟门控')
  },
  get bufferInv() {
    return ui('缓冲 / 反相')
  },
  tie: 'Tie',
} as const
const categories = computed(() =>
  Object.entries(bars).map(([key, label]) => ({
    label,
    area: a.value?.breakdown[`${key as keyof typeof bars}AreaUm2`] ?? 0,
  })),
)
const risks = {
  get placementCapacity() {
    return ui('布局容量')
  },
  get globalRouting() {
    return ui('全局布线')
  },
  get pinAccessibility() {
    return ui('引脚可达性')
  },
  get timingClosure() {
    return ui('时序收敛')
  },
  get holdBloat() {
    return ui('保持修复')
  },
  get macroPacking() {
    return ui('硬宏装箱')
  },
  get ioRing() {
    return ui('IO 环')
  },
}
const steps = {
  get measuredFastSynUm2() {
    return ui('快速综合实测')
  },
  get mappingBiasDeltaUm2() {
    return ui('生产映射偏差')
  },
  ctsUm2: 'CTS',
  get holdRepairUm2() {
    return ui('Hold 修复')
  },
  get boundaryBufferUm2() {
    return ui('边界缓冲')
  },
  get placementAndElectricalUm2() {
    return ui('布局与电气修复')
  },
  physicalAuxTapEndcapUm2: 'Tap / Endcap',
  get macroAreaWithHaloUm2() {
    return ui('硬宏与禁区')
  },
  get routingAndMarginSlackUm2() {
    return ui('布线与余量')
  },
  get ioRingAndMarginUm2() {
    return ui('IO 环与边距')
  },
}
const waterfall = computed(() => {
  const w = scenario.value?.waterfall
  if (!w) return []
  let total = 0
  return Object.entries(steps).map(([key, label]) => {
    const amount = w[key as keyof typeof steps],
      start = total
    total += amount
    return {
      label,
      amount,
      start: pct(w.totalDieAreaUm2 > 0 ? start / w.totalDieAreaUm2 : 0),
      size: pct(w.totalDieAreaUm2 > 0 ? amount / w.totalDieAreaUm2 : 0),
    }
  })
})
</script>
<template>
  <section v-if="a" class="panel stack">
    <h2>
      <small>A</small> {{ ui('逻辑综合实测') }}
      <span>{{ ui('Measured ·') }} {{ a.topModule }} · {{ a.synthesisStrategy }}</span>
    </h2>
    <div class="toolbar between">
      <strong
        >{{ b?.scenarios ? ui('标准单元') : ui('已映射小计') }}
        {{ number(a.mappedStdCellAreaUm2) }} µm²</strong
      >
      <b
        >{{ a.mappedStdCellCount }} {{ ui('cells ·') }}
        {{ number(a.gateEquivalentNand2) }} GE</b
      ><span>NAND2X1_9TSVT = 1.44 µm²</span>
    </div>
    <details>
      <summary>{{ ui('单元分布、端口与综合策略') }}</summary>
      <div class="distribution">
        <i
          v-for="part in categories"
          :key="part.label"
          :style="{ width: pct(part.area / (a.mappedStdCellAreaUm2 || 1)) }"
        />
      </div>
      <div class="toolbar">
        <span v-for="part in categories" :key="part.label"
          >{{ part.label }} {{ number(part.area) }} µm²</span
        >
      </div>
      <div class="toolbar">
        <b>{{ ui('VT 占比') }}</b
        ><span v-for="(area, vt) in a.vtAreaBreakdown" :key="vt"
          >{{ vt.replace('Um2', '').toUpperCase() }}
          {{ a.mappedStdCellAreaUm2 ? pct(area / a.mappedStdCellAreaUm2) : '—' }}</span
        >
      </div>
      <p>
        {{ ui('端口') }} {{ a.ports.totalPortBits }} {{ ui('bits · 时钟') }}
        {{
          [...a.clocks.declaredClocks, ...a.clocks.inferredClocks].join(', ') ||
          (a.clocks.confirmedClockless ? ui('无') : ui('待确认'))
        }}
        · {{ a.clocks.clockSinkCount }} {{ ui('sinks · 综合预算') }}
        {{ a.clocks.assumedFrequencyMhz }} {{ ui('MHz · ABC 延迟代理（非 STA 签核）') }}
        {{ a.timing.abcDelayPs ?? '—' }} ps
      </p>
      <div v-for="item in a.macroInventory" :key="item.master">
        {{ item.master }} × {{ item.count }} · {{ item.widthUm }} × {{ item.heightUm }} µm
      </div>
    </details>
    <aside v-if="!b?.scenarios" role="alert">
      <b>{{ ui('综合信息不完整，暂不展示总面积和模板适配 ·') }} {{ b.reasonCode }}</b>
      <template v-if="a.status === 'unmapped_memory'"
        ><h3>{{ ui('$mem 未映射存储器') }}</h3>
        <p v-for="mem in a.inferredMemories" :key="mem.name">
          {{ mem.name }} · {{ mem.width }} × {{ mem.depth }} · {{ mem.kibit }}
          {{ ui('Kibit · DFF 面积下界') }}
          {{
            mem.estimatedDffLowerBoundUm2 == null
              ? ui('未知')
              : number(mem.estimatedDffLowerBoundUm2)
          }}
          µm²
        </p>
        {{ ui('请绑定合适的 SRAM 宏并重新综合。') }}</template
      >
      <p v-if="b.reasonCode === 'UNRESOLVED_MACRO_GEOMETRY'">
        {{ ui('未知黑盒，缺少宏定义或几何数据。') }}
      </p>
      <p v-for="item in a.unresolvedInstances" :key="item.master">
        {{ ui('未知黑盒 / 单元') }} {{ item.master }} × {{ item.count
        }}{{ ui('，请补齐宏定义和几何库。') }}
      </p>
    </aside>
    <aside v-if="b?.scenarios && b.configuredFloorplan">
      {{ ui('配置参考 · Core') }} {{ number(b.configuredFloorplan.coreAreaUm2) }}
      {{ ui('µm² · Die') }} {{ number(b.configuredFloorplan.dieAreaUm2) }} µm²
      <details>
        <summary>{{ ui('计算假设与适用范围') }}</summary>
        {{
          ui(
            '映射面积 ÷ 配置利用率，每侧留 2 µm，未吸附网格。ICS55 9T 四个无宏 DELAY 4 样本的 Core / Die 平均绝对百分比误差为 5.5% / 5.2%，仅供规划。',
          )
        }}
      </details>
    </aside>
    <p v-for="note in b?.warnings" :key="note" class="warning">{{ note }}</p>
  </section>
  <template v-if="b?.scenarios && scenario">
    <section class="panel stack">
      <h2>
        <small>B</small> {{ ui('预估后端实现规划') }}
        <span>{{ ui('Estimated Implementation') }}</span>
      </h2>
      <div class="toolbar">
        <b class="badge">{{ b.evidenceLevel }}</b
        ><b class="badge">{{ b.implementationFeasibility }}</b
        ><span v-if="stale">{{ ui('上次投影 · 参数待确认') }}</span>
      </div>
      <div class="cards" role="radiogroup" :aria-label="ui('实现规划场景')">
        <label
          v-for="s in b.scenarios"
          :key="s.name"
          class="scenario-card"
          :class="{ selected: selectedScenario === s.name }"
        >
          <span class="toolbar">
            <input
              v-model="selectedScenario"
              type="radio"
              name="scenario"
              :disabled="saving"
              role="radio"
              :value="s.name"
              :aria-label="labels[s.name]"
              :aria-checked="selectedScenario === s.name"
            />
            <b>{{ labels[s.name] }}</b>
            <span v-if="selectedScenario === s.name" class="badge">{{
              ui('当前查看')
            }}</span>
          </span>
          <strong>{{ number(s.implementationDieBbox.areaUm2) }} µm²</strong>
          <span>
            Die {{ number(s.implementationDieBbox.widthUm) }} ×
            {{ number(s.implementationDieBbox.heightUm) }} µm
          </span>
          <span
            >Core {{ number(s.coreBbox.widthUm) }} ×
            {{ number(s.coreBbox.heightUm) }} µm</span
          >
          <span>U_occupied {{ pct(s.uOccupied) }}</span>
          <span>U_movable {{ pct(s.uMovable) }}</span>
          <span>U_padded {{ pct(s.uPlacementPadded) }}</span>
          <b>{{ ui('初始 core_util') }} {{ pct(s.recommendedCoreUtil) }}</b>
        </label>
      </div>
      <h3>{{ ui('What-If · 复用本次综合') }}</h3>
      <slot name="controls" :label="labels[selectedScenario]" />
      <div class="input-grid">
        <div>
          <h3>
            {{ labels[selectedScenario] }} {{ ui('· 面积瀑布 · Area Waterfall（µm²）') }}
          </h3>
          <div v-for="step in waterfall" :key="step.label" class="increment">
            <span>{{ step.label }}</span>
            <div><i :style="{ marginLeft: step.start, width: step.size }" /></div>
            <b>{{ number(step.amount) }}</b>
          </div>
          <div class="toolbar between">
            <b>{{ ui('预估 Die') }}</b
            ><strong>{{ number(scenario.waterfall.totalDieAreaUm2) }} µm²</strong>
          </div>
        </div>
        <div>
          <h3>{{ ui('推荐方案 · 七维实现风险') }}</h3>
          <div v-for="(risk, key) in b.riskMatrix" :key="key" class="risk">
            <b>{{ risks[key] }}</b
            ><span :class="risk.level">{{ risk.level }}</span
            ><span>{{ risk.evidence }}</span>
          </div>
        </div>
      </div>
    </section>
    <section v-if="fit && !stale" class="panel stack">
      <h2>
        <small>C</small> {{ ui('ICS55 9T · 推荐方案离线模板适配') }}
        <span>{{ fit.pricingMode }}</span>
      </h2>
      <b
        >{{ fit.profile }} ·
        {{
          fit.profile === 'free'
            ? ui('自由评估')
            : fit.blockingReasons.length
              ? ui('不满足模板约束')
              : fit.advisories.length
                ? ui('尺寸满足，接口待确认')
                : ui('满足物理包络')
        }}</b
      >
      <p>
        {{ ui('推荐提交尺寸') }}
        {{ number(b.scenarios.recommended.submittedLayoutBbox.widthUm) }} ×
        {{ number(b.scenarios.recommended.submittedLayoutBbox.heightUm) }} µm ·
        {{ (b.dieAreaUm2 / 1e6).toFixed(6) }} mm²
      </p>
      <p v-for="reason in fit.blockingReasons" :key="reason" class="warning">
        {{ reason }}
      </p>
      <p v-for="note in fit.advisories" :key="note">{{ note }}</p>
      <aside>{{ fit.disclaimer }}</aside>
      <slot name="apply" :label="labels[selectedScenario]" />
    </section>
  </template>
</template>
<style scoped src="./area.css"></style>
