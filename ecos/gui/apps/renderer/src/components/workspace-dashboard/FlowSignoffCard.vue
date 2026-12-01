<template>
  <article
    v-bind="$attrs"
    class="flow-signoff-card"
    :class="{ 'is-eligible': eligible }"
    aria-label="Signoff delivery milestone"
  >
    <span class="signoff-status-rail" aria-hidden="true" />
    <span class="signoff-port-in" aria-hidden="true" />
    <header>Signoff</header>
    <span class="signoff-seal" aria-hidden="true"
      ><i class="ri-shield-check-line"
    /></span>
    <strong>{{ eligible ? 'Review available' : 'Waiting for Harden' }}</strong>
    <p>Delivery review, not a runtime step</p>
    <button type="button" :disabled="!eligible" @click="void exportSignoffPackage()">
      Review &amp; export
    </button>
  </article>
  <SignoffPackageReviewDialog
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

defineProps<{ eligible: boolean }>()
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
  --signoff-color: var(--text-secondary);
  --signoff-rail-color: color-mix(
    in srgb,
    var(--text-secondary) 36%,
    var(--border-color)
  );
  --signoff-port-color: color-mix(
    in srgb,
    var(--text-secondary) 45%,
    var(--border-color)
  );
  --signoff-surface: var(--bg-primary);
  position: absolute;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  box-sizing: border-box;
  width: var(--flow-step-width, 180px);
  height: var(--flow-step-height, 188px);
  padding: 11px 10px 9px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--signoff-surface);
  color: var(--text-primary);
  font-size: 10.5px;
  text-align: center;
  box-shadow: 0 1px 2px color-mix(in srgb, var(--text-primary) 5%, transparent);
}
.flow-signoff-card.is-eligible {
  --signoff-color: var(--success-color);
  --signoff-rail-color: var(--success-color);
  --signoff-surface: color-mix(in srgb, var(--success-color) 4%, var(--bg-primary));
}
.flow-signoff-card.is-lineage-downstream {
  --signoff-port-color: var(--accent-color);
}
.signoff-status-rail {
  position: absolute;
  inset: 0 0 auto;
  height: 3px;
  border-radius: 5px 5px 0 0;
  background: var(--signoff-rail-color);
  pointer-events: none;
}
.signoff-port-in {
  position: absolute;
  top: 50%;
  left: -4px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--signoff-port-color);
  box-shadow: 0 0 0 1px var(--bg-secondary);
  transform: translateY(-50%);
  pointer-events: none;
}
header {
  align-self: flex-start;
  font-size: 13px;
  font-weight: 700;
  line-height: 1.15;
}
.signoff-seal {
  display: grid;
  place-items: center;
  box-sizing: border-box;
  width: 42px;
  height: 42px;
  border: 1px solid color-mix(in srgb, var(--signoff-color) 32%, var(--border-color));
  border-radius: 50%;
  background: color-mix(in srgb, var(--signoff-color) 8%, var(--bg-primary));
  color: var(--signoff-color);
  font-size: 23px;
  line-height: 1;
}
strong {
  font-size: 11px;
}
p {
  margin: 0;
  color: var(--text-secondary);
}
button {
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 5px;
  background: var(--bg-primary);
  color: var(--text-primary);
  cursor: pointer;
}
button:hover:not(:disabled) {
  border-color: var(--accent-color);
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
button:focus-visible {
  outline: 2px solid var(--accent-color);
}
</style>
