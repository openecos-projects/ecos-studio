<template>
  <article
    v-bind="$attrs"
    class="flow-signoff-card"
    :class="{ 'flow-signoff-card--compact': inlineReview }"
    aria-label="Signoff delivery milestone"
  >
    <header>Signoff</header>
    <i class="ri-shield-check-line" aria-hidden="true" />
    <strong>{{ eligible ? 'Ready for review' : 'Waiting for verification' }}</strong>
    <p>Delivery review, not a runtime step</p>
    <button
      type="button"
      :disabled="!inlineReview && !eligible"
      @click="inlineReview ? emit('review') : void exportSignoffPackage()"
    >
      Review &amp; export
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
  padding: 4px 6px;
}
.flow-signoff-card--compact i {
  font-size: 20px;
}
.flow-signoff-card--compact button {
  padding-block: 2px;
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
