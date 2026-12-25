<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from '@/i18n'
import type { ProjectWorkspace } from '@/utils/projectManagement'
import { desktopQualitySource } from '../workbench-v2/analysis/quality/qualitySource'
import { useQualityReport } from '../workbench-v2/analysis/quality/useQualityReport'
import MeasuredChanges from '../workbench-v2/analysis/quality/tuning/MeasuredChanges.vue'
import PpaTradeoffs from '../workbench-v2/analysis/quality/tuning/PpaTradeoffs.vue'
import ResourceHistory from '../workbench-v2/analysis/quality/tuning/ResourceHistory.vue'
import {
  buildQuery,
  type Query,
} from '../workbench-v2/analysis/quality/tuning/tuningModel'
import '../workbench-v2/analysis/analysisTheme.css'
import '../workbench-v2/analysis/quality/tuning/tuning.css'

type Workspace = Pick<ProjectWorkspace, 'id' | 'workspacePath' | 'status'>
const props = defineProps<{
  workspaces: Workspace[]
  selectedId?: string
  baselineId?: string | null
  loading?: boolean
  disabled?: boolean
}>()
const emit = defineEmits<{
  select: [id: string]
  open: [workspace: Workspace, destination: 'quality' | 'flow']
  create: []
}>()
const { locale: language } = useI18n()
const locale = computed(() => (language.value === 'zh-CN' ? 'zh' : 'en'))
const t = (en: string, zh: string) => (locale.value === 'zh' ? zh : en)
const choices = computed(() =>
  props.workspaces.filter((w) => w.status !== 'archived' && w.workspacePath),
)
const active = computed(
  () => choices.value.find((w) => w.id === props.selectedId) ?? choices.value[0],
)
const alternatives = computed(() =>
  choices.value.filter((w) => w.id !== active.value?.id),
)
const path = computed(() => (props.loading ? undefined : active.value?.workspacePath))
const source = computed(() => (path.value ? desktopQualitySource(path.value) : undefined))
const baseline = computed(
  () => alternatives.value.find((w) => w.id === props.baselineId)?.id,
)
const initial = computed<Query>(() => (baseline.value ? { compare: baseline.value } : {}))
const { report, request, pending, error, refresh, preview } = useQualityReport(
  source,
  undefined,
  initial,
)
const locked = computed(() => pending.value || error.value === 'stale')
const measured = computed(
  () =>
    report.value &&
    (report.value.history.steps.some(
      (step) =>
        step.elapsedSeconds ||
        step.peakRssMiB ||
        step.currentSeconds != null ||
        step.currentPeakRssMiB != null,
    ) ||
      report.value.history.workspaces.some(
        (w) =>
          w.states.execution !== 'not_started' ||
          w.elapsedSeconds != null ||
          w.peakRssMiB != null,
      ) ||
      report.value.comparison.points.some((p) => Object.keys(p.metrics).length) ||
      report.value.comparison.deltas.length),
)
function update(change: Query) {
  try {
    preview(buildQuery(request.value, change))
  } catch {
    error.value = 'invalid'
  }
}
function compare(id: string) {
  if (!id || alternatives.value.some((w) => w.id === id))
    update({ compare: id || undefined })
}
function open(id: string) {
  const workspace = choices.value.find((w) => w.id === id)
  if (workspace) emit('open', workspace, 'flow')
}
</script>
<template>
  <div class="ea-view hub-compare">
    <div v-if="!active" class="ea-row">
      {{
        t(
          'Create a workspace to compare saved runs.',
          '新建工作区并运行后，即可对比实测结果。',
        )
      }}
      <button class="ea-btn" type="button" :disabled="disabled" @click="emit('create')">
        {{ t('New workspace', '新建工作区') }}
      </button>
    </div>
    <div v-else class="qa-tuning ea-stack">
      <header class="ea-toolbar">
        <div class="ea-row">
          <label class="ea-row"
            >{{ t('Current workspace', '当前工作区') }}
            <select
              class="qt-input"
              :value="active.id"
              @change="emit('select', ($event.target as HTMLSelectElement).value)"
            >
              <option data-user-content v-for="w in choices" :key="w.id" :value="w.id">
                {{ w.id }}
              </option>
            </select>
          </label>
          <label class="ea-row"
            >{{ t('Baseline', '对照基线') }}
            <select
              class="qt-input"
              :value="request.compare ?? ''"
              :disabled="locked || loading || !alternatives.length"
              @change="compare(($event.target as HTMLSelectElement).value)"
            >
              <option value="">{{ t('Automatic', '自动') }}</option>
              <option
                data-user-content
                v-for="w in alternatives"
                :key="w.id"
                :value="w.id"
              >
                {{ w.id }}
              </option>
            </select>
          </label>
        </div>
        <div class="ea-row">
          <button type="button" class="ea-link" @click="emit('open', active, 'quality')">
            {{ t('Open current workspace’s Tuning Advisor', '打开当前工作区调参建议') }} →
          </button>
          <button
            type="button"
            class="ea-btn"
            :disabled="pending || loading"
            @click="refresh"
          >
            {{ t('Refresh', '刷新') }}
          </button>
        </div>
      </header>
      <div v-if="pending || loading" role="status" class="ea-muted">
        {{ t('Reading saved results…', '正在读取实测结果…') }}
      </div>
      <div v-if="error" class="ea-note ea-row" data-tone="warn" role="alert">
        {{
          error === 'stale'
            ? t(
                'Workspace changed. Refresh to compare again.',
                '工作区已更新，请刷新后再对比。',
              )
            : t(
                'Could not read saved results. Check the workspace and ECC version.',
                '无法读取实测结果，请检查工作区和 ECC 版本。',
              )
        }}
        <span v-if="report">{{
          t('Showing previous results.', '下方为上一次读取的结果。')
        }}</span>
        <button class="ea-link" type="button" @click="open(active.id)">
          {{ t('Open workspace', '打开工作区') }}
        </button>
      </div>
      <template v-if="report && measured">
        <section class="ea-card">
          <h3>
            {{ t('Measured changes & PPA trade-offs', '工作区实测变化与 PPA 权衡') }}
          </h3>
          <MeasuredChanges :report="report" :locale="locale" />
          <PpaTradeoffs
            :report="report"
            :locale="locale"
            :pending="locked"
            @compare="compare"
            @open="open"
          />
        </section>
        <ResourceHistory
          :report="report"
          :request="request"
          :locale="locale"
          :pending="locked"
          @preview="update"
          @compare="compare"
          @open="open"
        />
      </template>
      <div v-else-if="report && !error" class="ea-row">
        {{
          t(
            'No saved runs yet. Run a workspace to see results here.',
            '还没有实测结果，运行工作区后即可查看对比。',
          )
        }}
        <button type="button" class="ea-btn" @click="open(active.id)">
          {{ t('Open workspace', '打开工作区') }}
        </button>
      </div>
    </div>
  </div>
</template>
<style scoped>
.hub-compare header .ea-row select.qt-input {
  max-width: 20ch;
}
</style>
