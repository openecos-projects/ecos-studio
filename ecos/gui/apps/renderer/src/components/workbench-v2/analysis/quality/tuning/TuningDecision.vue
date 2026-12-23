<script setup lang="ts">
import { computed } from 'vue'
import DecisionReferences from './DecisionReferences.vue'
import ParameterSupport from './ParameterSupport.vue'
import ProjectTrial from './ProjectTrial.vue'
import { useDecisionLabels } from './decisionLabels'
import { useTuningLabels } from './tuningLabels'
import {
  catalogPreviewAvailable,
  type EvidencePage,
  type TuningProps,
} from './tuningModel'

const props = defineProps<
  Pick<TuningProps, 'report' | 'locale' | 'stale'> & { disabled: boolean }
>()
const emit = defineEmits<{
  inspect: [digest: string]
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
    :aria-label="t('ECC guidance', 'ECC 建议')"
  >
    <header class="ea-toolbar">
      <div class="ea-row">
        <span class="qa-kicker">{{ t('ECC guidance', 'ECC 建议') }}</span>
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
        {{ t('Inspect constraints', '查看调优约束') }}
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
          <span v-if="parameter?.firstAffected" class="qt-note"
            >{{ t('First affected step', '最早受影响步骤') }} ·
            {{ parameter.firstAffected }}</span
          >
        </div>
        <div class="qt-preview">
          <button
            type="button"
            class="ea-btn qt-action"
            :disabled="disabled || stale"
            @click="emit('inspect', decision.decisionDigest)"
          >
            {{ t('Preview this change', '预览这项调整') }}
          </button>
          <span class="qt-note">{{
            t('Read only. No edits or runs.', '只读预览，不写参数、不运行步骤。')
          }}</span>
        </div>
      </div>
      <ProjectTrial v-if="trial" :report="report" :locale="locale" :trial="trial" />
      <details v-if="parameter?.support">
        <summary>
          {{ t('Tool usage in this run', '本次运行实际使用') }} ·
          {{ term('consumption_' + parameter.support.consumption) }}
        </summary>
        <ParameterSupport :locale="locale" :support="parameter.support" />
      </details>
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
    </template>
    <div v-else-if="decision.action !== 'select_objectives'" class="qt-note">
      {{
        t(
          'ECC did not select a parameter change for preview.',
          'ECC 未选出可预览的改动。',
        )
      }}
    </div>
    <DecisionReferences :decision="decision" :report="report" :locale="locale" />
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
.qt-preview {
  display: grid;
  gap: 4px;
  justify-items: start;
}
</style>
