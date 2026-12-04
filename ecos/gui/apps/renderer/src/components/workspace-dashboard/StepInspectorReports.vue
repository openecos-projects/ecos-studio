<template>
  <div class="inspector-reports">
    <p v-if="detailLoading" role="status">Loading reports…</p>
    <StepReportFiles v-else-if="!reports.length" :step-id="stepId" />
    <template v-else>
      <label>
        Report
        <select v-model="selectedId">
          <option
            v-for="report in reports"
            :key="report.artifactId"
            :value="report.artifactId"
          >
            {{ report.name }}
          </option>
        </select>
      </label>
      <p v-if="loading" role="status">Loading report…</p>
      <p v-else-if="error" role="alert">{{ error }}</p>
      <pre v-else-if="text" aria-label="Report text" tabindex="0">{{ text }}</pre>
      <p v-else>This report is empty.</p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type {
  BackendWorkspaceStepDetailRequest,
  WorkspaceArtifactDescriptor,
} from '@ecos-studio/shared'
import StepReportFiles from './StepReportFiles.vue'
import { useStepInspectorArtifactText } from './useStepInspectorArtifactText'

const props = defineProps<{
  request: BackendWorkspaceStepDetailRequest | null
  artifacts?: WorkspaceArtifactDescriptor[]
  detailLoading: boolean
  stepId: string
  preferredPath?: string | null
}>()
const reports = computed(() =>
  (props.artifacts ?? []).filter(
    (artifact) =>
      artifact.kind === 'report_text' && artifact.availability === 'available',
  ),
)
const selectedId = ref<string>()
const { text, loading, error } = useStepInspectorArtifactText(
  () => props.request,
  () => selectedId.value,
)
watch(
  [reports, () => props.preferredPath],
  ([files, preferred]) => {
    if (preferred) {
      const normalized = preferred.replace(/\\/g, '/').toLowerCase()
      const baseName = normalized.split('/').pop() ?? normalized
      const matched = files.find((file) => {
        const name = file.name.replace(/\\/g, '/').toLowerCase()
        const id = file.artifactId.replace(/\\/g, '/').toLowerCase()
        return (
          name === normalized ||
          name === baseName ||
          name.endsWith(`/${baseName}`) ||
          id.endsWith(baseName)
        )
      })
      if (matched) {
        selectedId.value = matched.artifactId
        return
      }
    }
    if (!files.some((file) => file.artifactId === selectedId.value)) {
      selectedId.value = files[0]?.artifactId
    }
  },
  { immediate: true },
)
</script>

<style scoped>
.inspector-reports {
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  min-height: 0;
  padding: 8px 12px;
}
label {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-secondary);
}
select {
  min-width: 0;
  max-width: 100%;
  padding: 4px 6px;
  background: var(--bg-primary);
  color: var(--text-primary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
}
pre {
  flex: 1;
  overflow: auto;
  padding: 8px;
  margin: 0;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-secondary);
}
p {
  margin: 0;
  color: var(--text-secondary);
}
</style>
