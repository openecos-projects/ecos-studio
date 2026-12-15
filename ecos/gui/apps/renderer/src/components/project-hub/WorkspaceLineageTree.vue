<script setup lang="ts">
import { computed } from 'vue'
import { flattenWorkspaceLineage, type LineageNode } from './workspaceLineage'
import { useProjectHubI18n } from './projectHubI18n'
import { metricText } from './specContract'

const props = defineProps<{
  roots: LineageNode[]
  selected?: string
  forkDisabled?: boolean
}>()
const emit = defineEmits<{
  open: [id: string]
  fork: [id: string]
  compare: [id: string]
}>()
const rows = computed(() => flattenWorkspaceLineage(props.roots))
const nodesById = computed(() => new Map(rows.value.map((node) => [node.id, node])))
const t = useProjectHubI18n()
</script>

<template>
  <section v-if="rows.length" class="hub-card tech-card">
    <h2>{{ t('lineage') }}</h2>
    <ul class="hub-lineage-list">
      <li
        v-for="node in rows"
        :key="node.id"
        class="hub-lineage-item"
        :class="{ 'hub-lineage-child': node.parentId }"
        :style="{ '--hub-depth': Math.min(node.depth, 8) }"
      >
        <div class="hub-row hub-between hub-lineage-node">
          <div class="hub-lineage-copy">
            <div class="hub-row">
              <strong class="font-mono-tech">{{ node.name || node.id }}</strong>
              <i v-if="node.baseline" class="ri-star-fill" :title="t('baseline')" />
              <i v-if="node.pinned" class="ri-lock-line" :title="t('pinned')" />
              <span class="hub-pill" :data-tone="node.status">{{
                t(
                  node.status as
                    | 'archived'
                    | 'queued'
                    | 'running'
                    | 'succeeded'
                    | 'failed',
                )
              }}</span>
              <span v-if="node.qorScore != null" class="hub-pill tabular-nums"
                >QoR {{ metricText(node.qorScore) }}</span
              >
              <span v-for="tag in node.tags" :key="tag" class="hub-chip">{{ tag }}</span>
            </div>
            <small v-if="node.parentId"
              >{{ t('from') }} {{ nodesById.get(node.parentId)?.name || node.parentId }} @
              {{ node.branchFrom?.source_step || '—' }}</small
            >
            <small v-if="node.parameterSummary" class="font-mono-tech">{{
              node.parameterSummary
            }}</small>
          </div>
          <div class="hub-row">
            <button type="button" @click="emit('open', node.id)">{{ t('open') }}</button>
            <button
              type="button"
              :disabled="forkDisabled || node.status === 'archived'"
              @click="emit('fork', node.id)"
            >
              {{ t('fork') }}
            </button>
            <button
              type="button"
              :disabled="!selected || selected === node.id"
              @click="emit('compare', node.id)"
            >
              {{ t('compareSelected') }}
            </button>
          </div>
        </div>
      </li>
    </ul>
  </section>
</template>
