<template>
  <article
    v-bind="$attrs"
    class="flow-signoff-card"
    :class="{ 'flow-signoff-card--compact': inlineReview, 'is-eligible': eligible }"
    :aria-label="label('Signoff delivery milestone', '签核交付里程碑')"
  >
    <header>
      <span>{{ w('signoff') }}</span>
      <i v-if="inlineReview" class="ri-shield-check-fill" aria-hidden="true" />
    </header>
    <i v-if="!inlineReview" class="ri-shield-check-line" aria-hidden="true" />
    <strong>{{
      eligible
        ? label('Ready for review', '可进行签核审查')
        : label('Waiting for verification', '等待验证完成')
    }}</strong>
    <p v-if="!inlineReview">
      {{ label('Delivery review, not a runtime step', '交付审查节点，非运行步骤') }}
    </p>
    <button
      type="button"
      :disabled="!inlineReview && !eligible"
      @click="inlineReview ? emit('review') : void exportSignoffPackage()"
    >
      {{ label('Review & export', '审查与导出') }}
    </button>
  </article>
  <SignoffPackageReviewDialog
    v-if="!inlineReview"
    :visible="signoffPackageReview.visible"
    :loading="signoffPackageReview.loading"
    :error="signoffPackageReview.error"
    :result="signoffPackageReview.result"
    @close="closeSignoffPackageReview"
    @refresh="refreshSignoffPackageReview"
    @export="confirmSignoffPackageExport"
  />
</template>

<script setup lang="ts">
import SignoffPackageReviewDialog from '@/components/SignoffPackageReviewDialog.vue'
import { useSignoffPackageExport } from '@/composables/useSignoffPackageExport'
import { useWorkspace } from '@/composables/useWorkspace'

import { useWorkbenchI18n } from '@/components/workbench-v2/workbenchV2I18n'

const { w, label } = useWorkbenchI18n()
defineProps<{ eligible: boolean; inlineReview?: boolean }>()
const emit = defineEmits<{ review: [] }>()
defineOptions({ inheritAttrs: false })
const { currentProject, workspaceSession, showToast } = useWorkspace()
const {
  signoffPackageReview,
  exportSignoffPackage,
  closeSignoffPackageReview,
  refreshSignoffPackageReview,
  confirmSignoffPackageExport,
} = useSignoffPackageExport({ currentProject, workspaceSession, showToast })
</script>

<style scoped>
.flow-signoff-card {
  position: absolute;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  box-sizing: border-box;
  width: var(--flow-step-width, 156px);
  height: var(--flow-step-height, 164px);
  padding: 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 10px;
  text-align: center;
}
.flow-signoff-card--compact {
  width: var(--flow-step-width, 172px);
  height: var(--flow-step-height, 108px);
  padding: 0 7px 7px;
  border-radius: 8px;
}
.flow-signoff-card--compact header {
  display: flex;
  flex: 0 0 24px;
  align-items: center;
  justify-content: space-between;
  align-self: stretch;
  font-size: 12px;
  font-weight: 700;
}
.flow-signoff-card--compact i {
  color: color-mix(in srgb, var(--accent-color) 65%, var(--text-secondary));
  font-size: 13px;
}
.flow-signoff-card--compact.is-eligible i {
  color: var(--success-color);
}
.flow-signoff-card--compact strong {
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}
.flow-signoff-card--compact button {
  width: 100%;
  padding-block: 4px;
  background: var(--bg-primary);
  font-size: 11px;
  font-weight: 600;
}
.flow-signoff-card--compact.is-eligible button {
  border-color: color-mix(in srgb, var(--accent-color) 35%, var(--border-color));
  background: color-mix(in srgb, var(--accent-color) 12%, var(--bg-secondary));
}
.flow-signoff-card--compact button:hover {
  border-color: var(--accent-color);
}
header {
  align-self: flex-start;
  font-weight: 650;
}
i {
  font-size: 28px;
  color: var(--accent-color);
}
p {
  margin: 0;
  color: var(--text-secondary);
}
button {
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 5px;
  background: transparent;
  color: var(--accent-color);
  cursor: pointer;
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
button:focus-visible {
  outline: 2px solid var(--accent-color);
}
</style>
