<script setup lang="ts">
import { localizedStatus } from '@/i18n/statusLabel'
import { computed, nextTick, ref } from 'vue'
import { useWorkspace } from '@/composables/useWorkspace'
import { useSignoffPackageExport } from '@/composables/useSignoffPackageExport'
import { useDesignReportExport } from '@/composables/useDesignReportExport'
import { useWorkbenchI18n } from './workbenchV2I18n'
import type { AnalysisTab } from './workbenchNavigation'
const props = defineProps<{
  gates: { tab: AnalysisTab; caption?: string; state: string }[]
  running: boolean
}>()
const emit = defineEmits<{ analysis: [tab: AnalysisTab] }>()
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
const { w, label } = useWorkbenchI18n()
selectedFormat.value = 'markdown'
const printing = ref(false)
const busy = computed(() => loading.value || props.running)
async function exportReport(print: boolean) {
  if (busy.value) return
  await loadWorkspaceReportData()
  if (!reportData.value || !generatedContent.value) return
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
</script>
<template>
  <section class="wb-stack">
    <div class="wb-row tech-card wb-card">
      <button
        v-for="gate in gates"
        :key="gate.caption ?? gate.tab"
        class="wb-button"
        @click="emit('analysis', gate.tab)"
      >
        {{ gate.caption ?? w(gate.tab) }} ·
        <strong
          :class="{
            'wb-good': gate.state === 'pass',
            'wb-bad': gate.state === 'failed',
            'wb-warn': gate.state === 'warning',
          }"
          >{{ localizedStatus(gate.state) }}</strong
        >
      </button>
    </div>
    <div class="wb-stack tech-card wb-card">
      <div class="wb-row">
        <button
          class="wb-button wb-primary"
          :disabled="running || review.loading"
          @click="review.visible ? refreshSignoffPackageReview() : exportSignoffPackage()"
        >
          {{ w('review') }}
        </button>
        <button
          v-if="review.visible"
          class="wb-button"
          :disabled="running || !canConfirmSignoffPackageExport || !review.result"
          @click="confirmSignoffPackageExport()"
        >
          {{ w('exportPackage') }}
        </button>
      </div>
      <p v-if="review.loading" role="status">
        {{ label('Checking signoff artifacts…', '正在检查签核产物…') }}
      </p>
      <p v-else-if="review.error" class="wb-bad" role="alert">{{ review.error }}</p>
      <template v-else-if="review.result">
        <strong>{{ localizedStatus(review.result.status) }}</strong>
        <ul>
          <li v-for="group in review.result.groups" :key="group.id">
            <strong>{{ group.label }}</strong> · {{ group.available }}/{{
              group.expected
            }}
            · {{ group.summary }}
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
    </div>
    <div class="tech-card wb-card wb-stack">
      <h3>{{ w('exportReport') }}</h3>
      <div class="wb-row">
        <button class="wb-button" :disabled="busy" @click="exportReport(false)">
          {{ w('markdown') }}
        </button>
        <button class="wb-button" :disabled="busy" @click="exportReport(true)">
          {{ w('print') }}
        </button>
      </div>
      <p v-if="loading" role="status">
        {{ label('Generating design report…', '正在生成设计报告…') }}
      </p>
      <p v-else-if="error" class="wb-bad" role="alert">{{ error }}</p>
      <details v-if="generatedContent">
        <summary>{{ label('Report preview', '报告预览') }}</summary>
        <pre class="wb-log font-mono-tech">{{ generatedContent }}</pre>
      </details>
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
