<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import QualityPathComparison from './QualityPathComparison.vue'
import type { QualityAnalysisReport } from '@ecos-studio/shared'
import type { QualityLocation } from './useQualityReport'
import {
  formatValue as value,
  qualityLabel,
  qualityTone,
  slackPs,
  type QualityLocale,
} from './qualityLabels'

type Timing = QualityAnalysisReport['timing']
const props = defineProps<{
  timing: Timing
  initialCheck?: 'setup' | 'hold'
  comparison: QualityAnalysisReport['comparison']
  locale: QualityLocale
  disabled: boolean
}>()
const emit = defineEmits<{ locate: [target: QualityLocation] }>()
const label = (en: string, zh: string) => (props.locale === 'zh' ? zh : en)
const t = (code: string) => qualityLabel(props.locale, code)
const checks = ['setup', 'hold'] as const
const checkName = computed(() => ({
  setup: label('Setup', '建立时间'),
  hold: label('Hold', '保持时间'),
}))
const signedZero = computed(() =>
  checks.some(
    (side) =>
      Object.is(props.timing[side].tnsNs, -0) || Object.is(props.timing[side].wnsNs, -0),
  ),
)
const coverage = computed(() => props.timing.coverage)
const preview = computed(() => props.timing.pathPreview)
const mode = ref<'' | (typeof checks)[number]>('')
const corner = ref('')
const index = ref(0)
function filterWorst(side: (typeof checks)[number]) {
  corner.value = props.timing[side].wnsCorner ?? ''
  mode.value = side
}
if (props.initialCheck) filterWorst(props.initialCheck)
const filtered = computed(() =>
  props.timing.paths.filter(
    (row) =>
      (!mode.value || row.analysisType === mode.value) &&
      (!corner.value || row.corner === corner.value),
  ),
)
const path = computed(() => filtered.value[index.value])
const stage = computed(() => path.value?.dominantStage)
const corners = computed(() => [
  ...new Set([
    ...props.timing.corners.map((row) => row.corner),
    ...props.timing.paths.map((row) => row.corner),
    ...checks.flatMap((side) => props.timing[side].wnsCorner ?? []),
  ]),
])
watch([mode, corner, () => props.timing], () => {
  index.value = 0
})
const driverFacts = computed(
  () =>
    [
      [label('Transition', '转换时间'), props.timing.drv.transition],
      [label('Capacitance', '电容'), props.timing.drv.capacitance],
      [label('Fanout', '扇出'), props.timing.drv.fanout],
      [label('Worst corner TDRC', '最差角 TDRC'), props.timing.drv.worstTdrc],
    ] as const,
)
const pathFacts = computed(() => {
  const row = path.value
  if (!row) return []
  return [
    [label('Arrival', '到达时间'), row.arrivalNs],
    [label('Required', '要求时间'), row.requiredNs],
    ['CPPR', row.cpprNs],
    [
      label('Clock network delay, capture − launch', '时钟网络延时差（捕获减发射）'),
      row.clockDeltaNs,
    ],
    [label('Cell delay', '单元延时'), row.cellDelayNs],
    [label('Net delay', '网络延时'), row.netDelayNs],
  ] as const
})
</script>

<template>
  <section class="qa-section">
    <header class="ea-toolbar">
      <div class="ea-row">
        <h3>STA</h3>
        <span class="ea-pill" :data-tone="qualityTone(timing.status)">{{
          t(timing.status)
        }}</span>
        <span
          >{{ label('Corners loaded', '已读取角') }} {{ coverage.loaded }} /
          {{ coverage.expected ?? '—' }}</span
        >
      </div>
      <span class="ea-muted">
        {{ label('Target frequency', '目标频率') }} ·
        {{ value(timing.constraints.targetFrequencyMHz, 'MHz') }} · SDC
        {{ t(timing.constraints.status) }}
      </span>
    </header>
    <div
      class="ea-note"
      data-tone="warn"
      v-if="coverage.missing.length || coverage.invalid.length || coverage.truncated"
    >
      <p v-if="coverage.missing.length">
        {{ t('missing') }} · {{ coverage.missing.join(', ') }}
      </p>
      <p v-if="coverage.invalid.length">
        {{ t('invalid') }} · {{ coverage.invalid.join(', ') }}
      </p>
      <p v-if="coverage.truncated">
        {{ label('Corner details are truncated.', '角明细已截断。') }}
      </p>
    </div>
    <p v-if="signedZero" class="qa-note">
      {{
        label(
          'The report contains signed zero (−0). Check the path slack and NVP before interpreting rounded values.',
          '报告含负零（−0）。请结合路径原始余量与 NVP 核查舍入前的违例。',
        )
      }}
    </p>
    <div class="qa-grid">
      <article v-for="side in checks" :key="side" class="ea-card">
        <div class="ea-toolbar">
          <h3>{{ checkName[side] }}</h3>
          <button
            v-if="timing[side].wnsCorner"
            type="button"
            class="ea-link"
            @click="filterWorst(side)"
          >
            {{ label('Filter by worst WS corner', '筛选最差 WS 角') }}
          </button>
        </div>
        <dl class="qa-check">
          <div class="qa-metric">
            <dt>WS</dt>
            <dd>
              <strong>{{ value(timing[side].wnsNs, 'ns') }}</strong>
            </dd>
            <span class="qa-source">{{ timing[side].wnsCorner ?? '—' }}</span>
          </div>
          <div class="qa-metric">
            <dt>TNS</dt>
            <dd>
              <strong>{{ value(timing[side].tnsNs, 'ns') }}</strong>
            </dd>
            <span class="qa-source">{{ timing[side].tnsCorner ?? '—' }}</span>
          </div>
          <div class="qa-metric">
            <dt>NVP</dt>
            <dd>
              <strong>{{ value(timing[side].nvp) }}</strong>
            </dd>
            <span class="ea-muted">{{ label('All corners', '逐角累计') }}</span>
          </div>
        </dl>
      </article>
    </div>
    <section class="ea-card">
      <div class="ea-toolbar">
        <h3>
          {{ label('Critical path samples', '关键路径样例') }} · {{ preview.returned }} /
          {{ preview.total }}
        </h3>
        <div class="ea-row">
          <select
            class="ea-search qa-selector"
            v-model="mode"
            :aria-label="label('Path check', '路径类型')"
          >
            <option value="">{{ label('All checks', '全部检查') }}</option>
            <option v-for="side in checks" :key="side" :value="side">
              {{ checkName[side] }}
            </option>
          </select>
          <select
            class="ea-search qa-selector"
            v-model="corner"
            :aria-label="label('Path corner', '路径角')"
          >
            <option value="">{{ label('All corners', '全部角') }}</option>
            <option v-for="id in corners" :key="id" :value="id">{{ id }}</option>
          </select>
        </div>
      </div>
      <p class="ea-muted">
        {{ label('Unique sampled endpoints', '样本去重端点') }}
        {{ preview.uniqueEndpoints }} · {{ label('Violating endpoints', '违例端点') }}
        {{ preview.uniqueViolatingEndpoints }}
        <span v-if="preview.sourceLimited || preview.truncated">
          ·
          {{
            label(
              'Sample counts only. Full-chip totals are unknown.',
              '仅为样本计数，全芯片路径总数未知。',
            )
          }}</span
        >
      </p>
      <p class="ea-note" data-tone="warn" v-if="preview.missingCorners.length">
        {{ label('Path records missing', '缺少路径记录') }} ·
        {{ preview.missingCorners.join(', ') }}
      </p>
      <div v-if="path" class="qa-path">
        <div class="qa-path-list">
          <button
            v-for="(row, i) of filtered"
            :key="row.corner + row.id"
            class="ea-btn"
            type="button"
            :aria-pressed="i === index"
            @click="index = i"
          >
            <span class="ea-toolbar">
              <strong>{{ slackPs(row.slackNs) }}</strong>
              <span>{{ checkName[row.analysisType] }} · {{ t(row.kind) }}</span>
            </span>
            <span class="qa-source">{{ row.endPoint }}</span>
          </button>
        </div>
        <article class="ea-stack">
          <div class="ea-toolbar">
            <div>
              <strong>{{ checkName[path.analysisType] }} · {{ path.corner }}</strong>
              <div class="ea-muted">
                {{
                  [path.checkType, path.pathGroup, t(path.kind)]
                    .filter(Boolean)
                    .join(' · ')
                }}
              </div>
            </div>
            <button
              type="button"
              class="ea-btn"
              data-action="locate-path"
              :disabled="
                disabled ||
                !path.id ||
                timing.status === 'stale' ||
                timing.status === 'conflict'
              "
              @click="emit('locate', { kind: 'timing', path })"
            >
              {{ label('Locate in layout', '在版图定位') }} ↗
            </button>
          </div>
          <dl class="qa-steps">
            <dt>{{ label('Slack', '裕量') }}</dt>
            <dd>{{ slackPs(path.slackNs) }} · {{ path.slackNs }} ns</dd>
            <dt>{{ label('Start point', '起点') }}</dt>
            <dd>{{ path.startPoint || '—' }}</dd>
            <dt>{{ label('End point', '终点') }}</dt>
            <dd>{{ path.endPoint || '—' }}</dd>
            <dt>{{ label('Clock pair', '时钟对') }}</dt>
            <dd>{{ path.launchClock || '—' }} → {{ path.captureClock || '—' }}</dd>
          </dl>
          <dl class="qa-summary qa-divider">
            <div v-for="[name, amount] in pathFacts" :key="name">
              <dt>{{ name }}</dt>
              <dd>{{ value(amount, 'ns') }}</dd>
            </div>
          </dl>
          <div v-if="stage" class="qa-note">
            <strong
              >{{ label('Dominant delay stage', '主导延时段') }} ·
              {{ value(stage.delayNs, 'ns') }}</strong
            >
            <div>
              {{
                [stage.kind, stage.instance, stage.cell, stage.pin]
                  .filter(Boolean)
                  .join(' · ')
              }}
            </div>
          </div>
          <span class="qa-source">{{ path.id }}</span>
        </article>
      </div>
      <p class="qa-empty" v-else>
        {{ label('No path samples match this selection.', '该筛选范围内没有路径样本。') }}
      </p>
      <QualityPathComparison
        v-if="timing.comparison"
        :summary="timing.comparison"
        :path="path"
        :comparison="comparison"
        :locale="locale"
      />
    </section>
    <section
      class="ea-card"
      v-if="timing.reviewActions.length || timing.constraints.sdcSha256"
    >
      <h3>{{ label('Checks to perform', '建议核查') }}</h3>
      <div class="qa-tags">
        <span v-for="action in timing.reviewActions" class="ea-pill" :key="action">{{
          t(action)
        }}</span>
      </div>
      <p v-if="timing.constraints.sdcSha256" class="qa-source">
        SDC SHA-256 · {{ timing.constraints.sdcSha256 }}
      </p>
    </section>
    <section class="ea-card">
      <h3>DRV · {{ timing.drv.worstCorner ?? '—' }}</h3>
      <dl class="qa-summary">
        <div v-for="[name, amount] in driverFacts" :key="name">
          <dt>{{ name }}</dt>
          <dd>{{ value(amount) }}</dd>
        </div>
      </dl>
      <div v-if="timing.corners.length" class="ea-scroll">
        <table>
          <thead>
            <tr>
              <th>{{ label('Corner', '角') }}</th>
              <template v-for="side in checks" :key="side">
                <th>{{ checkName[side] }} WS (ns)</th>
                <th>TNS (ns)</th>
                <th>NVP</th>
              </template>
              <th>{{ label('Transition', '转换') }}</th>
              <th>{{ label('Capacitance', '电容') }}</th>
              <th>{{ label('Fanout', '扇出') }}</th>
              <th>TDRC</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in timing.corners" :key="row.corner">
              <th scope="row">{{ row.corner }}</th>
              <td>{{ value(row.setupWnsNs) }}</td>
              <td>{{ value(row.setupTnsNs) }}</td>
              <td>{{ value(row.setupNvp) }}</td>
              <td>{{ value(row.holdWnsNs) }}</td>
              <td>{{ value(row.holdTnsNs) }}</td>
              <td>{{ value(row.holdNvp) }}</td>
              <td>{{ value(row.transition) }}</td>
              <td>{{ value(row.capacitance) }}</td>
              <td>{{ value(row.fanout) }}</td>
              <td>{{ value(row.tdrc) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    <details class="ea-card" v-if="preview.groups.length">
      <summary>
        {{ label('Path groups and clock pairs in samples', '样本路径组与时钟对') }} ·
        {{ preview.groups.length }}
      </summary>
      <span class="ea-muted" v-if="preview.groupsTruncated">{{
        label('Some groups are omitted.', '仅展示部分分组。')
      }}</span>
      <div class="ea-scroll">
        <table>
          <thead>
            <tr>
              <th>{{ label('Path group', '路径组') }}</th>
              <th>{{ label('Launch → capture', '发射 → 捕获') }}</th>
              <th>{{ label('Paths', '路径') }}</th>
              <th>{{ label('Endpoints', '去重端点') }}</th>
              <th>{{ label('Worst slack', '最差余量') }}</th>
              <th>{{ label('Corner', '角') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, i) in preview.groups" :key="i">
              <th>{{ checkName[row.analysisType] }} · {{ row.pathGroup }}</th>
              <td>{{ row.launchClock || '—' }} → {{ row.captureClock || '—' }}</td>
              <td>{{ row.count }}</td>
              <td>{{ row.uniqueEndpoints }}</td>
              <td>{{ slackPs(row.worstSlackNs) }}</td>
              <td>{{ row.worstCorner }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
  </section>
</template>

<style scoped>
.qa-check {
  display: grid;
  gap: 8px;
  grid-template-columns: minmax(0, 2fr) minmax(0, 2fr) minmax(0, 1fr);
}
.qa-path {
  display: grid;
  grid-template-columns: minmax(210px, 28%) minmax(0, 1fr);
  gap: 14px;
}
.qa-path-list {
  display: grid;
  gap: 5px;
  max-height: 305px;
  overflow: auto;
  padding: 3px;
  align-content: start;
}
.qa-path-list button {
  min-width: 0;
  text-align: start;
  overflow-wrap: anywhere;
  padding: 9px;
}
@container analysis (max-width: 680px) {
  .qa-path {
    grid-template-columns: minmax(0, 1fr);
  }
  .qa-path-list {
    max-height: 160px;
  }
}
</style>
