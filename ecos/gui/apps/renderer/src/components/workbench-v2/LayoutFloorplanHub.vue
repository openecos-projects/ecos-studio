<script setup lang="ts">
import { computed, ref } from 'vue'
import type { WorkspaceFlowInsightsSummary } from '@ecos-studio/shared'
import type { HomeLayoutThumbnail } from '@/composables/useHomeSnapshots'
import { isUsableLayoutThumbnail } from '@/components/workspace-dashboard/layoutThumbnail'
import type { RecipeMetrics } from './ppaRecipes'
import FloorplanGeometryCard from './FloorplanGeometryCard.vue'
import type { MacroFocusTarget } from './floorplanGeometry'
import { useWorkbenchI18n } from './workbenchV2I18n'
const props = defineProps<{
  thumbnails: HomeLayoutThumbnail[]
  macro?: HomeLayoutThumbnail
  waiting: boolean
  busy: boolean
  projectBaseline: boolean
  insights?: WorkspaceFlowInsightsSummary
  metrics: RecipeMetrics
  selection?: import('@ecos-studio/shared').ChipViewerSelectionEvent
  workspacePath?: string
  workspaceHandle?: string
  baselineWorkspacePath?: string
  baselineLabel?: string
  revision?: number
  floorplanState?: string
}>()
const emit = defineEmits<{
  view: [thumbnail: HomeLayoutThumbnail]
  edit: [thumbnail: HomeLayoutThumbnail]
  compare: [thumbnail: HomeLayoutThumbnail, baseline: string]
  projectHub: []
  drc: [rule: string, layer: string]
  congestion: [step: string, map: string, direction: string]
  'locate-macro': [target: MacroFocusTarget]
  'saved-macros': [count: number]
  resume: []
}>()
const { w, label } = useWorkbenchI18n()
const layouts = computed(() => props.thumbnails.filter(isUsableLayoutThumbnail))
const congestionRows = computed(() => props.insights?.congestion ?? [])
const latest = computed(() => layouts.value[layouts.value.length - 1])
const baselineStep = ref('')
const options = computed(() =>
  layouts.value.filter(({ step }) => step !== latest.value?.step),
)
const baseline = computed(
  () => options.value.find(({ step }) => step === baselineStep.value) ?? options.value[0],
)
</script>

<template>
  <section class="wb-stack" :aria-label="w('layout')">
    <article v-if="waiting" class="tech-card wb-card wb-stack">
      <strong class="wb-warn">{{ w('awaiting_manual_macros') }}</strong>
      <p>
        {{
          label(
            'Save macro placements in the geometry card or in Chip Viewer, then resume the flow.',
            '在布局几何卡片或版图查看器中保存宏单元摆放，然后继续运行。',
          )
        }}
      </p>
      <div>
        <button class="wb-button" :disabled="busy" @click="emit('resume')">
          {{ w('resume') }}
        </button>
      </div>
    </article>
    <div class="wb-row tech-card wb-card">
      <button
        class="wb-button wb-primary"
        :disabled="busy || !macro"
        @click="macro && emit('edit', macro)"
      >
        {{ w('editMacros') }}
      </button>
      <button
        class="wb-button"
        :disabled="!latest"
        @click="latest && emit('view', latest)"
      >
        {{ w('viewLayout') }}
      </button>
      <label v-if="options.length" class="wb-row">
        {{ label('Layout baseline step', '版图基线步骤') }}
        <select
          :value="baseline?.step"
          class="wb-input"
          @change="baselineStep = ($event.target as HTMLSelectElement).value"
        >
          <option v-for="option in options" :key="option.id" :value="option.step">
            {{ option.label }}
          </option>
        </select>
      </label>
      <button
        class="wb-button"
        :disabled="!baseline || !latest"
        @click="latest && baseline && emit('compare', latest, baseline.step)"
      >
        {{ w('compare') }}
      </button>
      <button v-if="projectBaseline" class="wb-button" @click="emit('projectHub')">
        {{ w('projectHub') }}
      </button>
    </div>
    <FloorplanGeometryCard
      :locate-available="Boolean(macro || latest)"
      :selected-instance="selection?.instanceName"
      :workspace-path="workspacePath"
      :workspace-handle="workspaceHandle"
      :baseline-workspace-path="baselineWorkspacePath"
      :baseline-label="baselineLabel"
      :revision="revision"
      :floorplan-state="floorplanState"
      :busy="busy"
      @locate-macro="emit('locate-macro', $event)"
      @saved-macros="emit('saved-macros', $event)"
    />
    <div v-if="layouts.length" class="thumbnails">
      <button
        v-for="thumbnail in layouts"
        :key="thumbnail.step"
        class="wb-button thumb"
        @click="emit('view', thumbnail)"
      >
        <img v-if="thumbnail.url" :src="thumbnail.url" alt="" /><i
          v-else
          class="ri-cpu-line"
          aria-hidden="true"
        />
        <span class="font-mono-tech thumb-label" :title="thumbnail.step">{{
          thumbnail.step
        }}</span>
      </button>
    </div>
    <p v-else class="wb-muted">{{ w('empty') }}</p>
    <div v-if="insights?.drc.hotspots.length" class="tech-card wb-card wb-table-wrap">
      <table class="wb-table tabular-nums">
        <caption>
          DRC
        </caption>
        <thead>
          <tr>
            <th>{{ w('rule') }}</th>
            <th>{{ w('layer') }}</th>
            <th>{{ w('total') }}</th>
            <th>{{ w('locate') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in insights.drc.hotspots" :key="row.metricId">
            <td>{{ row.rule }}</td>
            <td>{{ row.layer }}</td>
            <td>{{ row.value }}</td>
            <td>
              <button class="wb-button" @click="emit('drc', row.rule, row.layer)">
                {{ w('locate') }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div
      v-if="congestionRows.length || metrics.overflow != null"
      class="tech-card wb-card wb-table-wrap"
    >
      <table v-if="congestionRows.length" class="wb-table tabular-nums">
        <caption>
          {{
            w('congestion')
          }}
        </caption>
        <thead>
          <tr>
            <th>{{ w('stepCol') }}</th>
            <th>{{ w('metric') }}</th>
            <th>{{ label('Maximum', '最大值') }}</th>
            <th>{{ w('total') }}</th>
            <th>{{ w('locate') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in congestionRows"
            :key="`${row.stepId}:${row.mapKind}:${row.direction}`"
          >
            <td>{{ row.stepId }}</td>
            <td>{{ row.mapKind }} {{ row.direction }}</td>
            <td>{{ row.max ?? '—' }}</td>
            <td>{{ row.total ?? '—' }}</td>
            <td>
              <button
                class="wb-button"
                @click="emit('congestion', row.stepId, row.mapKind, row.direction)"
              >
                {{ w('locate') }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-else class="wb-muted">{{ w('noCongestion') }}</p>
    </div>
  </section>
</template>
<style scoped>
.thumbnails {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  padding: 3px;
}
.thumb {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  justify-items: center;
  gap: 5px;
  min-width: 118px;
  max-width: 152px;
}
.thumb img {
  width: 105px;
  max-width: 100%;
  height: 72px;
  object-fit: contain;
}
.thumb-label {
  width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: center;
}
.thumb i {
  font-size: 24px;
}
</style>
