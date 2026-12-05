<script setup lang="ts">
import type { EccRuntimeOperation, WorkspaceIterationSnapshot } from '@ecos-studio/shared'
import { useWorkbenchI18n } from './workbenchV2I18n'
defineProps<{
  runs: EccRuntimeOperation[]
  current?: string
  snapshots?: WorkspaceIterationSnapshot[]
  disabled?: boolean
  hideWhenEmpty?: boolean
}>()
const emit = defineEmits<{
  log: [operation: EccRuntimeOperation]
  applySnapshot: [snapshot: WorkspaceIterationSnapshot]
  forkSnapshot: [snapshot: WorkspaceIterationSnapshot]
}>()
const { w, label } = useWorkbenchI18n()
</script>
<template>
  <section v-if="snapshots?.length" class="tech-card wb-card wb-stack">
    <h3>{{ label('Parameter Snapshots', '参数快照') }}</h3>
    <details v-for="snapshot in snapshots" :key="snapshot.id">
      <summary>
        {{ snapshot.label }} · {{ new Date(snapshot.createdAt).toLocaleString() }}
      </summary>
      <pre class="wb-log font-mono-tech">{{ snapshot.sets.join('\n') }}</pre>
      <div class="wb-row">
        <button
          type="button"
          class="wb-button"
          :disabled="disabled"
          @click="emit('applySnapshot', snapshot)"
        >
          {{ label('Apply Snapshot', '应用快照') }}
        </button>
        <button
          type="button"
          class="wb-button"
          :disabled="disabled"
          @click="emit('forkSnapshot', snapshot)"
        >
          {{ label('Fork from Snapshot', '从快照创建分支') }}
        </button>
      </div>
    </details>
  </section>
  <section
    v-if="!hideWhenEmpty || runs.length || snapshots?.length"
    class="tech-card wb-card wb-table-wrap"
    :aria-label="w('runs')"
  >
    <h3>{{ w('runs') }}</h3>
    <p v-if="!runs.length" class="wb-muted">{{ w('empty') }}</p>
    <table v-else class="wb-table tabular-nums">
      <thead>
        <tr>
          <th>{{ label('Started', '开始时间') }}</th>
          <th>{{ w('flow') }}</th>
          <th>{{ label('Status', '状态') }}</th>
          <th>{{ w('revision') }}</th>
          <th>{{ w('duration') }}</th>
          <th>{{ w('logs') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="run in runs" :key="run.operationId">
          <td>{{ new Date(run.createdAt).toLocaleString() }}</td>
          <td>{{ run.currentStep || run.step || run.kind }}</td>
          <td>{{ run.state }}</td>
          <td>{{ run.workspaceRevision ?? '—' }}</td>
          <td>{{ Math.max(0, (run.updatedAt - run.createdAt) / 1000).toFixed(1) }} s</td>
          <td>
            <button
              class="wb-button"
              :aria-pressed="current === run.operationId"
              @click="emit('log', run)"
            >
              {{ w('logs') }}
            </button>
          </td>
        </tr>
      </tbody>
    </table>
  </section>
</template>
