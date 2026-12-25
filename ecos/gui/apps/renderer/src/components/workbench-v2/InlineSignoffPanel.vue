<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { missingMacroGds } from './signoffChecks'
import MarkdownIt from 'markdown-it'
import type { ChecklistFinding } from '@ecos-studio/shared'
import { localizedStatus } from '@/i18n/statusLabel'
import { computed, nextTick, ref } from 'vue'
import { useWorkspace } from '@/composables/useWorkspace'
import { useSignoffPackageExport } from '@/composables/useSignoffPackageExport'
import { useDesignReportExport } from '@/composables/useDesignReportExport'
import { useWorkbenchI18n } from './workbenchV2I18n'
import type { AnalysisTab } from './workbenchNavigation'
import type { JourneyStep } from './workspaceJourney'
import ReceiptActions from './ReceiptActions.vue'
import SignoffChecklistTable from './SignoffChecklistTable.vue'

const props = withDefaults(
  defineProps<{
    gates: { tab: AnalysisTab; caption?: string; state: string; detail?: string }[]
    running: boolean
    workspacePath?: string
    findings?: ChecklistFinding[]
    steps?: JourneyStep[]
  }>(),
  { findings: () => [], steps: () => [] },
)
const emit = defineEmits<{
  analysis: [tab: AnalysisTab]
  'open-layout': [step: string]
}>()
const { currentProject, workspaceSession, showToast } = useWorkspace()
const {
  signoffPackageReview: review,
  exportSignoffPackage,
  refreshSignoffPackageReview,
  confirmSignoffPackageExport,
  canConfirmSignoffPackageExport,
} = useSignoffPackageExport({ currentProject, workspaceSession, showToast })
const {
  loading,
  error,
  reportData,
  generatedContent,
  selectedFormat,
  loadWorkspaceReportData,
  saveCurrentReport,
} = useDesignReportExport({ currentProject, workspaceSession, showToast })
const { w, label, analysisTabLabel } = useWorkbenchI18n()
selectedFormat.value = 'markdown'
// Render report tables without loading external resources from workspace text.
const markdown = new MarkdownIt({ html: false }).disable(['image', 'link', 'autolink'])
const preview = computed(() => markdown.render(generatedContent.value))
const printing = ref(false)
const busy = computed(() => loading.value || props.running)
function togglePreview(event: Event) {
  const details = event.currentTarget as HTMLDetailsElement
  if (details.open && !busy.value && (!generatedContent.value || error.value)) {
    void loadWorkspaceReportData()
  }
}
async function exportReport(print: boolean) {
  if (busy.value) return
  await loadWorkspaceReportData()
  if (busy.value || error.value || !reportData.value || !generatedContent.value) return
  if (!print) {
    await saveCurrentReport()
    return
  }
  printing.value = true
  await nextTick()
  try {
    window.print()
  } finally {
    printing.value = false
  }
}

function gateTone(state: string) {
  switch (state.toLowerCase()) {
    case 'pass':
    case 'passed':
    case 'success':
    case 'succeeded':
    case 'ready':
      return 'wb-good'
    case 'failed':
    case 'fail':
    case 'blocked':
    case 'error':
      return 'wb-bad'
    case 'warning':
    case 'warn':
    case 'attention':
      return 'wb-warn'
    default:
      return 'wb-muted'
  }
}

const macroWarnings = computed(() => missingMacroGds(props.findings))
const requiredGroups = computed(
  () => review.value.result?.groups.filter((group) => group.expected > 0) ?? [],
)
const hardenPending = computed(() =>
  props.steps.some(
    (step) =>
      step.id.toLowerCase() === 'harden' &&
      !['succeeded', 'success', 'warning'].includes(step.state.toLowerCase()),
  ),
)
const unavailable = computed(() => !requiredGroups.value.length || hardenPending.value)
const canExportPackage = computed(
  () =>
    !props.running &&
    canConfirmSignoffPackageExport.value &&
    !unavailable.value &&
    macroWarnings.value.length === 0,
)
const blockers = computed(() => {
  const upstream = props.findings.filter(
    (f) => f.blocked && f.step.toLowerCase() !== 'harden',
  )
  if (upstream.length)
    return [...new Set(upstream.map((f) => f.step.toUpperCase() + ' · ' + f.title))].join(
      ' / ',
    )
  return props.gates
    .filter((g) => /^(failed|blocked|fail)$/i.test(g.state))
    .map((g) => g.caption ?? analysisTabLabel(g.tab))
    .join(' / ')
})
const provenanceSummary = computed(() => {
  const prov = review.value.result?.provenance
  if (!prov) return null
  const origin = prov.sourceWorkspaceId
    ? prov.branchStep
      ? `${prov.sourceWorkspaceId}@${prov.branchStep}`
      : prov.sourceWorkspaceId
    : ''
  const resolvedCount = Object.keys(prov.resolvedSteps ?? {}).length
  switch (prov.packageScope) {
    case 'full_rtl2gds':
      return {
        badge: label('Full RTL→GDS', '完整 RTL→GDS'),
        detail: '',
      }
    case 'continued_from_step':
      return {
        badge: label('Continued Fork', '续跑继承分支'),
        detail: origin
          ? label(
              `Inherited upstream steps from ${origin} (${prov.inheritedSteps.length} steps)`,
              `继承自 ${origin}（含 ${prov.inheritedSteps.length} 个上游步骤）`,
            )
          : '',
      }
    case 'bounded_with_lineage':
      return {
        badge: label('Lineage Verified (SHA-256)', '跨工作区谱系补齐（SHA-256 已校验）'),
        detail: origin
          ? label(
              `Resolved ${resolvedCount} upstream signoff step(s) from ${origin}`,
              `已从 ${origin} 校验补齐 ${resolvedCount} 个上游签核步骤`,
            )
          : '',
      }
    case 'post_synthesis_handoff':
      return {
        badge: label('Post-Synthesis Handoff', '综合后网表入口交付'),
        detail: label(
          'External gate-level netlist entry (no synthesis stage in flow).',
          '外部综合后网表入口（流程不含综合阶段，物理与时序签核门禁均完整生效）。',
        ),
      }
    case 'def_handoff':
      return {
        badge: label('DEF Handoff', 'DEF 入口交付'),
        detail: label(
          'External DEF/netlist entry (no synthesis stage in flow).',
          '外部 DEF/网表入口（流程不含综合阶段，物理与时序签核门禁均完整生效）。',
        ),
      }
    default:
      return { badge: prov.packageScope, detail: origin }
  }
})
defineExpose({ exportSignoffPackage })
</script>
<template>
  <section class="wb-stack">
    <div
      v-if="gates.length"
      class="gate-strip"
      role="group"
      :aria-label="label('Signoff gates', '签核门禁')"
    >
      <button
        v-for="gate in gates"
        :key="`${gate.tab}:${gate.caption ?? ''}`"
        type="button"
        class="gate tech-card"
        :class="gateTone(gate.state)"
        @click="emit('analysis', gate.tab)"
      >
        <span class="gate-caption">{{ gate.caption ?? analysisTabLabel(gate.tab) }}</span>
        <i class="ri-arrow-right-s-line" aria-hidden="true" />
        <strong>{{ localizedStatus(gate.state) }}</strong>
        <small v-if="gate.detail" class="wb-muted">{{ gate.detail }}</small>
      </button>
    </div>

    <p
      v-for="warning in macroWarnings"
      :key="warning.step + warning.id"
      class="wb-card wb-bad"
      role="alert"
    >
      <strong>{{
        label('Missing macro GDS · Not foundry tapeout GDS', '宏 GDS 缺失 · 非制造级 GDS')
      }}</strong>
      {{ stepTitleFor(warning.step) }} · {{ warning.summary }}
    </p>
    <SignoffChecklistTable
      v-if="findings.length"
      :key="workspacePath"
      :workspace-path="workspacePath"
      :findings="findings"
      :steps="steps"
      @open-layout="emit('open-layout', $event)"
    />
    <p v-else class="wb-card wb-muted" role="status">
      {{ label('No checklist findings yet.', '暂无检查清单结果。') }}
    </p>

    <div class="delivery">
      <section class="wb-stack tech-card wb-card">
        <h3>
          <i class="ri-archive-line" aria-hidden="true" />
          {{ label('Signoff Package Review & Export', '签核包检查与导出') }}
        </h3>
        <div class="wb-row">
          <button
            type="button"
            class="wb-button"
            :class="{ 'wb-primary': !canExportPackage }"
            :disabled="running || review.loading"
            @click="
              review.visible ? refreshSignoffPackageReview() : exportSignoffPackage()
            "
          >
            {{ w('review') }}
          </button>
          <button
            type="button"
            class="wb-button"
            :class="{ 'wb-primary': canExportPackage }"
            :disabled="!canExportPackage"
            @click="confirmSignoffPackageExport()"
          >
            {{ w('exportPackage') }}
          </button>
        </div>
        <p v-if="review.loading" role="status">
          {{ label('Checking signoff artifacts…', '正在检查签核产物…') }}
        </p>
        <div
          v-else-if="
            review.error || (review.visible && (unavailable || macroWarnings.length))
          "
          class="wb-bad"
          role="alert"
        >
          <strong>{{ label('Blocked / Unavailable', '阻塞 / 不可用') }}</strong>
          <p v-if="macroWarnings.length">
            {{ label('Not foundry tapeout GDS', '非制造级 GDS') }} ·
            {{ macroWarnings.map((f) => f.summary).join(' · ') }}
          </p>
          <p v-if="unavailable && !review.error">
            {{
              label(
                'Signoff manifest unavailable or Harden has not completed.',
                '签核清单不可用或 Harden 尚未完成。',
              )
            }}
          </p>
          <p v-if="blockers">
            {{ label('Upstream blockers', '上游阻塞项') }} · {{ blockers }}
          </p>
          <p v-if="review.error">{{ review.error }}</p>
          <p v-for="risk in review.result?.risks" :key="risk.title">
            {{ risk.title }} · {{ risk.summary }}
          </p>
        </div>
        <p v-else-if="!review.visible" class="wb-muted">
          {{
            running
              ? label(
                  'Wait for the flow to finish before reviewing.',
                  '流程结束后可检查签核包。',
                )
              : label(
                  'Review the signoff package before exporting.',
                  '请先检查签核包，再导出。',
                )
          }}
        </p>
        <template v-else-if="review.result">
          <strong :class="gateTone(review.result.status)">{{
            localizedStatus(review.result.status)
          }}</strong>
          <p v-if="provenanceSummary" class="provenance-banner">
            <span class="provenance-badge">{{ provenanceSummary.badge }}</span>
            <small v-if="provenanceSummary.detail" class="wb-muted">
              {{ provenanceSummary.detail }}
            </small>
          </p>
          <ul class="wb-stack">
            <li v-for="group in requiredGroups" :key="group.id" class="artifact">
              <strong>{{ group.label }}</strong>
              <progress
                :aria-label="group.label"
                :max="group.expected || 1"
                :value="group.available"
              />
              <span class="tabular-nums">{{ group.available }}/{{ group.expected }}</span>
              <small class="wb-muted">{{ group.summary }}</small>
            </li>
          </ul>
          <details
            v-for="risk in review.result.risks"
            :key="`${risk.severity}:${risk.title}`"
          >
            <summary>{{ risk.title }} · {{ localizedStatus(risk.severity) }}</summary>
            <p>{{ risk.summary }}</p>
            <ul>
              <li
                v-for="detail in risk.details"
                :key="`${detail.label}:${detail.location}`"
              >
                {{ detail.label }} · {{ localizedStatus(detail.state) }} ·
                {{ detail.reason }}
                <ul v-if="detail.evidence.length">
                  <li
                    v-for="item in detail.evidence"
                    :key="`${item.kind}:${item.path}:${item.selector}`"
                  >
                    <code>{{ item.path }} {{ item.selector }}</code>
                  </li>
                </ul>
              </li>
            </ul>
          </details>
        </template>
      </section>
      <section class="tech-card wb-card wb-stack">
        <h3>
          <i class="ri-file-chart-line" aria-hidden="true" />
          {{ label('Design Report Export', '设计报告导出') }}
        </h3>
        <div class="wb-row">
          <button
            type="button"
            class="wb-button"
            :disabled="busy"
            @click="exportReport(false)"
          >
            {{ w('markdown') }}
          </button>
          <button
            type="button"
            class="wb-button"
            :disabled="busy"
            @click="exportReport(true)"
          >
            {{ w('print') }}
          </button>
        </div>
        <ReceiptActions :handle="workspaceSession?.workspaceId" :disabled="busy" />
        <p v-if="loading" role="status">
          {{ label('Generating design report…', '正在生成设计报告…') }}
        </p>
        <p v-else-if="error" class="wb-bad" role="alert">{{ error }}</p>
        <details v-if="!running" @toggle="togglePreview">
          <summary>{{ label('Report preview', '报告预览') }}</summary>
          <div
            v-if="generatedContent && !loading && !error"
            class="report-preview"
            v-html="preview"
          />
        </details>
      </section>
    </div>
    <Teleport v-if="printing" to="body">
      <pre class="wb-print-report">{{ generatedContent }}</pre>
    </Teleport>
  </section>
</template>
<style>
.wb-print-report {
  display: none;
}
@media print {
  body:has(> .wb-print-report) > :not(.wb-print-report) {
    display: none !important;
  }
  body > .wb-print-report {
    display: block;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    color: var(--text-primary);
    font-size: 10pt;
  }
}
</style>

<style scoped>
.gate-strip,
.delivery {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(104px, 100%), 1fr));
  gap: 8px;
  min-width: 0;
}
.gate {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-content: start;
  align-items: center;
  gap: 3px;
  padding: 9px 10px;
  text-align: start;
  border-inline-start: 3px solid currentColor;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.gate-caption {
  font-weight: 600;
  color: var(--text-primary);
}
.gate strong,
.gate small {
  grid-column: 1 / -1;
}
.gate strong {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.gate strong::before {
  content: '';
  width: 6px;
  height: 6px;
  background: currentColor;
  border-radius: 50%;
}
.gate i {
  color: var(--text-secondary);
  opacity: 0.5;
}
.gate:is(:hover, :focus-visible) {
  background: var(--accent-soft);
  box-shadow: var(--shadow-popover);
}
.gate:is(:hover, :focus-visible) i {
  opacity: 1;
  color: var(--accent-ink);
}
.gate:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: 1px;
}
.delivery {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  overflow-wrap: anywhere;
}
.delivery section {
  grid-template-columns: minmax(0, 1fr);
}
.delivery h3 i {
  color: var(--accent-ink);
  margin-inline-end: 4px;
}
.provenance-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin: 0;
}
.provenance-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--accent-soft);
  color: var(--accent-ink);
}
.artifact {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 28% auto;
  align-items: center;
  gap: 2px 10px;
}
.artifact progress {
  width: 100%;
  height: 7px;
  accent-color: var(--accent-color);
}
.artifact small {
  grid-column: 1 / -1;
}
details {
  border-top: 1px solid var(--border-subtle);
  padding-top: 8px;
}
summary {
  color: var(--accent-ink);
  cursor: pointer;
}
details ul {
  padding-inline-start: 18px;
  list-style: disc;
}
.report-preview {
  margin-top: 8px;
  padding: 12px;
  max-height: 340px;
  overflow: auto;
  background: var(--bg-primary);
  border-radius: 6px;
  font-size: 12px;
}
.report-preview :deep(:is(h1, h2, h3, h4)) {
  font-size: 1.1em;
  font-weight: 650;
  margin-block: 8px 4px;
}
.report-preview :deep(:is(th, td)) {
  border: 1px solid var(--border-color);
  padding: 4px 8px;
  white-space: nowrap;
}
.report-preview :deep(ul) {
  list-style: disc;
  padding-inline-start: 18px;
}
@media (max-width: 859px) {
  .delivery {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
