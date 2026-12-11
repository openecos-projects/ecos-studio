<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Dialog from 'primevue/dialog'
import { buildParameterDiff, selectedParameterSets } from './workspaceCompare'
import { useProjectHubI18n } from './projectHubI18n'

const props = defineProps<{
  visible: boolean
  workspaceA: string
  workspaceB: string
  parametersA: Record<string, unknown>
  parametersB: Record<string, unknown>
  disabled?: boolean
}>()

const emit = defineEmits<{
  close: []
  swap: []
  fork: [sourceId: string, sets: string[]]
}>()

const t = useProjectHubI18n()
const selectedKeys = ref<string[]>([])

watch([() => props.visible, () => props.workspaceA, () => props.workspaceB], () => {
  selectedKeys.value = []
})

const diffRows = computed(() =>
  buildParameterDiff(props.parametersA, props.parametersB).filter((row) => row.changed),
)

const selectedSets = computed(() =>
  selectedParameterSets(diffRows.value, selectedKeys.value),
)

function formatValue(value: unknown): string {
  return value === undefined
    ? '—'
    : typeof value === 'string'
      ? value
      : JSON.stringify(value)
}

function handleFork() {
  if (props.disabled || !selectedSets.value.length) return
  emit('fork', props.workspaceA, selectedSets.value)
}
</script>

<template>
  <Dialog
    :visible="visible"
    modal
    :header="t('paramDiffDialogTitle')"
    :style="{ width: 'min(52rem, 94vw)' }"
    @update:visible="!$event && emit('close')"
  >
    <div class="param-diff-dialog">
      <div class="hub-row hub-between param-diff-toolbar">
        <div class="hub-row">
          <span class="hub-pill font-mono-tech">{{ workspaceA }}</span>
          <span class="param-diff-vs" aria-hidden="true">vs</span>
          <span class="hub-pill font-mono-tech">{{ workspaceB }}</span>
          <span class="hub-pill tabular-nums">
            {{ t('paramDiffCount', { count: diffRows.length }) }}
          </span>
        </div>
        <button
          type="button"
          class="param-diff-btn"
          :disabled="disabled"
          @click="emit('swap')"
        >
          <i class="ri-arrow-left-right-line" aria-hidden="true"></i>
          <span>{{ t('swapWorkspaces') }}</span>
        </button>
      </div>

      <p v-if="!diffRows.length" class="hub-note param-diff-empty">
        {{ t('noParamDiff', { a: workspaceA, b: workspaceB }) }}
      </p>

      <template v-else>
        <p class="hub-note">
          {{ t('paramDiffMergeHint', { a: workspaceA, b: workspaceB }) }}
        </p>
        <div class="hub-table-scroll param-diff-table-wrap">
          <table class="hub-table param-diff-table">
            <thead>
              <tr>
                <th>{{ t('parameter') }}</th>
                <th class="font-mono-tech">{{ workspaceA }}</th>
                <th class="font-mono-tech">{{ workspaceB }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in diffRows" :key="row.key" class="hub-parameter-change">
                <th scope="row" class="font-mono-tech">
                  <label class="param-diff-check-label">
                    <input
                      v-model="selectedKeys"
                      type="checkbox"
                      :value="row.key"
                      :disabled="!row.selectable || disabled"
                    />
                    <span>{{ row.key }}</span>
                  </label>
                </th>
                <td class="font-mono-tech">{{ formatValue(row.valueA) }}</td>
                <td class="font-mono-tech">{{ formatValue(row.valueB) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <footer class="hub-row hub-between param-diff-footer">
        <button type="button" class="param-diff-btn" @click="emit('close')">
          {{ t('close') }}
        </button>
        <button
          v-if="diffRows.length"
          type="button"
          class="param-diff-btn primary"
          :disabled="disabled || !selectedSets.length"
          @click="handleFork"
        >
          <i class="ri-git-branch-line" aria-hidden="true"></i>
          <span>{{ t('forkMerged') }}</span>
        </button>
      </footer>
    </div>
  </Dialog>
</template>

<style scoped>
.param-diff-dialog {
  display: grid;
  gap: 0.75rem;
}

.param-diff-vs {
  color: var(--text-secondary);
  font-size: 0.75rem;
  font-weight: 600;
}

.param-diff-table-wrap {
  max-height: min(52vh, 26rem);
  overflow: auto;
  border: 1px solid var(--border-color);
  border-radius: 6px;
}

.param-diff-table th,
.param-diff-table td {
  font-size: 0.8125rem;
  word-break: break-word;
}

.param-diff-check-label {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  cursor: pointer;
}

.param-diff-empty {
  padding: 1.25rem;
  border: 1px dashed var(--border-color);
  border-radius: 6px;
  text-align: center;
}

.param-diff-footer {
  padding-top: 0.25rem;
}

.param-diff-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  min-height: 2rem;
  padding: 0.25rem 0.75rem;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-tertiary);
  color: var(--text-primary);
  font-size: 0.8125rem;
  cursor: pointer;
}

.param-diff-btn:hover:not(:disabled) {
  border-color: var(--accent-color);
  background: var(--accent-soft);
}

.param-diff-btn.primary:not(:disabled) {
  border-color: var(--accent-color);
  background: var(--accent-color);
  color: var(--accent-contrast, #fff);
}

.param-diff-btn:disabled {
  opacity: 0.55;
  cursor: default;
}
</style>
