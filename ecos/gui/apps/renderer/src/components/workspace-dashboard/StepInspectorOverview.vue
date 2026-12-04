<template>
  <div class="step-overview">
    <p v-if="failureMessage" class="failure">{{ failureMessage }}</p>
    <p v-if="loading" role="status">Loading step details…</p>
    <p v-else-if="error" role="status">{{ error }}</p>
    <div v-if="detail" class="overview-columns">
      <section>
        <h3>Key metrics</h3>
        <dl v-if="detail.analysis.metrics.length">
          <div
            v-for="metric in detail.analysis.metrics"
            :key="JSON.stringify([metric.id, metric.scope, metric.corner])"
          >
            <dt>
              {{ metric.display_name
              }}<span v-if="metric.corner"> · {{ metric.corner }}</span>
            </dt>
            <dd>{{ metric.value }} {{ metric.unit }}</dd>
          </div>
        </dl>
        <p v-else>No metrics are available for this step.</p>
      </section>
      <section v-for="group in artifactGroups" :key="group.label">
        <h3>{{ group.label }}</h3>
        <dl v-if="group.artifacts.length || group.bindings.length">
          <div v-for="artifact in group.artifacts" :key="artifact.artifactId">
            <dt :title="artifact.kind">{{ artifact.name }}</dt>
            <dd>{{ artifact.availability }}</dd>
          </div>
          <div v-for="[input, source] in group.bindings" :key="input">
            <dt>{{ input.replace(/_/g, ' ') }}</dt>
            <dd>{{ source }}</dd>
          </div>
        </dl>
        <p v-else>No {{ group.label.toLowerCase() }} are indexed.</p>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type {
  WorkspaceArtifactDescriptor,
  WorkspaceStepDetail,
} from '@ecos-studio/shared'

const props = defineProps<{
  detail?: WorkspaceStepDetail
  failureMessage?: string
  loading: boolean
  error?: string
}>()

function isInput(artifact: WorkspaceArtifactDescriptor): boolean {
  return /^input(?:$|_)/.test(artifact.kind)
}

const artifactGroups = computed(() => {
  const step = props.detail?.step
  const artifacts = props.detail?.artifacts ?? []
  const bindings = Object.entries(step?.inputProducers ?? {}).map(([input, source]) => [
    input,
    source ?? 'No upstream step',
  ])
  if (step?.designSource !== undefined) {
    bindings.unshift(['design input', step.designSource ?? 'Workspace origin'])
  }
  if (!bindings.length && step?.inputStep)
    bindings.push(['upstream step', step.inputStep])
  return [
    { label: 'Inputs', artifacts: artifacts.filter(isInput), bindings },
    {
      label: 'Outputs',
      artifacts: artifacts.filter((artifact) => !isInput(artifact)),
      bindings: [],
    },
  ]
})
</script>

<style scoped>
.step-overview {
  padding: 12px;
}
.overview-columns {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr));
  gap: 16px;
}
h3 {
  margin: 0 0 6px;
  font-size: 12px;
}
dl,
dd,
p {
  margin: 0;
}
dl div {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  padding: 5px 0;
  border-bottom: 1px solid var(--border-color);
  overflow-wrap: anywhere;
}
dd {
  flex-shrink: 0;
  max-width: 50%;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
dt span,
p {
  color: var(--text-secondary);
}
.failure {
  color: var(--error-color, #ef4444);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin-bottom: 12px;
}
</style>
