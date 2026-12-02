<template>
  <Dialog
    :visible="true"
    modal
    maximizable
    :header="t('flowReportsTitle', { step: step.label })"
    :style="{ width: 'min(1100px, calc(100vw - 32px))' }"
    :draggable="false"
    @update:visible="$emit('close')"
  >
    <div class="reports-browser">
      <aside :aria-label="t('flowReportsList')">
        <div class="report-tools">
          <input
            v-model="query"
            type="search"
            :aria-label="t('flowReportsSearch')"
            :placeholder="t('flowReportsSearch')"
          />
          <button
            type="button"
            :disabled="loading"
            @click="void refresh()"
            :title="t('flowReportsRefresh')"
            :aria-label="t('flowReportsRefresh')"
          >
            <i class="ri-refresh-line" aria-hidden="true" />
          </button>
        </div>
        <p v-if="loading" role="status">{{ t('flowReportsLoading') }}</p>
        <p v-else-if="error" role="alert">{{ error }}</p>
        <p v-else-if="!files.length">{{ t('flowReportsEmpty') }}</p>
        <p v-else-if="!tree.length">{{ t('flowReportsNoMatches') }}</p>
        <ul v-else class="report-tree">
          <StepReportTreeNode
            v-for="node in tree"
            :key="node.id"
            :node="node"
            :selected-path="selectedPath"
            :expand-matches="query.trim()"
            @select="select"
          />
        </ul>
      </aside>
      <section
        :aria-label="t('flowReportPreview')"
        class="report-text"
        @keydown.ctrl.f="handleFindKey"
        @keydown.meta.f="handleFindKey"
      >
        <div v-if="selectedPath" class="report-tools preview-tools">
          <span :title="selectedLabel">{{ selectedLabel }}</span>
          <button type="button" :disabled="!content" @click="openFind">
            {{ t('flowReportFind') }}
          </button>
          <button type="button" :disabled="!content" @click="void copy(content)">
            {{ t('flowReportCopy') }}
          </button>
          <button type="button" @click="void copy(selectedPath)">
            {{ t('flowReportCopyPath') }}
          </button>
        </div>
        <p v-if="copyStatus" role="status">{{ t(copyStatus) }}</p>
        <p v-if="contentLoading" role="status">{{ t('flowReportLoading') }}</p>
        <p v-else-if="contentError" role="alert">{{ contentError }}</p>
        <template v-else-if="selectedPath">
          <p v-if="truncated" role="status">{{ t('flowReportTruncated') }}</p>
          <p v-if="!content">{{ t('flowReportNoContent') }}</p>
          <FlowLogCodeViewer
            v-else
            ref="viewer"
            :content="content"
            :channel-key="selectedPath"
            :aria-label="t('flowReportPreview')"
            start-at-top
          />
        </template>
        <p v-else>{{ t('flowReportSelect') }}</p>
      </section>
    </div>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, ref, toRef } from 'vue'
import Dialog from 'primevue/dialog'
import {
  useStepReportsBrowser,
  type StepReportFile,
} from '@/composables/useStepReportsBrowser'
import FlowLogCodeViewer from '@/components/FlowLogCodeViewer.vue'
import { copyFlowLogText } from '@/components/flowLogCopy'
import { useI18n } from '@/i18n'
import StepReportTreeNode from './StepReportTreeNode.vue'
import { buildStepReportsTree, reportRelativePath } from './stepReportsTree'
import type { DashboardFlowStep } from './flowDashboardData'

const props = defineProps<{ step: DashboardFlowStep }>()
defineEmits<{ close: [] }>()
const { t } = useI18n()
const {
  files,
  selectedPath,
  content,
  error,
  contentError,
  loading,
  contentLoading,
  truncated,
  refresh,
  selectReport,
} = useStepReportsBrowser(toRef(() => props.step.id))
const query = ref('')
const tree = computed(() => buildStepReportsTree(files.value, query.value))
const viewer = ref<InstanceType<typeof FlowLogCodeViewer> | null>(null)
const selectedLabel = computed(() =>
  reportRelativePath(
    files.value.find((file) => file.path === selectedPath.value)?.label ?? '',
  ),
)
const copyStatus = ref<'flowReportCopied' | 'flowReportCopyFailed'>()

function select(file: StepReportFile): void {
  copyStatus.value = undefined
  void selectReport(file)
}
function openFind(): void {
  viewer.value?.openFind?.()
}
function handleFindKey(event: KeyboardEvent): void {
  if (!event.defaultPrevented && content.value) {
    event.preventDefault()
    openFind()
  }
}
async function copy(text: string): Promise<void> {
  const { ok } = await copyFlowLogText(text)
  copyStatus.value = ok ? 'flowReportCopied' : 'flowReportCopyFailed'
}
</script>

<style scoped>
.reports-browser {
  display: grid;
  grid-template-columns: minmax(160px, 28%) minmax(0, 1fr);
  height: min(65vh, 640px);
  gap: 12px;
  color: var(--text-primary);
}
aside,
.report-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 8px;
}
.report-tools {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
}
.preview-tools {
  flex-wrap: wrap;
}
.report-tools span {
  flex: 1 1 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.report-tools input,
.report-tools button {
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 4px;
  background: var(--bg-secondary);
  color: var(--text-primary);
}
.report-tools input {
  min-width: 0;
  width: 100%;
}
.report-tools button:not(:disabled) {
  cursor: pointer;
}
.report-tools button:disabled {
  opacity: 0.5;
}
.report-tree {
  overflow: auto;
  margin: 4px 0 0;
  padding: 0;
  list-style: none;
}
p {
  font-size: 12px;
  color: var(--text-secondary);
}
@media (max-width: 640px) {
  .reports-browser {
    grid-template-columns: 1fr;
    grid-template-rows: 30% minmax(0, 1fr);
  }
}
</style>
