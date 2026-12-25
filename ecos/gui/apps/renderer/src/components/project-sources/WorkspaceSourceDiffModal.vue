<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Dialog from 'primevue/dialog'
import type { WorkspaceSourceDiffResult } from '@ecos-studio/shared'
import { studioSourcesApi } from '@/api/studioSources'
import { useProjectSourcesI18n } from './projectSourcesI18n'
import { parseUnifiedSourceDiff } from './projectSourcesModel'

const props = defineProps<{
  projectRoot: string
  workspacePath: string
  workspaceLabel?: string
  busy?: boolean
  refreshDisabled?: boolean
}>()
const emit = defineEmits<{
  close: []
  'create-verification-branch': []
  'refresh-workspace': []
}>()
const t = useProjectSourcesI18n()
const result = ref<WorkspaceSourceDiffResult>()
const error = ref('')
const loading = ref(false)
const statusLabel = { added: 'added', removed: 'removed', modified: 'changed' } as const
const changes = computed(
  () =>
    result.value?.files.flatMap((file) =>
      file.status === 'unchanged'
        ? []
        : [
            {
              ...file,
              label: statusLabel[file.status],
              lines: parseUnifiedSourceDiff(file.unifiedDiff),
            },
          ],
    ) ?? [],
)

watch(
  [() => props.projectRoot, () => props.workspacePath],
  async ([root, workspace], _previous, onCleanup) => {
    let current = true
    onCleanup(() => {
      current = false
    })
    loading.value = true
    error.value = ''
    result.value = undefined
    try {
      const diff = await studioSourcesApi.diffWorkspace(root, workspace)
      if (current) result.value = diff
    } catch (reason) {
      if (current) error.value = reason instanceof Error ? reason.message : String(reason)
    } finally {
      if (current) loading.value = false
    }
  },
  { immediate: true },
)
</script>

<template>
  <Dialog
    :visible="true"
    modal
    :closable="!busy"
    :close-on-escape="!busy"
    :header="t('diffTitle')"
    :style="{ width: 'min(58rem, 94vw)' }"
    :pt="{ root: { class: 'source-diff-dialog' } }"
    @update:visible="!$event && emit('close')"
  >
    <p class="diff-workspace font-mono-tech">{{ workspaceLabel || workspacePath }}</p>
    <p v-if="loading" role="status">{{ t('diffLoading') }}</p>
    <p v-else-if="error" role="alert" class="diff-error">{{ error }}</p>
    <p v-else-if="!changes.length" role="status">{{ t('noChanges') }}</p>
    <div v-else class="diff-files">
      <article v-for="file in changes" :key="file.relativePath" class="diff-file">
        <header>
          <span class="diff-pill" :data-status="file.status">{{ t(file.label) }}</span>
          <strong data-user-content class="font-mono-tech">{{
            file.relativePath
          }}</strong>
        </header>
        <div
          class="diff-code font-mono-tech"
          tabindex="0"
          role="region"
          :aria-label="file.relativePath"
        >
          <div
            v-for="(line, index) in file.lines"
            :key="index"
            :class="'diff-' + line.kind"
          >
            {{ line.text === '\\ Diff preview truncated' ? t('truncated') : line.text }}
          </div>
        </div>
      </article>
    </div>
    <template #footer>
      <div class="diff-actions">
        <button
          type="button"
          class="diff-primary"
          :disabled="busy || loading"
          @click="emit('create-verification-branch')"
        >
          {{ t('branch') }}
        </button>
        <button
          type="button"
          :disabled="busy || loading || refreshDisabled"
          @click="emit('refresh-workspace')"
        >
          {{ t('refreshInPlace') }}
        </button>
      </div>
    </template>
  </Dialog>
</template>

<style scoped>
:global(.source-diff-dialog) {
  background: var(--bg-secondary);
}

.diff-workspace {
  margin: 0 0 0.85rem;
  overflow-wrap: anywhere;
  color: var(--text-secondary);
}

.diff-error {
  color: var(--error-color);
}

.diff-files {
  display: grid;
  gap: 0.75rem;
}

.diff-file {
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  border-radius: 0.45rem;
  background: var(--bg-secondary);
}

.diff-file > header {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  padding: 0.55rem 0.75rem;
  overflow-wrap: anywhere;
}

.diff-pill {
  flex: none;
  border: 1px solid currentColor;
  border-radius: 1rem;
  padding: 0.1rem 0.45rem;
  font-size: 0.75rem;
}

.diff-pill[data-status='added'],
.diff-added {
  color: var(--success-color);
}

.diff-pill[data-status='removed'],
.diff-removed {
  color: var(--error-color);
}

.diff-pill[data-status='modified'] {
  color: var(--warning-color);
}

.diff-code {
  max-height: 18rem;
  overflow: auto;
  border-top: 1px solid var(--border-subtle);
  background: var(--bg-primary);
  font-size: 0.77rem;
  line-height: 1.55;
  white-space: pre;
}

.diff-code > div {
  min-width: max-content;
  padding-inline: 0.75rem;
}

.diff-added {
  background: color-mix(in srgb, var(--success-color) 10%, transparent);
}

.diff-removed {
  background: color-mix(in srgb, var(--error-color) 10%, transparent);
}

.diff-header {
  color: var(--text-secondary);
}

.diff-hunk {
  color: var(--accent-color);
  background: var(--accent-soft);
}

.diff-actions {
  display: flex;
  justify-content: end;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.diff-actions button {
  padding: 0.5rem 0.8rem;
  color: var(--text-primary);
  background: var(--bg-tertiary);
  border: 1px solid var(--border-color);
  border-radius: 0.4rem;
}

.diff-actions .diff-primary {
  border-color: var(--accent-color);
  background: var(--accent-soft);
}

.diff-actions button:disabled {
  opacity: 0.55;
}
</style>
