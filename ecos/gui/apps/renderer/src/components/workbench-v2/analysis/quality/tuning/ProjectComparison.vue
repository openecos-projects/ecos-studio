<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { displayMetrics, useTuningLabels } from './tuningLabels'
import {
  limits,
  nonBlankNumber,
  type Constraint,
  type Experiment,
  type Query,
  type TuningProps,
} from './tuningModel'
import MeasuredChanges from './MeasuredChanges.vue'
import PpaTradeoffs from './PpaTradeoffs.vue'

const props = defineProps<TuningProps & { baseline?: { id: string } }>()
const emit = defineEmits<{ preview: [changes: Query]; draft: [experiment: Experiment] }>()
const { t, term, metric } = useTuningLabels(props)
const comparison = computed(() => props.report.comparison)
const baselineList = useId()
const siblings = computed(() =>
  props.report.history.workspaces.filter(
    (w) => w.workspaceId !== props.report.workspaceId,
  ),
)
const id = ref('')
const baselineField = ref<HTMLInputElement>()

function useBaseline(key: string) {
  id.value = key
  baselineField.value?.focus()
}
const objectives = ref<string[]>([])
type Rule = Omit<Constraint, 'value'> & { value: string }
const rules = ref<Rule[]>([])
const byKey = computed(
  () => new Map(comparison.value.catalog.map((item) => [item.metric, item])),
)
const catalog = computed(() => displayMetrics(comparison.value, comparison.value.catalog))
const objectivesCatalog = computed(() =>
  catalog.value.filter((m) => m.direction !== 'observe'),
)

function reset() {
  id.value = props.request.compare ?? ''
  objectives.value = [...(props.request.objectives ?? [])]
  rules.value = (props.request.constraints ?? []).map((c) => ({
    ...c,
    value: String(c.value),
  }))
}

const confirmed = computed(() =>
  JSON.stringify([
    props.request.compare ?? '',
    props.request.objectives ?? [],
    (props.request.constraints ?? []).map((c) => [
      c.metric,
      c.operator,
      String(c.value),
      c.unit,
    ]),
  ]),
)
const dirty = computed(
  () =>
    confirmed.value !==
    JSON.stringify([
      id.value,
      objectives.value,
      rules.value.map((c) => [c.metric, c.operator, c.value, c.unit]),
    ]),
)

watch(confirmed, reset, { immediate: true })
watch(
  () => props.baseline,
  (choice) => {
    if (choice) id.value = choice.id
  },
  { immediate: true },
)

function addObjective(event: Event) {
  const field = event.currentTarget as HTMLSelectElement
  if (
    field.value &&
    !objectives.value.includes(field.value) &&
    objectives.value.length < limits.objectives
  ) {
    objectives.value.push(field.value)
  }
  field.value = ''
}

function selectMetric(rule: Rule) {
  const selected = byKey.value.get(rule.metric)
  rule.unit = selected?.unit ?? ''
  rule.value = ''
  rule.operator = selected?.direction === 'minimize' ? '<=' : '>='
}

const duplicate = computed(() =>
  rules.value.some(
    (rule, index) =>
      rule.metric &&
      rules.value
        .slice(0, index)
        .some(
          (other) => other.metric === rule.metric && other.operator === rule.operator,
        ),
  ),
)
const invalid = computed(
  () =>
    duplicate.value ||
    id.value.trim() === props.report.workspaceId ||
    rules.value.some(
      (c) =>
        !byKey.value.has(c.metric) ||
        c.unit !== byKey.value.get(c.metric)?.unit ||
        nonBlankNumber(c.value) == null,
    ) ||
    objectives.value.some(
      (key) => !objectivesCatalog.value.some((m) => m.metric === key),
    ),
)

function preview() {
  if (props.pending || invalid.value) return
  emit('preview', {
    compare: id.value.trim() || undefined,
    objectives: [...objectives.value],
    constraints: rules.value.map((c) => ({ ...c, value: Number(c.value) })),
  })
}
</script>

<template>
  <div class="ea-stack">
    <section class="ea-card">
      <header class="ea-toolbar">
        <h3>{{ t('Choose a baseline and goals', '选择基线与优化目标') }}</h3>
        <span class="ea-muted"
          >{{ t('Current', '当前') }} · {{ report.workspaceId }} · r{{
            report.workspaceRevision
          }}</span
        >
      </header>
      <form @submit.prevent="preview">
        <fieldset class="ea-stack" :disabled="pending">
          <div class="ea-row">
            <label class="ea-row qt-grow">
              {{ t('Baseline', '历史基线') }}
              <input
                ref="baselineField"
                v-model="id"
                :list="baselineList"
                :maxlength="limits.workspaceIdLength"
                :aria-invalid="id.trim() === report.workspaceId"
                class="qt-input qt-grow"
                :placeholder="
                  t('Choose or enter a workspace ID', '选择或填写同项目工作区 ID')
                "
              />
              <datalist :id="baselineList">
                <option v-for="w in siblings" :key="w.workspaceId" :value="w.workspaceId">
                  {{ term(w.match) }}
                </option>
              </datalist>
            </label>
            <label class="ea-row qt-grow">
              {{ t('Objectives', '目标') }} {{ objectives.length }}/{{
                limits.objectives
              }}
              <select
                class="qt-input qt-grow"
                :disabled="
                  objectives.length >= limits.objectives || !objectivesCatalog.length
                "
                @change="addObjective"
              >
                <option value="">{{ t('Choose a metric', '添加目标指标') }}</option>
                <option
                  v-for="m in objectivesCatalog"
                  :key="m.metric"
                  :value="m.metric"
                  :disabled="objectives.includes(m.metric)"
                  :title="m.metric"
                >
                  {{ metric(m.metric) }} · {{ m.unit }} · {{ term(m.direction) }}
                </option>
              </select>
            </label>
          </div>
          <div v-if="objectives.length" class="ea-row">
            <button
              v-for="(key, index) in objectives"
              :key="key"
              class="ea-btn"
              type="button"
              :aria-label="t('Remove objective', '移除目标') + ' ' + key"
              :title="key"
              @click="objectives.splice(index, 1)"
            >
              {{ metric(key) }} · {{ term(byKey.get(key)?.direction ?? 'unknown') }} ×
            </button>
          </div>
          <div v-for="(c, index) in rules" :key="index" class="ea-row">
            <select
              v-model="c.metric"
              class="qt-input qt-grow"
              :aria-label="t('Constraint metric', '约束指标') + ' ' + (index + 1)"
              @change="selectMetric(c)"
            >
              <option value="" disabled>
                {{ t('Choose a metric', '选择约束指标') }}
              </option>
              <option
                v-for="m in catalog"
                :key="m.metric"
                :value="m.metric"
                :title="m.metric"
              >
                {{ metric(m.metric) }} · {{ m.unit }}
              </option>
            </select>
            <select
              v-model="c.operator"
              class="qt-input"
              :aria-label="t('Operator', '比较关系') + ' ' + (index + 1)"
            >
              <option value=">=">≥</option>
              <option value="<=">≤</option>
            </select>
            <input
              v-model="c.value"
              class="qt-input qt-number"
              inputmode="decimal"
              :aria-invalid="c.value !== '' && nonBlankNumber(c.value) == null"
              :disabled="!c.metric"
              :aria-label="t('Threshold', '阈值') + ' ' + (index + 1)"
              :placeholder="t('Threshold', '阈值')"
            />
            <span>{{ c.unit }}</span>
            <button
              class="ea-link"
              type="button"
              :aria-label="t('Remove constraint', '移除约束') + ' ' + (index + 1)"
              @click="rules.splice(index, 1)"
            >
              {{ t('Remove', '移除') }}
            </button>
          </div>
          <div class="ea-toolbar">
            <button
              class="ea-btn"
              type="button"
              :disabled="!comparison.catalog.length || rules.length >= limits.constraints"
              @click="rules.push({ metric: '', operator: '>=', value: '', unit: '' })"
            >
              + {{ t('Add constraint', '添加约束') }}
            </button>
            <div class="ea-row">
              <button type="button" class="ea-link" :disabled="!dirty" @click="reset">
                {{ t('Discard edits', '撤销编辑') }}
              </button>
              <button
                type="submit"
                class="ea-btn qt-action"
                :disabled="invalid || pending"
              >
                {{ t('Recalculate', '重新对比') }}
              </button>
            </div>
          </div>
          <div class="ea-muted">
            {{
              t(
                'Goals and constraints filter candidates. Signoff requirements stay unchanged.',
                '目标与约束仅用于筛选候选，原有签核要求保持不变。',
              )
            }}
          </div>
          <div
            v-if="byKey.has('sta_setup_wns') || byKey.has('sta_hold_wns')"
            class="qt-note"
          >
            {{
              t(
                'Setup and Hold use the worst signed slack across the configured corners.',
                'Setup 与 Hold 均取配置角中最差的有符号裕量，正值仍保留。',
              )
            }}
          </div>
          <div v-if="byKey.has('power_analysis_computed_total_uw')" class="qt-note">
            {{
              t(
                'Total power sums dynamic and leakage estimates. Verify switching activity before comparing.',
                '总功耗为动态功耗与漏电功耗的估计值之和。比较时请核对翻转活动。',
              )
            }}
          </div>
          <div v-if="duplicate" role="alert" class="ea-value" data-tone="warn">
            {{
              t(
                'Each metric can have one lower and one upper bound.',
                '每项指标只能设置一个下限和一个上限。',
              )
            }}
          </div>
          <div v-else-if="invalid" role="alert" class="ea-value" data-tone="warn">
            {{
              id.trim() === report.workspaceId
                ? t(
                    'Choose another workspace as the baseline.',
                    '基线需选择当前工作区以外的记录。',
                  )
                : t(
                    'Select valid metrics and enter a finite threshold for each constraint.',
                    '请确认指标有效，并为每条约束填写有效数值。',
                  )
            }}
          </div>
        </fieldset>
      </form>
    </section>
    <div v-if="request.overrides?.length" class="ea-muted">
      {{
        t(
          'Measurements use the recorded settings. Preview edits have no effect on this comparison.',
          '对照沿用实测参数，预览中的改动不参与本次比较。',
        )
      }}
    </div>
    <div v-if="dirty" role="status" class="ea-note" data-tone="warn">
      {{
        t(
          'Edits pending. The results below use the previous selection.',
          '待重新对比。下方结果仍对应上一次选择。',
        )
      }}
    </div>
    <div class="ea-note" role="status">{{ term(comparison.nextAction) }}</div>
    <MeasuredChanges
      :report="report"
      :locale="locale"
      :disabled="dirty || pending"
      @draft="emit('draft', $event)"
    />
    <PpaTradeoffs
      :report="report"
      :locale="locale"
      :pending="pending"
      @compare="useBaseline"
    />
    <details class="ea-card">
      <summary>
        {{ t('Rule and data versions', '规则与数据版本') }} · {{ comparison.ruleVersion }}
      </summary>
      <div class="ea-stack">
        <div>
          {{ t('Measurements', '实测数据') }} · <code>{{ comparison.dataDigest }}</code>
        </div>
        <div>
          {{ t('Policy', '目标策略') }} · <code>{{ comparison.policyDigest }}</code>
        </div>
      </div>
    </details>
  </div>
</template>
