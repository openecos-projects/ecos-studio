<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { computed } from 'vue'
import DecisionReferences from './DecisionReferences.vue'
import ParameterSupport from './ParameterSupport.vue'
import ProjectTrial from './ProjectTrial.vue'
import { useDecisionLabels } from './decisionLabels'
import { useTuningLabels } from './tuningLabels'
import {
  catalogPreviewAvailable,
  type EvidencePage,
  type ForkSuggestion,
  type CanFork,
  type TuningProps,
} from './tuningModel'

const props = defineProps<
  Pick<TuningProps, 'report' | 'locale' | 'stale'> & {
    disabled: boolean
    canFork?: CanFork
  }
>()
const emit = defineEmits<{
  inspect: [digest: string]
  'open-params-step': [step: string]
  'fork-suggestion': [suggestion: ForkSuggestion]
  goals: []
  compare: []
  evidence: [page: EvidencePage]
  origin: [key: string]
}>()
const { t, term, value } = useTuningLabels(props)
const { action, reason, source } = useDecisionLabels(props)
const decision = computed(() => props.report.tuning)
const selected = computed(() => decision.value?.selection)
const primaryReason = computed(() => decision.value?.reasons[0])
const drift = computed(() =>
  primaryReason.value === 'parameter_drift'
    ? props.report.parameters.records.filter(
        (r) => r.status === 'drift' || r.status === 'conflict',
      )
    : [],
)
const parameter = computed(() =>
  props.report.parameters.records.find((p) => p.key === selected.value?.key),
)
const step = computed(() => parameter.value?.firstAffected ?? parameter.value?.step)
const suggestion = computed(() => {
  if (
    !selected.value ||
    !step.value ||
    !parameter.value ||
    !catalogPreviewAvailable(parameter.value) ||
    props.stale ||
    props.disabled
  )
    return undefined
  const candidate = {
    key: selected.value.key,
    value: selected.value.to,
    fromStep: step.value,
  }
  return props.canFork?.(candidate) ? candidate : undefined
})
const trial = computed(() =>
  selected.value?.source === 'project'
    ? props.report.comparison.experiments.find(
        (e) =>
          e.key === selected.value?.key && e.workspaceId === selected.value.workspaceId,
      )
    : undefined,
)
const prior = computed(() =>
  selected.value?.source === 'benchmark'
    ? decision.value?.references.find(
        (r) =>
          r.source === 'benchmark' &&
          r.disposition === 'reference' &&
          r.key === selected.value?.key &&
          r.value === selected.value.to,
      )
    : undefined,
)
</script>

<template>
  <section
    v-if="decision"
    class="ea-card qt-decision"
    :data-action="decision.action"
    :aria-label="t('ECC tuning advice', 'ECC 调参建议')"
  >
    <header class="ea-toolbar">
      <div class="ea-row">
        <span class="qa-kicker">{{ t('ECC tuning advice', 'ECC 调参建议') }}</span>
        <h3>{{ action(decision.action) }}</h3>
      </div>
      <span v-if="selected" class="ea-pill">{{ source(selected.source) }}</span>
      <button
        v-else-if="
          decision.action === 'resolve_blockers' || decision.action === 'review_evidence'
        "
        type="button"
        class="ea-btn"
        @click="emit('evidence', 'diagnostics')"
      >
        {{
          report.findings.length
            ? t('Inspect constraints', '查看调优约束')
            : t('Check evidence', '查看诊断详情')
        }}
      </button>
      <button
        v-else-if="decision.action === 'review_constraints'"
        type="button"
        class="ea-link"
        @click="emit('goals')"
      >
        {{ t('Edit constraints', '编辑约束') }} →
      </button>
      <button
        v-else-if="
          decision.action === 'review_tradeoffs' || decision.action === 'run_control'
        "
        type="button"
        class="ea-link"
        @click="emit('compare')"
      >
        {{ t('Compare workspaces', '对比工作区') }} →
      </button>
    </header>
    <div v-if="stale" role="status" class="ea-note" data-tone="warn">
      {{
        t(
          'The workspace has changed. Refresh before previewing.',
          '工作区已变化，请刷新后再预览。',
        )
      }}
    </div>
    <div v-if="primaryReason" class="ea-muted qt-primary-reason" :title="primaryReason">
      {{
        primaryReason === 'constraint_failed'
          ? t(
              'At least one workspace missed a bound. Compare the measured margins in project history.',
              '部分工作区的实测值未达到约束，请对照各工作区的余量。',
            )
          : reason(primaryReason)
      }}
    </div>
    <div v-if="drift.length" class="ea-row">
      {{ t('Check parameter sources', '核对参数来源') }}
      <template v-for="row in drift" :key="row.key">
        <button
          v-if="catalogPreviewAvailable(row)"
          type="button"
          class="ea-link"
          @click="emit('origin', row.key)"
        >
          {{ row.key }}
        </button>
        <code v-else>{{ row.key }}</code>
      </template>
    </div>
    <template v-if="selected">
      <div class="qt-suggestion ea-toolbar">
        <div>
          <code>{{ selected.key }}</code>
          <div class="qt-change">
            <span>{{ value(selected.from) }}</span> →
            <strong>{{ value(selected.to) }}</strong> {{ parameter?.unit }}
          </div>
          <span v-if="step" class="qt-note"
            >{{ t('First affected step', '最早受影响步骤') }} ·
            {{ stepTitleFor(step) }}</span
          >
        </div>
        <div v-if="parameter && catalogPreviewAvailable(parameter)" class="ea-row">
          <button
            type="button"
            class="ea-btn qt-primary"
            :disabled="disabled || stale"
            @click="emit('inspect', decision.decisionDigest)"
          >
            {{ t('Preview impact & rerun cost', '预览影响与重跑代价') }}
          </button>
          <button
            v-if="step"
            class="ea-btn"
            type="button"
            :disabled="disabled || stale"
            @click="emit('open-params-step', step)"
          >
            {{ term('edit_parameters') }}
          </button>
          <button
            v-if="suggestion"
            class="ea-btn"
            type="button"
            @click="emit('fork-suggestion', suggestion)"
          >
            {{ t('Create trial workspace', '新建候选试跑') }}
          </button>
        </div>
      </div>
    </template>
    <DecisionReferences :decision="decision" :report="report" :locale="locale">
      <ProjectTrial v-if="trial" :report="report" :locale="locale" :trial="trial" />
      <div v-if="parameter?.support">
        <strong>
          {{ t('Tool usage in this run', '本次运行实际使用') }} ·
          {{ term('consumption_' + parameter.support.consumption) }}
        </strong>
        <ParameterSupport :locale="locale" :support="parameter.support" />
      </div>
      <div v-if="prior" class="ea-note">
        <strong
          >{{ t('Benchmark release', 'Benchmark 版本') }} · {{ prior.origin }} ·
          {{ t('Samples', '样本') }} {{ prior.samples }}</strong
        >
        <p>
          {{
            t(
              'This is a historical benchmark setting. Its effect on this project needs measurement.',
              '这是 Benchmark 历史取值，在当前项目上的效果仍需实测。',
            )
          }}
        </p>
      </div>
    </DecisionReferences>
  </section>

  <section v-else class="ea-card qt-legacy">
    <h3>{{ t('Historical evidence only', '仅有历史依据') }}</h3>
    <p class="ea-muted">
      {{
        t(
          'This report predates unified ECC guidance. Its observations are available for comparison only.',
          '旧版报告没有 ECC 统一建议，历史记录仅供对照。',
        )
      }}
    </p>
    <details>
      <summary>
        {{ t('Legacy observations and hints', '旧版观察记录和提示') }} ·
        {{ report.comparison.experiments.length }}
      </summary>
      <p class="ea-muted">{{ term(report.comparison.nextAction) }}</p>
      <article
        v-for="e in report.comparison.experiments"
        :key="e.workspaceId + '/' + e.key"
        class="qt-panel ea-stack"
      >
        <div class="ea-row">
          <code>{{ e.key }} · {{ value(e.from) }} → {{ value(e.to) }}</code>
          <span v-if="e.type === 'replay'" class="ea-pill" data-tone="warn">{{
            t('Observation only · unverified', '仅历史观察 · 条件未核验')
          }}</span>
        </div>
        <ProjectTrial :report="report" :locale="locale" :trial="e" />
      </article>
    </details>
  </section>
</template>

<style scoped>
.qt-decision,
.qt-legacy {
  overflow-wrap: anywhere;
}
.qt-suggestion {
  background: var(--accent-soft);
  border: 1px solid color-mix(in srgb, var(--accent-color) 26%, var(--border-subtle));
  border-radius: 8px;
  padding: 12px;
}
.qt-change {
  font-size: 16px;
  font-variant-numeric: tabular-nums;
}
.qt-change strong {
  color: var(--accent-ink);
}
.qt-suggestion .qt-primary:not(:disabled) {
  background: var(--accent-color);
  border-color: var(--accent-color);
  color: var(--accent-contrast, white);
  font-weight: 600;
}
</style>
