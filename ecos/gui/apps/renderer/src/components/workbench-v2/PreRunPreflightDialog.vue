<script setup lang="ts">
import Dialog from 'primevue/dialog'
import ExperimentCard from './ExperimentCard.vue'
import type { PreRunConfiguration, PreRunIssue } from './preRunChecks'
import type { FlowRunOptions } from '@/composables/useFlowRunner'
import { computed, ref } from 'vue'
import { useWorkbenchI18n } from './workbenchV2I18n'
const props = defineProps<{
  handle?: string
  config?: PreRunConfiguration
  range?: FlowRunOptions
  visible: boolean
  issues: PreRunIssue[]
  canRun: boolean
  title?: string
  description?: string
  confirmLabel?: string
}>()
const emit = defineEmits<{ close: []; run: []; fix: [issue: PreRunIssue] }>()
const { w } = useWorkbenchI18n()
const card = ref<InstanceType<typeof ExperimentCard>>()
const blocked = computed(() => props.issues.some(({ severity }) => severity === 'error'))
</script>

<template>
  <Dialog
    :visible="visible"
    modal
    :draggable="false"
    :header="title ?? w('preflight')"
    class="wb-dialog surface-popover"
    @update:visible="emit('close')"
  >
    <div class="wb-stack">
      <ExperimentCard
        v-if="visible && handle"
        ref="card"
        :handle="handle"
        :config="config"
        :range="range"
      />
      <p v-if="description">{{ description }}</p>
      <p v-else-if="!handle && !issues.length">{{ w('noIssues') }}</p>
      <article v-for="issue in issues" :key="issue.id" class="tech-card wb-card wb-stack">
        <strong :class="issue.severity === 'error' ? 'wb-bad' : 'wb-warn'">{{
          issue.title
        }}</strong>
        <p>{{ issue.message }}</p>
        <div>
          <button class="wb-button" @click="emit('fix', issue)">
            {{ issue.actionLabel }}
          </button>
        </div>
      </article>
      <div class="wb-row">
        <button class="wb-button" @click="emit('close')">{{ w('cancel') }}</button>
        <button
          v-if="canRun"
          class="wb-button wb-primary"
          :disabled="blocked || card?.loading"
          @click="emit('run')"
        >
          {{ confirmLabel ?? (issues.length ? w('ignore') : w('run')) }}
        </button>
      </div>
    </div>
  </Dialog>
</template>
