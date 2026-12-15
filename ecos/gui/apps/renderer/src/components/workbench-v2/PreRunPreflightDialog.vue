<script setup lang="ts">
import Dialog from 'primevue/dialog'
import { computed } from 'vue'
import type { PreRunIssue } from './preRunChecks'
import { useWorkbenchI18n } from './workbenchV2I18n'
const props = defineProps<{
  visible: boolean
  issues: PreRunIssue[]
  canRun: boolean
  title?: string
  description?: string
  confirmLabel?: string
}>()
const emit = defineEmits<{ close: []; run: []; fix: [issue: PreRunIssue] }>()
const { w } = useWorkbenchI18n()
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
      <p v-if="description">{{ description }}</p>
      <p v-else-if="!issues.length">{{ w('noIssues') }}</p>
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
          :disabled="blocked"
          @click="emit('run')"
        >
          {{ confirmLabel ?? (issues.length ? w('ignore') : w('run')) }}
        </button>
      </div>
    </div>
  </Dialog>
</template>
